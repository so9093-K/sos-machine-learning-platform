"""저장된 점수 결과의 시간 범위 탐색. 순위 색인과 독립적으로 실제 관측을 읽는다."""
from datetime import UTC, datetime, timedelta

from .discovery import source_connection
from .errors import InvalidRequestError
from .store import Store
from .ml_outputs import score_column
from .duckdb_spill import quoted


_EPOCH = datetime(1970, 1, 1, tzinfo=UTC)


def _time(us: int) -> str:
    return (_EPOCH + timedelta(microseconds=us)).isoformat()


def _microseconds(value: datetime | None) -> int | None:
    if value is None:
        return None
    if value.tzinfo is None or value.utcoffset() is None:
        raise InvalidRequestError("시간 범위에는 UTC 오프셋이 필요합니다.")
    try:
        delta = value.astimezone(UTC) - _EPOCH
    except (OverflowError, ValueError) as exc:
        raise InvalidRequestError("시간 범위를 표현할 수 없습니다.") from exc
    return ((delta.days * 86400 + delta.seconds) * 1_000_000 + delta.microseconds)


def scoring_timeline(store: Store, scoring: dict, *, start: datetime | None, end: datetime | None,
                     feature: str | None, limit: int) -> dict:
    """시간 구간의 실제 관측 또는 개수·최솟값·최댓값과 최고 점수의 실제 관측을 반환한다.

    양쪽 범위 경계는 포함한다. 데이터가 많은 경우 시간 폭이 같은 구간으로 묶고,
    빈 구간은 만들지 않는다. 구간 안 점수와 특성의 극값은 서로 다른 관측일 수 있다.
    결과 파일을 기존 탐색 자원 한도 및 캐시로 읽으므로 추가 저장소가 필요 없다.
    """
    field = score_column(scoring["score_direction"])
    score_sql = quoted(field)
    lower, upper = _microseconds(start), _microseconds(end)
    if lower is not None and upper is not None and lower > upper:
        raise InvalidRequestError("시간 범위의 시작이 종료보다 늦을 수 없습니다.")
    if feature is not None and (feature not in scoring["feature_names"] or field == "positive_score"):
        raise InvalidRequestError("이 분석 결과의 입력 특성이 아닙니다.")
    response = {"result_id": scoring["id"], "feature": feature, "mode": "unavailable", "items": []}
    # Scoring 결과도 동일한 불변 파일 캐시 계약을 사용한다.
    file = {"kind": "file", "location": scoring["location"], "version": scoring["sha256"]}
    with source_connection(store, file) as db:
        columns = {row[0] for row in db.execute("DESCRIBE source").fetchall()}
        if "observed_at" not in columns:
            return response
        # 저장된 observed_at은 Scoring에서 정규화한 시각이다.
        db.execute("CREATE TEMP VIEW timed AS SELECT *, "
                   "epoch_us(CAST(observed_at AS TIMESTAMPTZ)) AS time_us FROM source")
        first, last = db.execute("SELECT min(time_us), max(time_us) FROM timed").fetchone()
        if first is None or last is None:
            return response
        # 한쪽 경계만 데이터 밖에 지정하면 정상적인 빈 탐색 범위다.
        if lower is None:
            lower = first if upper is None else min(first, upper)
        if upper is None:
            upper = max(last, lower)
        response.update(mode="points", range_start=_time(first), range_end=_time(last),
                        start=_time(lower), end=_time(upper), count=0)
        count = db.execute("SELECT count(*) FROM timed WHERE time_us BETWEEN ? AND ?",
                           [lower, upper]).fetchone()[0]
        response["count"] = count
        if not count:
            return response

        # 사용자가 지정한 컬럼 이름은 결과 계약에 있고 값도 SQL 바인딩으로 전달한다.
        extraction = "struct_extract(features, ?)" if feature is not None else "NULL"
        if count <= limit:
            cursor = db.execute(
                f"SELECT *, {extraction} AS feature_value FROM timed "
                "WHERE time_us BETWEEN ? AND ? ORDER BY time_us, row_index",
                ([feature] if feature is not None else []) + [lower, upper],
            )
            names = [item[0] for item in cursor.description]
            for values in cursor.fetchall():
                row = dict(zip(names, values, strict=True))
                response["items"].append({
                    "start": _time(row["time_us"]), "end": _time(row["time_us"]), "count": 1,
                    "score_min": row[field], "score_max": row[field],
                    "feature_min": row["feature_value"], "feature_max": row["feature_value"],
                    "observation": row,
                })
            return response

        response["mode"] = "intervals"
        width = max(1, (upper - lower + limit) // limit)
        # arg_max의 비교 기준에 행 번호를 포함해 동점 대표 관측도 일관되게 선택한다.
        aggregates = db.execute(
            f"WITH inputs AS (SELECT *, {extraction} AS feature_value FROM timed), "
            "binned AS (SELECT (time_us - ?) // ? AS bucket, * FROM inputs WHERE time_us BETWEEN ? AND ?) "
            f"SELECT bucket, count(*), min({score_sql}), max({score_sql}), "
            "min(feature_value), max(feature_value), "
            f"arg_max(row_index, struct_pack(score := {score_sql}, tie := -row_index)) AS representative "
            "FROM binned GROUP BY bucket ORDER BY bucket",
            ([feature] if feature is not None else []) + [lower, width, lower, upper],
        ).fetchall()
        ids = [item[-1] for item in aggregates]
        cursor = db.execute("SELECT * FROM timed WHERE row_index IN (SELECT unnest(?))", [ids])
        names = [item[0] for item in cursor.description]
        rows = {row["row_index"]: row for values in cursor.fetchall()
                for row in [dict(zip(names, values, strict=True))]}
        response["items"] = [{
            "start": _time(lower + bucket * width), "end": _time(min(upper, lower + (bucket + 1) * width - 1)),
            "count": size, "score_min": score_min, "score_max": score_max,
            "feature_min": feature_min, "feature_max": feature_max,
            "observation": rows[representative],
        } for bucket, size, score_min, score_max, feature_min, feature_max, representative in aggregates]
        return response
