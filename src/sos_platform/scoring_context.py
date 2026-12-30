"""저장된 실제 관측의 시간·그룹 조건. 순위와 별도로 관측 범위를 선택한다."""
from datetime import UTC, date, datetime, timedelta

from .discovery import source_connection
from .errors import InvalidRequestError
from .store import Store

_EPOCH = datetime(1970, 1, 1, tzinfo=UTC)
_EPOCH_DATE = _EPOCH.date()


def coordinate(value: datetime | None) -> int | None:
    if value is None:
        return None
    if value.tzinfo is None or value.utcoffset() is None:
        raise InvalidRequestError("시간 범위에는 UTC 오프셋이 필요합니다.")
    try:
        delta = value.astimezone(UTC) - _EPOCH
    except (OverflowError, ValueError) as exc:
        raise InvalidRequestError("시간 범위를 표현할 수 없습니다.") from exc
    return ((delta.days * 86400 + delta.seconds) * 1_000_000 + delta.microseconds)


def observation_time_bounds(
    scoring: dict, start: datetime | None, end: datetime | None,
    start_date: date | None, end_date: date | None,
) -> tuple[str, int | None, int | None]:
    """날짜는 일수 좌표, 실제/원본 기록 시각은 마이크로초 좌표를 사용한다."""
    summary = scoring.get("score_summary", {})
    if summary.get("observation_time_kind") == "calendar_date":
        if start is not None or end is not None:
            raise InvalidRequestError("날짜 기록에는 날짜 범위를 사용합니다.")
        lower = (start_date - _EPOCH_DATE).days if start_date is not None else None
        upper = (end_date - _EPOCH_DATE).days if end_date is not None else None
        expression = "date_diff('day', DATE '1970-01-01', CAST(observed_at AS DATE))"
    else:
        if start_date is not None or end_date is not None:
            raise InvalidRequestError("시각 기록에는 시각 범위를 사용합니다.")
        lower, upper = coordinate(start), coordinate(end)
        expression = "epoch_us(CAST(observed_at AS TIMESTAMPTZ))"
    if lower is not None and upper is not None and lower > upper:
        raise InvalidRequestError("시간 범위의 시작이 종료보다 늦을 수 없습니다.")
    return expression, lower, upper


def format_coordinate(value: int, date_only: bool) -> str:
    if date_only:
        return (_EPOCH_DATE + timedelta(days=value)).isoformat()
    return (_EPOCH + timedelta(microseconds=value)).isoformat()


def group_predicates(scoring: dict, group_value: str | None, group_missing: bool) -> tuple[list[str], list]:
    if group_value is not None and group_missing:
        raise InvalidRequestError("그룹 값과 결측 그룹은 함께 선택할 수 없습니다.")
    if not scoring.get("score_summary", {}).get("observation_group_column"):
        if group_value is not None or group_missing:
            raise InvalidRequestError("관측 그룹이 보존된 분석에서만 조회할 수 있습니다.")
    if group_missing:
        return ["observation_group IS NULL"], []
    if group_value is not None:
        return ["observation_group = ?"], [group_value]
    return [], []


def context_predicates(
    scoring: dict, *, start: datetime | None = None, end: datetime | None = None,
    start_date: date | None = None, end_date: date | None = None,
    group_value: str | None = None, group_missing: bool = False,
) -> tuple[list[str], list]:
    clauses, args = group_predicates(scoring, group_value, group_missing)
    if any(value is not None for value in (start, end, start_date, end_date)):
        if not scoring.get("score_summary", {}).get("observation_time_column"):
            raise InvalidRequestError("관측 시간 범위가 보존된 분석에서만 조회할 수 있습니다.")
        expression, lower, upper = observation_time_bounds(scoring, start, end, start_date, end_date)
        for bound, operator in ((lower, ">="), (upper, "<=")):
            if bound is not None:
                clauses.append(f"{expression} {operator} ?")
                args.append(bound)
    return clauses, args


def observation_groups(store: Store, scoring: dict, search: str | None, limit: int) -> dict:
    """기록된 그룹의 건수를 집계한다. 검색·정렬·제한은 저장 결과 전체에서 수행한다."""
    if not scoring.get("score_summary", {}).get("observation_group_column"):
        return {"items": [], "has_more": False}
    file = {"kind": "file", "location": scoring["location"], "version": scoring["sha256"]}
    where = "WHERE contains(lower(observation_group), lower(?))" if search is not None else ""
    args = [search] if search is not None else []
    with source_connection(store, file) as db:
        rows = db.execute(
            f"SELECT observation_group, count(*) FROM source {where} GROUP BY observation_group "
            "ORDER BY count(*) DESC, observation_group ASC NULLS LAST LIMIT ?", [*args, limit + 1],
        ).fetchall()
    return {"items": [{"value": value, "count": count} for value, count in rows[:limit]],
            "has_more": len(rows) > limit}
