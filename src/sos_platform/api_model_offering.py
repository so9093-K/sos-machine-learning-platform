"""개발·배포 과정이 준비한 모델 판본을 사용자의 적용 대상으로 제공하는 계약.

제공·중단은 모델을 소유한 자동화 계정이나 관리자가 API로 수행한다. 제공은 판본의
조회·새 계산과 제공자가 함께 공개한 기록·전망의 조회만 허용하며 학습 Dataset·학습 Job·실험 기록의 소유권 검사는 유지한다.
"""

from fastapi import APIRouter, Depends, HTTPException, Query

from .analysis_topics import topic
from .api_access import ResourceAccess
from .ml_input import ordered_playground_input
from .model_use import use_blocked
from .pagination import decode_cursor, page_from_rows
from .schemas import (
    ModelOfferingPageOut,
    ModelOfferingRequest,
    ModelOfferingStateOut,
    ModelOutlookOut,
    ModelOutlookRequest,
    PublishedEvaluationsRequest,
    PublishedRecordsRequest,
)
from .security import Actor, require
from .store import Store
from .store_models import ModelOfferingUnavailable

READ_JOB = Depends(require("job.read"))
MANAGE_MODEL = Depends(require("model.manage"))


def model_offering_router(store: Store, access: ResourceAccess) -> APIRouter:
    router = APIRouter()

    def offering_state(model: dict, actor: Actor) -> dict:
        offering = store.get_model_offering(model["id"]) or {}
        owned = model.get("owner_actor") == actor.id
        available = use_blocked(model) is None
        offered = bool(offering) and offering.get("withdrawn_at") is None and available
        return {
            "offered": offered,
            "can_apply": available and (offered or owned or actor.privileged),
            "title": offering.get("title"),
            "description": offering.get("description"),
            "offered_by": offering.get("offered_by"),
            "offered_at": offering.get("offered_at"),
            "withdrawn_at": offering.get("withdrawn_at"),
            "owned": owned,
            # 공급자가 명시적으로 공개한 평가 요약만 보인다. 공개하지 않은 평가는 계속 비공개다.
            "published_evaluations": store.list_offering_evaluations(model["id"]),
            # 기록에는 관측값이 있다. 제공을 중단하면 다른 Actor에게는 공개를 멈춘다.
            "published_records": store.list_offering_records(model["id"])
            if owned or actor.privileged or (offering and offering.get("withdrawn_at") is None) else [],
        }

    @router.get(
        "/api/ml/offered-models",
        tags=["Models"],
        summary="제공 중인 모델 판본 조회",
        description="제공 중인 활성 모델 판본을 최근 제공 순으로 반환합니다. "
        "학습 Dataset과 학습 기록의 열람 권한은 포함하지 않습니다.",
        response_model=ModelOfferingPageOut,
    )
    def list_offered_models(
        limit: int = Query(default=50, ge=1, le=100),
        cursor: str | None = Query(default=None, max_length=512),
        topic_id: str | None = Query(default=None, max_length=64),
        search: str | None = Query(default=None, max_length=256),
        actor: Actor = READ_JOB,
    ):
        if topic_id is not None and topic(topic_id) is None:
            raise HTTPException(status_code=422, detail="등록되지 않은 분석 주제입니다.")
        rows = store.list_model_offerings(
            limit=limit + 1, before=decode_cursor(cursor, "제공 모델"),
            topic_id=topic_id, search=search, actor_id=actor.id, privileged=actor.privileged,
        )
        page = page_from_rows(rows, limit)
        page["items"] = [{**item, "model": access.model_response(item["model"], actor)}
                         for item in page["items"]]
        return page

    @router.get(
        "/api/ml/models/{revision_id}/offering",
        tags=["Models"],
        summary="모델 판본의 제공 상태 조회",
        response_model=ModelOfferingStateOut,
    )
    def get_model_offering(revision_id: str, actor: Actor = READ_JOB):
        return offering_state(access.readable_model(revision_id, actor), actor)

    @router.put(
        "/api/ml/models/{revision_id}/offering",
        tags=["Models"],
        summary="모델 판본 제공·설명 갱신",
        description="모델을 소유한 자동화 계정이 판본을 사용자의 적용 대상으로 제공합니다. "
        "설명에는 목적·적용 대상 데이터·한계를 적습니다.",
        response_model=ModelOfferingStateOut,
    )
    def offer_model(revision_id: str, body: ModelOfferingRequest, actor: Actor = MANAGE_MODEL):
        access.owned_model(revision_id, actor)
        try:
            store.offer_model(
                revision_id,
                title=body.title,
                description=body.description,
                actor_id=actor.id,
                actor_type=actor.kind,
                owner_actor=None if actor.privileged else actor.id,
            )
        except LookupError as exc:
            raise HTTPException(status_code=404, detail="모델 판본을 찾을 수 없습니다.") from exc
        except ModelOfferingUnavailable as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        return offering_state(access.owned_model(revision_id, actor), actor)

    @router.put(
        "/api/ml/models/{revision_id}/offering/evaluations",
        tags=["Models"],
        summary="제공 모델의 공개 평가 근거 갱신",
        description="모델 소유 계정이 이 판본의 점수로 만든 자기 평가 중 사용자에게 공개할 평가와 기준 데이터 "
        "설명을 정합니다. 목록 전체를 바꾸며, 빈 목록은 공개를 모두 거둡니다. 평가 Dataset·관측값은 공개하지 "
        "않고 집계 요약만 보입니다.",
        response_model=ModelOfferingStateOut,
    )
    def publish_offering_evaluations(
        revision_id: str, body: PublishedEvaluationsRequest, actor: Actor = MANAGE_MODEL,
    ):
        access.owned_model(revision_id, actor)
        try:
            store.set_offering_evaluations(
                revision_id,
                [item.model_dump() for item in body.evaluations],
                actor_id=actor.id,
                actor_type=actor.kind,
                owner_actor=None if actor.privileged else actor.id,
                privileged=actor.privileged,
            )
        except LookupError as exc:
            raise HTTPException(status_code=404, detail="모델 판본을 찾을 수 없습니다.") from exc
        return offering_state(access.owned_model(revision_id, actor), actor)

    @router.put(
        "/api/ml/models/{revision_id}/offering/records",
        tags=["Models"],
        summary="제공 모델의 공개 기록 갱신",
        description="모델 소유 계정이 이 판본이나 같은 모델 그룹의 판본으로 만든 자기 분석 중 모델과 함께 공개할 "
        "분석과 설명을 정합니다. 모델을 제공하는 동안 다른 사용자가 그 분석의 관측값과 결과를 읽을 수 있습니다. "
        "목록 전체를 바꾸며 빈 목록은 공개를 모두 거둡니다. 원본 Dataset은 공개하지 않습니다.",
        response_model=ModelOfferingStateOut,
    )
    def publish_offering_records(revision_id: str, body: PublishedRecordsRequest, actor: Actor = MANAGE_MODEL):
        access.owned_model(revision_id, actor)
        try:
            store.set_offering_records(
                revision_id, [item.model_dump() for item in body.records], actor_id=actor.id,
                actor_type=actor.kind, owner_actor=None if actor.privileged else actor.id,
                privileged=actor.privileged,
            )
        except LookupError as exc:
            raise HTTPException(status_code=404, detail="모델 판본을 찾을 수 없습니다.") from exc
        return offering_state(access.owned_model(revision_id, actor), actor)

    @router.get(
        "/api/ml/models/{revision_id}/offering/outlook",
        tags=["Models"],
        summary="제공 모델의 전망 입력 조회",
        description="앞으로의 시각에 대한 최신 모델 입력과 그 직전까지의 실제값을 반환합니다. 예측은 온라인 추론으로 계산합니다.",
        response_model=ModelOutlookOut,
    )
    def get_model_outlook(revision_id: str, actor: Actor = READ_JOB):
        model = access.readable_model(revision_id, actor)
        outlook = store.get_offering_outlook(model["id"])
        if outlook is None or not offering_state(model, actor)["can_apply"]:
            raise HTTPException(status_code=404, detail="전망 입력을 찾을 수 없습니다.")
        return outlook

    @router.put(
        "/api/ml/models/{revision_id}/offering/outlook",
        tags=["Models"],
        summary="제공 모델의 전망 입력 교체",
        description="모델을 소유한 자동화 계정이 앞으로의 시각에 대한 모델 입력과 최근 실제값을 등록합니다. 판본마다 한 건이며 "
        "이전 전망을 교체합니다. Dataset과 분석 결과는 만들지 않습니다.",
        response_model=ModelOutlookOut,
    )
    def publish_model_outlook(revision_id: str, body: ModelOutlookRequest, actor: Actor = MANAGE_MODEL):
        model = access.owned_model(revision_id, actor)
        try:
            for item in body.inputs:
                ordered_playground_input(model, item.features)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=f"모델 입력과 맞지 않는 전망입니다: {exc}") from exc
        try:
            store.set_offering_outlook(
                revision_id, source=body.source, inputs=[item.model_dump(mode="json") for item in body.inputs],
                recent=[item.model_dump(mode="json") for item in body.recent],
                actor_id=actor.id, actor_type=actor.kind, owner_actor=None if actor.privileged else actor.id,
            )
        except LookupError as exc:
            raise HTTPException(status_code=404, detail="모델 판본을 찾을 수 없습니다.") from exc
        except ModelOfferingUnavailable as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        return store.get_offering_outlook(revision_id)

    @router.delete(
        "/api/ml/models/{revision_id}/offering",
        tags=["Models"],
        summary="모델 판본 제공 중단",
        description="새 적용과 공개 기록·전망의 공개를 중단합니다. 사용자가 이미 만든 결과와 제공 기록은 "
        "유지합니다.",
        response_model=ModelOfferingStateOut,
    )
    def withdraw_model_offering(revision_id: str, actor: Actor = MANAGE_MODEL):
        access.owned_model(revision_id, actor)
        try:
            store.withdraw_model_offering(
                revision_id,
                actor_id=actor.id,
                actor_type=actor.kind,
                owner_actor=None if actor.privileged else actor.id,
            )
        except LookupError as exc:
            raise HTTPException(status_code=404, detail="모델 판본을 찾을 수 없습니다.") from exc
        return offering_state(access.owned_model(revision_id, actor), actor)

    return router
