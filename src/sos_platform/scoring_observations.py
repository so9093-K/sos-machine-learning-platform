"""불변 Scoring Result의 점수순 관측치를 관측값 색인으로 조회한다."""
import base64
import binascii
import json
from datetime import datetime
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel

from .api_access import ResourceAccess
from .discovery import source_connection
from .duckdb_spill import quoted
from .ml_outputs import BINARY_CLASSIFICATION_OUTPUT
from .scoring_index import rank_of_row, ranked_rows
from .scoring_timeline import scoring_timeline
from .security import Actor, require
from .store import Store


class ScoringObservationOut(BaseModel):
    row_index: int
    anomaly_score: float | None = None
    positive_score: float | None = None
    predicted_class: int | None = None
    label: int | None = None
    features: dict[str, float | int | str | None]
    observed_at: str | None = None
    observation_id: str | None = None


class ScoringObservationsOut(BaseModel):
    items: list[ScoringObservationOut]
    next_cursor: str | None
    result_id: str

class ScoringTimeItem(BaseModel):
    start: str
    end: str
    count: int
    score_min: float
    score_max: float
    feature_min: float | int | None = None
    feature_max: float | int | None = None
    observation: ScoringObservationOut


class ScoringTimelineOut(BaseModel):
    result_id: str
    mode: Literal["points", "intervals", "unavailable"]
    range_start: str | None = None
    range_end: str | None = None
    start: str | None = None
    end: str | None = None
    count: int = 0
    feature: str | None
    items: list[ScoringTimeItem]


_CURSOR_ERROR = "페이지 위치가 올바르지 않습니다. 목록을 새로 조회하세요."


def _cursor(value: str | None) -> int:
    """다음 페이지가 시작하는 점수 순위(0부터)."""
    if value is None:
        return 0
    if len(value) > 160:
        raise HTTPException(status_code=422, detail=_CURSOR_ERROR)
    try:
        item = json.loads(base64.urlsafe_b64decode(value + "=" * (-len(value) % 4)))
        if not isinstance(item, dict) or set(item) != {"rank"} or type(item["rank"]) is not int \
                or item["rank"] < 0:
            raise ValueError
        return item["rank"]
    except (ValueError, TypeError, json.JSONDecodeError, binascii.Error):
        raise HTTPException(status_code=422, detail=_CURSOR_ERROR) from None


def _encode_cursor(rank: int) -> str:
    return base64.urlsafe_b64encode(
        json.dumps({"rank": rank}, separators=(",", ":")).encode("ascii")
    ).decode("ascii").rstrip("=")


def ranked_scoring_rows(
    store: Store, scoring: dict, limit: int, cursor: str | None, *, row_index: int | None = None, start_rank: int | None = None,
) -> dict:
    """고정된 Scoring 결과를 점수 내림차순(동점은 결과 행 번호 오름차순)으로 탐색한다.

    결과마다 한 번 만든 관측값 색인 조각에서 필요한 부분만 읽는다. 페이지마다 전체를 다시 정렬하거나
    결과 파일 전체를 내려받지 않으며, 결과 원본을 수정하지 않는다.
    """
    if sum(value is not None for value in (row_index, cursor, start_rank)) > 1:
        raise HTTPException(status_code=422, detail="행 번호, 페이지 커서, 시작 순위 중 하나만 선택하세요.")
    parts = store.scoring_observation_parts(scoring["id"])
    if not parts:
        # Scoring은 결과를 게시할 때 색인을 함께 게시한다. 색인이 없으면 게시 불변식이 깨진 것이다.
        raise ValueError("Scoring result has no observation index")
    if row_index is not None:
        rank = rank_of_row(store, parts, row_index)
        rows = ranked_rows(store, parts, rank, 1) if rank is not None else []
        has_more = False
    else:
        start = start_rank if start_rank is not None else _cursor(cursor)
        rows = ranked_rows(store, parts, start, limit)
        has_more = start + len(rows) < scoring["row_count"]
    return {
        "items": [
            {"row_index": row["row_index"], "anomaly_score": row.get("anomaly_score"),
             "positive_score": row.get("positive_score"), "predicted_class": row.get("predicted_class"),
             "label": row.get("label"),
             "features": row.get("features") or {},
             "observed_at": row.get("observed_at"),
             "observation_id": row.get("observation_id")}
            for row in rows
        ],
        "next_cursor": _encode_cursor(start + len(rows)) if has_more and rows else None,
        "result_id": scoring["id"],
    }


def search_classification_rows(
    store: Store, scoring: dict, search: str | None, limit: int, cursor: str | None,
    *, predicted_class: int | None = None, observed_label: int | None = None,
) -> dict:
    """저장된 분류·레이블과 문자열 조건을 전체 분석에서 조회한다."""
    if scoring["score_direction"] != BINARY_CLASSIFICATION_OUTPUT.score_direction:
        raise HTTPException(status_code=422, detail="분류 결과에서 클래스 조건을 조회할 수 있습니다.")
    if observed_label is not None and not scoring.get("label_column"):
        raise HTTPException(status_code=422, detail="관측 레이블이 있는 분석에서 레이블 조건을 조회할 수 있습니다.")
    if search is not None and len(scoring["feature_names"]) != 1:
        raise HTTPException(status_code=422, detail="문자열 분류 결과에서 검색할 수 있습니다.")
    start = _cursor(cursor)
    where = []
    params = []
    if search is not None:
        where.append("contains(lower(struct_extract(features, ?)), lower(?))")
        params.extend([scoring["feature_names"][0], search])
    if predicted_class is not None:
        where.append("predicted_class = ?")
        params.append(predicted_class)
    if observed_label is not None:
        where.append("label = ?")
        params.append(observed_label)
    predicate = " WHERE " + " AND ".join(where) if where else ""
    file = {"kind": "file", "location": scoring["location"], "version": scoring["sha256"]}
    with source_connection(store, file) as db:
        result = db.execute(
            f"SELECT * FROM source{predicate} "
            f"ORDER BY {quoted('positive_score')} DESC, row_index ASC LIMIT ? OFFSET ?",
            [*params, limit + 1, start],
        )
        names = [item[0] for item in result.description]
        rows = [dict(zip(names, row, strict=True)) for row in result.fetchall()]
    return {"items": rows[:limit], "result_id": scoring["id"],
            "next_cursor": _encode_cursor(start + limit) if len(rows) > limit else None}


READ_JOB = Depends(require("job.read"))


def scoring_observations_router(store: Store, access: ResourceAccess) -> APIRouter:
    router = APIRouter()

    @router.get(
        "/api/ml/scoring/results/{result_id}/observations",
        tags=["Scoring"],
        summary="점수화 결과 관측치 탐색",
        description=(
            "보존된 점수와 관측 근거를 점수 내림차순(동점은 결과 행 번호 오름차순)으로 조회합니다. 결과마다 "
            "한 번 만든 관측값 색인으로 조회하며 클래스·문자열 조건은 전체 저장 결과에서 수행합니다. 결과 행 번호는 "
            "원본 이벤트의 고유 식별자가 아닙니다."
        ),
        response_model=ScoringObservationsOut,
    )
    def list_scoring_observations(
        result_id: str,
        limit: int = Query(default=25, ge=1, le=100),
        cursor: str | None = Query(default=None, max_length=160),
        row_index: int | None = Query(default=None, ge=0),
        search: str | None = Query(default=None, min_length=1, max_length=256),
        predicted_class: int | None = Query(default=None, ge=0, le=1),
        observed_label: int | None = Query(default=None, ge=0, le=1),
        start_rank: int | None = Query(default=None, ge=0, description="점수 내림차순 시작 순위(0부터). cursor 및 row_index와 함께 사용할 수 없음."),
        actor: Actor = READ_JOB,
    ):
        scoring = store.get_scoring_result(result_id)
        if scoring is None:
            raise HTTPException(status_code=404, detail="점수 결과를 찾을 수 없습니다.")
        access.check_ownership(actor, scoring["owner_actor"], "scoring_result", result_id)
        if search is not None or predicted_class is not None or observed_label is not None:
            if row_index is not None or start_rank is not None:
                raise HTTPException(status_code=422, detail="조건 검색과 행·순위 조회는 별도입니다.")
            return search_classification_rows(store, scoring, search, limit, cursor,
                                              predicted_class=predicted_class, observed_label=observed_label)
        return ranked_scoring_rows(store, scoring, limit, cursor, row_index=row_index, start_rank=start_rank)

    @router.get(
        "/api/ml/scoring/results/{result_id}/timeline",
        tags=["Scoring"],
        summary="시간순 관측값 및 점수 탐색",
        description="시간 범위에서 실제 관측 또는 구간별 극값과 최고 점수 관측을 조회합니다.",
        response_model=ScoringTimelineOut,
    )
    def list_scoring_timeline(
        result_id: str,
        start: datetime | None = None,
        end: datetime | None = None,
        feature: str | None = Query(default=None, min_length=1, max_length=256),
        limit: int = Query(default=240, ge=2, le=500),
        actor: Actor = READ_JOB,
    ):
        scoring = store.get_scoring_result(result_id)
        if scoring is None:
            raise HTTPException(status_code=404, detail="점수 결과를 찾을 수 없습니다.")
        access.check_ownership(actor, scoring["owner_actor"], "scoring_result", result_id)
        return scoring_timeline(store, scoring, start=start, end=end, feature=feature, limit=limit)

    return router
