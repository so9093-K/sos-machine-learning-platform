"""ML Training HTTP 계약. 앱의 인증·소유권·멱등성 검사를 그대로 사용한다."""

from fastapi import APIRouter, Depends, Header, HTTPException, Request

from .api_access import ResourceAccess
from .schemas import (
    JobOut,
    MLForkRequest,
    MLTrainingInputPolicy,
    MLTrainRequest,
)
from .security import Actor, require
from .store import Store

TRAIN_MODEL_DEP = Depends(require("model.train"))


def training_router(store: Store, access: ResourceAccess) -> APIRouter:
    """학습·Fork 제출을 앱의 공통 검증 규칙에 연결한다. 진행 조회·취소는 공통 Job API가 맡는다."""
    router = APIRouter()

    @router.post(
        "/api/ml/train/jobs",
        tags=["Training"],
        summary="Isolation Forest 학습 작업 제출",
        description="Dataset 판본과 모델 설정을 고정해 비동기 학습을 접수합니다. 202 Accepted는 학습 완료를 의미하지 않습니다.",
        status_code=202,
        response_model=JobOut,
    )
    def create_training_job(
        body: MLTrainRequest,
        request: Request,
        actor: Actor = TRAIN_MODEL_DEP,
        idempotency_key: str | None = Header(
            default=None,
            alias="Idempotency-Key",
            min_length=8,
            max_length=128,
            pattern=r"^[A-Za-z0-9][A-Za-z0-9._:-]*$",
        ),
    ):
        dataset = access.dataset(body.dataset_id, actor)
        access.require_submission_key(idempotency_key)
        from .ml_if_config import IsolationForestConfig

        try:
            IsolationForestConfig(**body.params.model_dump())
        except ValueError as exc:
            raise HTTPException(status_code=422, detail="학습 매개변수가 올바르지 않습니다.") from exc
        return store.create_job(
            kind="ml_train",
            dataset_id=dataset["id"],
            spec={
                "algorithm": "isolation_forest",
                "registry_key": body.registry_key,
                **({"topic_id": body.topic_id} if body.topic_id is not None else {}),
                "experiment_title": body.experiment_title.strip(),
                "dataset_version": dataset["version"],
                "features": body.features,
                **({"feature_metadata": body.model_dump(mode="json", exclude_none=True)["feature_metadata"]}
                   if body.feature_metadata is not None else {}),
                "params": body.params.model_dump(),
                "training_input": body.training_input.model_dump(),
                "missing_policy": body.missing_policy,
                "temporal_split": (
                    body.temporal_split.model_dump(mode="json")
                    if body.temporal_split is not None else None
                ),
            },
            owner_actor=actor.id,
            actor_type=actor.kind,
            request_id=request.state.request_id,
            idempotency_key=idempotency_key,
        )

    def existing_ml_training_job(job_id: str, actor: Actor) -> dict:
        item = access.job(job_id, actor)
        if item["kind"] != "ml_train":
            raise HTTPException(status_code=404, detail="학습 작업을 찾을 수 없습니다.")
        return item

    @router.post(
        "/api/ml/train/jobs/{source_job_id}/fork",
        tags=["Training"],
        summary="기존 학습 설정으로 새 학습 시작",
        status_code=202,
        response_model=JobOut,
    )
    def fork_training_job(
        source_job_id: str,
        body: MLForkRequest,
        request: Request,
        actor: Actor = TRAIN_MODEL_DEP,
        idempotency_key: str | None = Header(
            default=None,
            alias="Idempotency-Key",
            min_length=8,
            max_length=128,
            pattern=r"^[A-Za-z0-9][A-Za-z0-9._:-]*$",
        ),
    ):
        source = existing_ml_training_job(source_job_id, actor)
        if source["status"] != "Succeeded":
            raise HTTPException(status_code=409, detail="완료된 학습 작업만 복제할 수 있습니다.")
        dataset = access.dataset(source["dataset_id"], actor)
        if dataset["version"] != source["spec"]["dataset_version"]:
            raise HTTPException(status_code=409, detail="학습 Dataset 판본을 사용할 수 없습니다.")
        access.require_submission_key(idempotency_key)
        params = body.params.model_dump() if body.params is not None else source["spec"]["params"]
        from .ml_if_config import IsolationForestConfig

        try:
            IsolationForestConfig(**params)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail="모델 매개변수가 올바르지 않습니다.") from exc
        # 기존 Job 명세를 복제한다. 수정 가능한 현재 분류나 데이터 Shape로 재추론하지 않는다.
        topic_id = body.topic_id if "topic_id" in body.model_fields_set else source["spec"].get("topic_id")
        return store.create_job(
            kind="ml_train",
            dataset_id=dataset["id"],
            spec={
                "algorithm": source["spec"]["algorithm"],
                **({"topic_id": topic_id} if topic_id is not None else {}),
                "registry_key": body.registry_key or source["spec"]["registry_key"],
                "experiment_title": source["spec"]["experiment_title"],
                "dataset_version": source["spec"]["dataset_version"],
                "features": source["spec"]["features"],
                **({"feature_metadata": source["spec"]["feature_metadata"]}
                   if "feature_metadata" in source["spec"] else {}),
                "params": params,
                "training_input": MLTrainingInputPolicy.model_validate(
                    source["spec"]["training_input"]
                ).model_dump(),
                "missing_policy": source["spec"]["missing_policy"],
                "temporal_split": source["spec"]["temporal_split"],
                "forked_from_job_id": source_job_id,
            },
            request_id=request.state.request_id,
            owner_actor=actor.id,
            actor_type=actor.kind,
            idempotency_key=idempotency_key,
        )

    return router
