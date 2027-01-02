"""저장된 점수 결과의 시간 범위 탐색. 순위 색인과 독립적으로 실제 관측을 읽는다."""
from datetime import date, datetime

from .discovery import source_connection
from .duckdb_spill import quoted
from .errors import InvalidRequestError
from .ml_outputs import score_column
from .scoring_context import format_coordinate, group_predicates, observation_time_bounds
from .store import Store


def scoring_timeline(
    store: Store, scoring: dict, *, start: datetime | None, end: datetime | None,
    feature: str | None, limit: int, start_date: date | None = None, end_date: date | None = None,
    group_value: str | None = None, group_missing: bool = False,
) -> dict:
    """실제 관측 또는 구간별 개수·최솟값·최댓값·평균과 최고 점수 관측을 반환한다.

    양쪽 범위 경계는 포함한다. 날짜 기록은 날짜 단위로 집계하고 시각을 생성하지 않는다.
    그룹 조건을 적용한 구간에서만 점수·특성의 집계 및 분류 건수를 계산한다.
    평균은 구간 대부분의 상태를, 극값은 짧은 변화를 나타낸다. 특성 평균은 결측을 제외한다.
    """
    field = score_column(scoring["score_direction"])
    score_sql = quoted(field)
    classification = field == "positive_score"
    date_only = scoring.get("score_summary", {}).get("observation_time_kind") == "calendar_date"
    expression, lower, upper = observation_time_bounds(scoring, start, end, start_date, end_date)
    group_clauses, group_args = group_predicates(scoring, group_value, group_missing)
    if feature is not None and (feature not in scoring["feature_names"] or classification):
        raise InvalidRequestError("이 분석 결과의 수치 입력 특성이 아닙니다.")
    response = {"result_id": scoring["id"], "feature": feature, "mode": "unavailable", "items": []}
    file = {"kind": "file", "location": scoring["location"], "version": scoring["sha256"]}
    with source_connection(store, file) as db:
        columns = {row[0] for row in db.execute("DESCRIBE source").fetchall()}
        if "observed_at" not in columns:
            return response
        db.execute(f"CREATE TEMP VIEW timed AS SELECT *, {expression} AS time_coordinate FROM source")
        first, last = db.execute("SELECT min(time_coordinate), max(time_coordinate) FROM timed").fetchone()
        if first is None or last is None:
            return response
        if lower is None:
            lower = first if upper is None else min(first, upper)
        if upper is None:
            upper = max(last, lower)

        def display(value: int) -> str:
            return format_coordinate(value, date_only)

        response.update(mode="points", range_start=display(first), range_end=display(last),
                        start=display(lower), end=display(upper), count=0)
        conditions = "time_coordinate BETWEEN ? AND ?"
        if group_clauses:
            conditions += " AND " + " AND ".join(group_clauses)
        args = [lower, upper, *group_args]
        count = db.execute("SELECT count(*) FROM timed WHERE " + conditions, args).fetchone()[0]
        response["count"] = count
        if not count:
            return response
        extraction = "struct_extract(features, ?)" if feature is not None else "NULL"
        feature_args = [feature] if feature is not None else []
        if count <= limit and not date_only:
            cursor = db.execute(
                f"SELECT *, {extraction} AS feature_value FROM timed WHERE {conditions} ORDER BY time_coordinate, row_index",
                [*feature_args, *args],
            )
            names = [item[0] for item in cursor.description]
            for values in cursor.fetchall():
                row = dict(zip(names, values, strict=True))
                item = {
                    "start": display(row["time_coordinate"]), "end": display(row["time_coordinate"]), "count": 1,
                    "score_min": row[field], "score_max": row[field], "score_mean": row[field],
                    "feature_min": row["feature_value"], "feature_max": row["feature_value"],
                    "feature_mean": row["feature_value"], "observation": row,
                }
                if classification:
                    item.update(predicted_positive=int(row["predicted_class"]), predicted_negative=1-int(row["predicted_class"]))
                response["items"].append(item)
            return response

        response["mode"] = "intervals"
        width = max(1, (upper - lower + limit) // limit)
        classification_aggregate = (
            "count(*) FILTER (WHERE predicted_class=1), count(*) FILTER (WHERE predicted_class=0),"
            if classification else "NULL, NULL,"
        )
        # arg_max의 비교 기준에 행 번호를 포함해 동점 대표 관측도 일관되게 선택한다.
        aggregates = db.execute(
            f"WITH inputs AS (SELECT *, {extraction} AS feature_value FROM timed), "
            f"binned AS (SELECT (time_coordinate - ?) // ? AS bucket, * FROM inputs WHERE {conditions}) "
            f"SELECT bucket, count(*), min({score_sql}), max({score_sql}), avg({score_sql}), "
            "min(feature_value), max(feature_value), avg(feature_value), "
            + classification_aggregate +
            f"arg_max(row_index, struct_pack(score := {score_sql}, tie := -row_index)) AS representative "
            "FROM binned GROUP BY bucket ORDER BY bucket",
            [*feature_args, lower, width, *args],
        ).fetchall()
        ids = [item[-1] for item in aggregates]
        cursor = db.execute("SELECT * FROM timed WHERE row_index IN (SELECT unnest(?))", [ids])
        names = [item[0] for item in cursor.description]
        rows = {row["row_index"]: row for values in cursor.fetchall()
                for row in [dict(zip(names, values, strict=True))]}
        response["items"] = [{
            "start": display(lower + bucket * width), "end": display(min(upper, lower + (bucket + 1) * width - 1)),
            "count": size, "score_min": score_min, "score_max": score_max, "score_mean": score_mean,
            "feature_min": feature_min, "feature_max": feature_max, "feature_mean": feature_mean,
            "observation": rows[representative],
            "predicted_positive": positives, "predicted_negative": negatives,
        } for (bucket, size, score_min, score_max, score_mean, feature_min, feature_max, feature_mean,
               positives, negatives, representative) in aggregates]
        return response
