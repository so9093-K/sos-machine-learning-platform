"""같은 불변 데이터의 실제 관측 ID로 모델 결과와 선택 집합을 비교한다."""
import base64
import binascii
import json
from typing import Literal
from uuid import UUID

from .discovery import source_connection
from .duckdb_spill import quoted
from .errors import InvalidRequestError
from .ml_outputs import BINARY_CLASSIFICATION_OUTPUT, VALUE_PREDICTION_OUTPUT, score_column
from .store import Store

ComparisonFilter = Literal["all", "different", "both", "left", "right", "neither"]


def scope_of(result: dict) -> dict | None:
    scope = result["score_summary"].get("temporal_scope")
    return {key: value for key, value in scope.items() if key != "model_revision_id"} if scope else None


def source_column(result: dict) -> str | None:
    record = result["score_summary"].get("observation_identity")
    if (not isinstance(record, dict) or record.get("kind") != "opaque_uuid4"
            or record.get("dataset_id") != result["dataset_id"]
            or record.get("dataset_version") != result["dataset_version"]
            or record.get("validated_rows") != result["row_count"]):
        return None
    column = record.get("source_column")
    return column if isinstance(column, str) and column else None


def comparison_scope(store: Store, left: dict, right: dict) -> bool:
    """집계 비교는 실제 동일 범위·출력 종류에서만 허용한다."""
    if left["id"] == right["id"]:
        raise InvalidRequestError("서로 다른 분석 결과를 선택하세요.")
    if any(left[key] != right[key] for key in (
        "dataset_id", "dataset_version", "row_count", "score_direction", "label_column",
    )) or scope_of(left) != scope_of(right):
        raise InvalidRequestError("같은 데이터 판본·분석 구간·출력 및 레이블 조건을 선택하세요.")
    if left["score_direction"] == VALUE_PREDICTION_OUTPUT.score_direction:
        raise InvalidRequestError("검토할 관측의 비교는 이상 탐지와 분류 결과에서 지원합니다.")
    classification = left["score_direction"] == BINARY_CLASSIFICATION_OUTPUT.score_direction
    if classification:
        models = [store.get_model_revision(item["model_revision_id"]) for item in (left, right)]
        labels = [m.get("runtime", {}).get("classification", {}).get("labels") if m else None for m in models]
        if labels[0] is None or labels[0] != labels[1]:
            raise InvalidRequestError("같은 분류 클래스 의미의 분석 결과를 선택하세요.")
    return classification


def _cursor(token: str | None) -> tuple[int, str] | None:
    if not token:
        return None
    try:
        value = json.loads(base64.b64decode(token + "=" * (-len(token) % 4), altchars=b"-_", validate=True))
        if (not isinstance(value, list) or len(value) != 2 or type(value[0]) is not int
                or value[0] < 1 or not isinstance(value[1], str) or str(UUID(value[1])) != value[1]):
            raise ValueError("cursor")
        return value[0], value[1]
    except (ValueError, binascii.Error, UnicodeDecodeError) as exc:
        raise InvalidRequestError("비교 관측 페이지 위치가 올바르지 않습니다.") from exc


def _encode(rank: int, identity: str) -> str:
    return base64.urlsafe_b64encode(json.dumps([rank, identity], separators=(",", ":")).encode()).decode().rstrip("=")


def compare_observations(
    store: Store, left: dict, right: dict, *, top_count: int | None,
    selection: ComparisonFilter, limit: int, cursor: str | None,
) -> dict:
    """각 결과의 실제 전역 순위·선택 여부를 계산하고 동일 원본 ID로만 연결한다.

    이상 탐지는 명시한 상위 건수의 순위를, 분류는 저장된 모델 판정을 사용한다.
    서로 다른 모델의 점수 차이나 관측 행 번호로 일치 여부를 계산하지 않는다.
    """
    classification = comparison_scope(store, left, right)
    left_source, right_source = source_column(left), source_column(right)
    if left_source is None or right_source != left_source:
        raise InvalidRequestError("두 분석에 같은 원본 관측 ID가 보존되어야 합니다.")
    if classification and top_count is not None:
        raise InvalidRequestError("분류 비교는 저장된 모델 판정을 사용합니다.")
    if not classification and (top_count is None or not 1 <= top_count <= left["row_count"]):
        raise InvalidRequestError("비교할 상위 관측 건수를 지정하세요.")

    field = quoted(score_column(left["score_direction"]))
    files = [{"kind": "file", "location": item["location"], "version": item["sha256"]} for item in (left, right)]
    ordering = "rank_position, observation_id"
    after = _cursor(cursor)
    label = ", label" if left["label_column"] is not None else ", NULL::INTEGER AS label"
    predicted = ", predicted_class" if classification else ""
    selection_sql = "predicted_class=1" if classification else "rank_position<=?"
    args = [] if classification else [top_count]
    with source_connection(store, files[0], comparison=files[1]) as db:
        for table, source in (("left_ranked", "source"), ("right_ranked", "comparison_source")):
            # 두 결과의 실제 전역 점수 순위를 조건 선택 전에 계산한다.
            db.execute(
                f"CREATE TEMP TABLE {table} AS WITH ranked AS ("
                f"SELECT observation_id,row_index,{field} AS score{label}{predicted},"
                f"row_number() OVER (ORDER BY {field} DESC,row_index ASC) AS rank_position FROM {source}) "
                f"SELECT *, {selection_sql} AS selected FROM ranked", args,
            )
            count, distinct = db.execute(f"SELECT count(*),count(DISTINCT observation_id) FROM {table}").fetchone()
            expected = left["row_count"] if table == "left_ranked" else right["row_count"]
            if count != distinct or count != expected:
                raise InvalidRequestError("저장 관측 ID와 분석 건수가 일치하지 않습니다.")
        db.execute(
            "CREATE TEMP TABLE paired AS SELECT coalesce(l.observation_id,r.observation_id) AS observation_id,"
            " l.row_index AS left_row_index,r.row_index AS right_row_index,"
            " l.rank_position AS left_rank,r.rank_position AS right_rank,"
            " least(l.rank_position,r.rank_position) AS rank_position,"
            " l.score AS left_score,r.score AS right_score,l.selected AS left_selected,r.selected AS right_selected,"
            " l.label AS left_label,r.label AS right_label"
            " FROM left_ranked l FULL OUTER JOIN right_ranked r USING(observation_id)"
        )
        counts = db.execute(
            "SELECT count(*) FILTER (WHERE left_rank IS NOT NULL AND right_rank IS NOT NULL),"
            "count(*) FILTER (WHERE right_rank IS NULL), count(*) FILTER (WHERE left_rank IS NULL),"
            "count(*) FILTER (WHERE left_selected AND right_selected),"
            "count(*) FILTER (WHERE left_selected AND NOT right_selected),"
            "count(*) FILTER (WHERE NOT left_selected AND right_selected),"
            "count(*) FILTER (WHERE NOT left_selected AND NOT right_selected),"
            "count(*) FILTER (WHERE left_rank IS NOT NULL AND right_rank IS NOT NULL AND left_label IS DISTINCT FROM right_label)"
            " FROM paired"
        ).fetchone()
        matched, unmatched_left, unmatched_right, both, left_only, right_only, neither, mismatches = counts
        if mismatches:
            raise InvalidRequestError("같은 관측의 저장 레이블이 서로 다릅니다.")
        where = ["left_rank IS NOT NULL", "right_rank IS NOT NULL"]
        membership = {
            "all": "", "different": "left_selected <> right_selected", "both": "left_selected AND right_selected",
            "left": "left_selected AND NOT right_selected", "right": "NOT left_selected AND right_selected",
            "neither": "NOT left_selected AND NOT right_selected",
        }[selection]
        if membership:
            where.append(membership)
        page_args = []
        if after is not None:
            where.append("(rank_position,observation_id) > (?,?)")
            page_args.extend(after)
        result = db.execute(
            "SELECT observation_id,left_row_index,right_row_index,left_rank,right_rank,rank_position,"
            "left_score,right_score,left_selected,right_selected,left_label AS label FROM paired WHERE "
            + " AND ".join(where) + f" ORDER BY {ordering} LIMIT ?", [*page_args, limit + 1],
        )
        names = [item[0] for item in result.description]
        rows = [dict(zip(names, row, strict=True)) for row in result.fetchall()]

        # 점수 정렬과 조인에는 값 전체를 올리지 않는다. 반환하는 페이지의 입력 행만 원본 결과에서 읽는다.
        visible = rows[:limit]
        if visible:
            for side, source in (("left", "source"), ("right", "comparison_source")):
                columns = {row[0] for row in db.execute(f"DESCRIBE {source}").fetchall()}
                context = [
                    name if name in columns else ("NULL AS " + name)
                    for name in ("features", "observed_at", "observation_group")
                ]
                ids = [row[f"{side}_row_index"] for row in visible]
                query = db.execute(
                    f"SELECT row_index,{','.join(context)} FROM {source} "
                    "WHERE row_index IN (SELECT unnest(?))", [ids],
                )
                actual = {
                    row_index: {"features": features or {}, "observed_at": observed_at, "observation_group": group}
                    for row_index, features, observed_at, group in query.fetchall()
                }
                for row in visible:
                    row[f"{side}_input"] = actual[row[f"{side}_row_index"]]

        boundaries = []
        if not classification:
            for table in ("left_ranked", "right_ranked"):
                value = db.execute(f"SELECT score FROM {table} WHERE rank_position=?", [top_count]).fetchone()[0]
                lo, hi = db.execute(f"SELECT min(rank_position),max(rank_position) FROM {table} WHERE score=?", [value]).fetchone()
                boundaries.append({"score": value, "split_tie": lo <= top_count < hi})
    next_cursor = _encode(visible[-1]["rank_position"], visible[-1]["observation_id"]) if len(rows) > limit else None
    return {
        "left_result_id": left["id"], "right_result_id": right["id"],
        "mode": "model_class" if classification else "rank_count", "top_count": top_count,
        "left_boundary": boundaries[0] if boundaries else None,
        "right_boundary": boundaries[1] if boundaries else None,
        "left_threshold": left["score_summary"].get("threshold") if classification else None,
        "right_threshold": right["score_summary"].get("threshold") if classification else None,
        "matched_count": matched, "unmatched_left": unmatched_left, "unmatched_right": unmatched_right,
        "both": both, "left_only": left_only, "right_only": right_only, "neither": neither,
        "items": visible, "next_cursor": next_cursor,
    }
