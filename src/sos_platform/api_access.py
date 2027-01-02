"""API 라우터가 공유하는 리소스 접근 확인."""

import logging

from fastapi import HTTPException

from .errors import PlatformError
from .observability import emit
from .security import Actor, resource_allowed
from .store import Store


class ResourceAccess:
    """Actor의 리소스 소유권·모델 제공 범위·제출 키 정책을 한곳에서 판정한다.

    모든 거부는 존재 여부를 숨기는 404이며, 소유권 거부는 감사 기록에 남긴다.
    """

    def __init__(self, store: Store, identity_mode: str) -> None:
        self._store = store
        self._identity_mode = identity_mode

    def check_ownership(self, actor: Actor, owner: str | None, kind: str, identifier: str) -> None:
        """소유자·관리자가 아니면 404로 거부하고 거부 사실을 감사한다."""
        try:
            resource_allowed(actor, owner)
        except HTTPException:
            try:
                self._store.record_audit(
                    actor_id=actor.id,
                    actor_type=actor.kind,
                    action="security.resource_access_denied",
                    resource_type=kind,
                    resource_id=identifier,
                    decision="deny",
                    outcome="denied",
                    reason="ownership",
                )
            except Exception:
                emit(
                    "audit.resource_denial.record_failed",
                    service="sos-api",
                    level=logging.ERROR,
                    error_code="SOS-API-INTERNAL",
                )
            raise

    def dataset(self, dataset_id: str, actor: Actor) -> dict:
        item = self._store.get_dataset(dataset_id)
        if not item:
            raise HTTPException(status_code=404, detail="Dataset을 찾을 수 없습니다.")
        self.check_ownership(actor, item.get("owner_actor"), "dataset", dataset_id)
        return item

    def job(self, job_id: str, actor: Actor) -> dict:
        item = self._store.get_job(job_id)
        if not item:
            raise HTTPException(status_code=404, detail="작업을 찾을 수 없습니다.")
        self.check_ownership(actor, item.get("owner_actor"), "job", job_id)
        return item

    def scoring_result(self, result_id: str, actor: Actor, *, published: bool = False) -> dict:
        """소유자·관리자의 점수 결과. published이면 제공자가 모델과 함께 공개한 분석도 허용한다.

        공개는 관측값과 결과의 조회에만 쓴다. 판정·평가·설명처럼 새 기록을 만드는 경로는 published를 지정하지 않는다.
        """
        item = self._store.get_scoring_result(result_id)
        if item is None:
            raise HTTPException(status_code=404, detail="점수 결과를 찾을 수 없습니다.")
        owned = actor.privileged or item["owner_actor"] == actor.id
        if owned or not (published and self._store.is_published_result(result_id)):
            self.check_ownership(actor, item["owner_actor"], "scoring_result", result_id)
        return item

    def require_submission_key(self, value: str | None) -> None:
        """외부 토큰 API에서 무키 Job 재전송을 기본 거부한다."""
        if self._identity_mode == "token" and value is None:
            raise PlatformError("SOS-JOB-IDEMPOTENCY-REQUIRED")

    def model(self, revision_id: str) -> dict:
        """권한 판정 전의 모델 판본 조회. 응답에 직접 쓰지 않는다."""
        item = self._store.get_model_revision(revision_id)
        if item is None:
            raise HTTPException(status_code=404, detail="모델 판본을 찾을 수 없습니다.")
        return item

    def model_allowed(self, actor: Actor, model: dict, *, for_new_work: bool) -> dict:
        """소유자·관리자가 아니면 소유자가 제공한 판본만 허용한다.

        제공이 중단된 판본은 계속 읽을 수 있지만 새 계산에는 사용할 수 없다.
        """
        if not actor.privileged and model.get("owner_actor") != actor.id:
            offering = self._store.get_model_offering(model["id"])
            if offering is not None and (offering["withdrawn_at"] is None or not for_new_work):
                return model
        self.check_ownership(actor, model.get("owner_actor"), "model", model["id"])
        return model

    def readable_model(self, revision_id: str, actor: Actor) -> dict:
        return self.model_allowed(actor, self.model(revision_id), for_new_work=False)

    def model_response(self, model: dict, actor: Actor) -> dict:
        """조회 응답만 Actor에 맞게 투영한다. Worker·추론의 원본 판본은 변경하지 않는다."""
        visible = actor.privileged or model.get("owner_actor") == actor.id
        # 제공 이름은 공급자가 명시적으로 지정한다. 그룹 이름·설명은 소유자/관리자만 이용한다.
        # 기본 그룹은 서로 다른 모델을 담을 수 있으므로 저장된 제목과 관계없이 모델 이름으로 추정하지 않는다.
        group_title = None if model.get("registry_key") == "default" else model.get("group_title")
        display = {
            "display_name": model.get("offering_title") or (group_title if visible else None),
            "usage_description": model.get("offering_description") or
            ((model.get("group_description") or None) if visible else None),
        }
        if visible:
            return {**model, **display, "creation_evidence_visible": True}
        # 최상위도 허용한 사용 정보만 반환한다. 새 내부 필드를 자동 공개하지 않는다.
        # 생산 방식(source_kind)은 공개하되 출처 상세(source·Dataset·Job)는 공개하지 않는다.
        response = {key: model[key] for key in (
            "id", "algorithm", "topic_id", "source_kind", "features", "created_at", "registry_version",
            "lifecycle_state", "archived_at", "group_archived_at",
        ) if key in model}
        response.update(display, creation_evidence_visible=False)
        runtime = model["runtime"]
        # 소비자에게 필요한 입력·출력·실행 호환 정보만 허용한다. 내부 선택 정책은 포함하지 않는다.
        public_runtime = {key: runtime[key] for key in (
            "model_format", "artifact_schema", "loading", "output", "feature_dtypes",
            "feature_reference_medians", "feature_metadata", "preprocessing_mode", "classification",
            "regression", "python", "numpy", "scikit_learn", "polars", "skops",
        ) if key in runtime}
        profile = runtime.get("feature_training_profile")
        if isinstance(profile, dict):
            public_profile = {key: profile[key] for key in ("method", "input_space") if key in profile}
            ranges = profile.get("features")
            if isinstance(ranges, dict):
                public_profile["features"] = {
                    name: {key: ranges[name][key] for key in ("min", "p10", "p50", "p90", "max")
                           if key in ranges[name]}
                    for name in model["features"] if isinstance(ranges.get(name), dict)
                }
            public_runtime["feature_training_profile"] = public_profile
        response["runtime"] = public_runtime
        # Histogram의 건수를 합해도 학습 행 수를 알 수 있으므로 요약 전체를 공급자 전용으로 둔다.
        response["training_score_summary"] = {}
        return response

    def owned_model(self, revision_id: str, actor: Actor) -> dict:
        item = self.model(revision_id)
        self.check_ownership(actor, item.get("owner_actor"), "model", item["id"])
        return item
