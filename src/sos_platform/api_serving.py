"""온라인 서빙 Endpoint 관리와 동기 추론 API.

외부 소비자는 Ray가 아니라 이 API를 쓴다. SOS가 인증·모델 접근·입력 서명을 판정한 뒤
내부 Serve 경로로 중계한다. 배포·전환·중단(model.manage)과 추론 호출(model.infer)은
다른 권한이다. 실제 실행 상태는 Ray Serve에서 그때그때 읽고 저장하지 않는다.
"""

import math
import os
from concurrent.futures import ThreadPoolExecutor
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field, StrictFloat, StrictInt, StrictStr

from .api_access import ResourceAccess
from .errors import InvalidRequestError, PlatformError
from .ml_input import MAX_ONLINE_INFERENCE_ROWS, ordered_playground_input
from .ml_outputs import response_matches, revision_output_contract
from .model_use import use_blocked
from .security import Actor, require
from .serving_client import (
    FAILED_STATUSES,
    REPLICA_CPUS,
    ServingClient,
    ServingRequestRejected,
    ServingUnavailable,
    application_config,
    application_name,
    application_status,
    replica_capacity,
    replica_matches,
)
from .store import Store
from .store_serving import ServingChangeRejected

READ_JOB = Depends(require("job.read"))
MANAGE_MODEL = Depends(require("model.manage"))
INFER = Depends(require("model.infer"))
# 실행 상태 조회와 복제본 준비 확인을 동시에 실행하는 수. Runtime이 응답하지 않아도 목록 응답이
# Endpoint 수만큼 늘지 않게 하되, 한 요청이 Runtime에 보내는 동시 요청은 이 수로 제한한다.
RUNTIME_CHECK_CONCURRENCY = 8


class ServingEndpointCreate(BaseModel):
    name: str = Field(min_length=2, max_length=63, pattern=r"^[a-z0-9][a-z0-9-]*[a-z0-9]$")
    model_revision_id: str = Field(min_length=1, max_length=36)


class ServingRevisionRequest(BaseModel):
    model_revision_id: str = Field(min_length=1, max_length=36)


class ServingStateRequest(BaseModel):
    desired_state: Literal["serving", "stopped"]


class ServingApplicationOut(BaseModel):
    model_revision_id: str
    runtime_application: str = Field(description="서빙 Runtime의 애플리케이션 이름. 로컬 운영 도구에서 찾을 때 쓴다.")
    status: str = Field(description="Dashboard에서 관측한 배포 상태. OUT_OF_SYNC는 의도와 다른 배포 설정이다. "
                        "실제 활성 판본의 추론 준비 여부는 Endpoint의 ready로 구별한다.")
    status_reason: str | None = Field(
        default=None, description="실패 원인이나 준비가 늦어지는 이유. 소유자·관리자에게만 보인다.")


class ServingRuntimeOut(BaseModel):
    reachable: bool = Field(description="배포 운영 상태를 조회하는 Ray Dashboard에 연결 가능함")
    active: ServingApplicationOut | None = None
    pending: ServingApplicationOut | None = None


class ServingEndpointOut(BaseModel):
    id: str
    name: str
    desired_state: Literal["serving", "stopped"]
    ready: bool = Field(description="실제 활성 복제본이 의도한 판본·설정 지문으로 응답함. Dashboard 가용성과 별개다.")
    active_model_revision_id: str | None
    pending_model_revision_id: str | None = None
    previous_model_revision_id: str | None = None
    owned: bool = Field(description="호출한 계정이 이 Endpoint의 소유자다.")
    manageable: bool = Field(description="소유자 또는 관리자라 전환·중단·삭제를 할 수 있다.")
    owner_actor: str | None = Field(default=None, description="관리할 수 있는 사용자에게만 보인다.")
    created_at: str
    updated_at: str
    runtime: ServingRuntimeOut


class PredictionRequest(BaseModel):
    expected_model_revision_id: str | None = Field(
        default=None, min_length=1, max_length=36,
        description="지정하면 활성 판본이 달라진 경우 계산하지 않습니다.",
    )
    inputs: list[dict[str, StrictFloat | StrictInt | StrictStr | None]] = Field(
        min_length=1, max_length=MAX_ONLINE_INFERENCE_ROWS,
        description="관측값별 모델 입력 Feature. 이름은 모델 입력 서명과 같아야 하며 null은 결측이다.",
    )
    include_contributions: bool = Field(
        default=False, description="입력이 점수에 준 기여도를 함께 반환한다. Isolation Forest 모델은 "
        "contribution_reference가 필요하며, 지원하지 않는 모델의 관측은 null이다.")
    contribution_reference: dict[str, StrictFloat | StrictInt | StrictStr | None] | None = Field(
        default=None, description="기여도를 구할 때 비교할 기준 관측값. inputs와 같은 입력 서명을 따른다. "
        "문자열 분류 모델은 모델의 기본값을, 값 예측 모델은 판본에 기록한 기준 조건을 쓰므로 사용하지 않는다.")


class TermContributionOut(BaseModel):
    term: str
    contribution: float


class InputContributionsOut(BaseModel):
    """문자열 분류 입력의 기여도. 척도는 확률이 아닌 모델의 선형 출력(log-odds)이다."""

    scale: Literal["log_odds"]
    baseline: float
    positive_total: float
    negative_total: float
    terms: list[TermContributionOut] = Field(description="영향이 큰 문자 패턴. 영향의 크기 순서다.")
    other_total: float
    characters: list[float] | None = Field(
        default=None, description="정규화 입력의 글자별 기여도. 글자 수와 길이가 같으며 긴 입력에서는 생략한다.")


class FeatureContributionsOut(BaseModel):
    """기준 관측과 점수가 달라진 만큼의 특성별 기여도. baseline과 모든 기여도의 합은 log2(이상 점수)와 같다."""

    scale: Literal["log2_score"]
    baseline: float = Field(description="기준 관측의 log2(이상 점수).")
    features: dict[str, float] = Field(
        description="특성별 기여도. 2의 거듭제곱으로 바꾸면 그 특성이 점수에 곱한 배수다. 기준과 값이 같으면 0이다.")


class GroupContributionOut(BaseModel):
    label: str
    contribution: float


class ValueContributionsOut(BaseModel):
    """판본에 기록한 기준 조건과 예측값이 달라진 만큼의 입력 묶음별 기여도. 모두 더하면 예측값이다."""

    scale: Literal["target_unit"]
    baseline: float = Field(description="모든 묶음이 기준 조건일 때의 예측값. 나머지 입력은 관측값과 같다.")
    groups: list[GroupContributionOut]


class PredictionOut(BaseModel):
    endpoint_id: str
    model_revision_id: str
    output_type: str
    score_direction: str
    score_scale: str
    outputs: list[dict[str, float | int]] = Field(
        description="입력 순서대로 관측별 결과. 구조는 output_type이 정한다.")
    normalized_inputs: list[dict[str, str]] | None = Field(
        default=None, description="문자열 모델에서 실제 계산에 사용한 정규화 입력. 숫자 모델에서는 생략한다.")
    contributions: list[InputContributionsOut | FeatureContributionsOut | ValueContributionsOut | None] | None = Field(
        default=None, description="요청한 경우 관측별 입력 기여도. 기여도를 지원하지 않는 모델의 관측은 null이다.")


def _inference_row(model: dict, values: dict, label: str) -> list[float | str | None]:
    """입력 서명을 확인한 순서 있는 행. JSON은 NaN을 담지 못하므로 결측은 null로 전달하고 서빙 Runtime이 되돌린다."""
    try:
        ordered = ordered_playground_input(model, values)
    except InvalidRequestError as exc:
        raise InvalidRequestError(f"{label} · {exc}") from exc
    except ValueError as exc:
        raise InvalidRequestError(f"{label}이 모델의 입력 Feature 이름·자료형·결측·값 범위 조건과 맞지 않습니다.") from exc
    return [None if isinstance(value, float) and math.isnan(value) else value for value in ordered]


def _status_reason(application: dict, status: str) -> str | None:
    """실패하면 traceback 대신 마지막 원인 문장을, 자원을 기다리면 그 이유를 보인다."""
    messages = [application.get("message") or ""] + [
        deployment.get("message") or "" for deployment in (application.get("deployments") or {}).values()]
    lines = [line.strip() for message in messages for line in message.splitlines() if line.strip()]
    if status == "DEPLOYING" and any("to be scheduled" in line for line in lines):
        # Ray는 복제본을 둘 자원이 없으면 30초 뒤부터 배치 대기를 알린다.
        return (f"서빙 Runtime에 이 판본의 복제본(CPU {REPLICA_CPUS})을 실행할 자원이 없어 대기 중입니다. "
                "쓰지 않는 Endpoint를 중단하거나 서빙 CPU(SOS_SERVING_CPUS)를 늘리세요.")
    if status not in FAILED_STATUSES or not lines:
        return None
    # "sos_platform.errors.PlatformError: 사유"처럼 예외 경로가 붙은 끝 줄에서 사유만 남긴다.
    head, separator, reason = lines[-1].partition(": ")
    return (reason if separator and "." in head and " " not in head else lines[-1])[:300]


def serving_router(store: Store, access: ResourceAccess) -> APIRouter:
    router = APIRouter()
    client = ServingClient.from_env()
    timeout = float(os.getenv("SOS_SERVING_TIMEOUT_SECONDS", "10"))

    def runtime_applications() -> dict[str, dict] | None:
        if client is None:
            return None
        try:
            return client.applications()
        except (ServingUnavailable, ServingRequestRejected):
            return None

    def desired_applications() -> dict[str, dict]:
        """지금 의도한 애플리케이션 Config. 실제 Config와 비교해 준비 여부를 판정한다."""
        return {app["name"]: app for app in (
            application_config(item["endpoint_id"], item["revision"])
            for item in store.serving_applications())}

    def capacity() -> int:
        """서빙 Runtime이 지금 실행할 수 있는 복제본 수. 확인할 수 없으면 새 서빙 의도를 받지 않는다."""
        if client is None:
            raise PlatformError("SOS-SERVING-UNAVAILABLE")
        try:
            return replica_capacity(client.cpu_capacity())
        except (ServingUnavailable, ServingRequestRejected) as exc:
            raise PlatformError("SOS-SERVING-UNAVAILABLE") from exc

    def runtime_snapshot(endpoints: list[dict], desired: dict[str, dict]
                         ) -> tuple[dict[str, dict] | None, dict[str, bool]]:
        """실행 상태와 서빙 의도인 Endpoint의 활성 판본 준비 여부를 함께 조회한다.

        준비 여부는 Dashboard 상태가 아니라 실제 복제본의 응답으로 판정하며, 조회는 동시에 실행한다.
        """
        targets = [(item["id"], item["active_model_revision_id"]) for item in endpoints
                   if item["desired_state"] == "serving" and item["active_model_revision_id"]]
        if client is None:
            return None, {}
        with ThreadPoolExecutor(max_workers=min(RUNTIME_CHECK_CONCURRENCY, len(targets) + 1)) as pool:
            applications = pool.submit(runtime_applications)
            checks = {endpoint_id: pool.submit(client.is_ready, endpoint_id, revision_id,
                                               desired.get(application_name(endpoint_id, revision_id)))
                      for endpoint_id, revision_id in targets}
            return applications.result(), {key: check.result() for key, check in checks.items()}

    def endpoint_view(endpoint: dict, actor: Actor, manageable: bool,
                      applications: dict[str, dict] | None, desired: dict[str, dict],
                      ready: bool) -> dict:
        def application(revision_id: str | None) -> dict | None:
            if not revision_id:
                return None
            name = application_name(endpoint["id"], revision_id)
            app = applications.get(name) if applications is not None else None
            status = application_status(app, desired.get(name)) if applications is not None else "UNKNOWN"
            return {"model_revision_id": revision_id, "runtime_application": name, "status": status,
                    "status_reason": _status_reason(app, status) if manageable and app else None}
        active = application(endpoint["active_model_revision_id"])
        return {
            **{key: endpoint[key] for key in ("id", "name", "desired_state", "created_at",
                                             "updated_at", "active_model_revision_id")},
            # 전환·롤백 대상과 소유자는 운영 정보다. 소비자에게는 활성 판본만 보인다.
            "pending_model_revision_id": endpoint["pending_model_revision_id"] if manageable else None,
            "previous_model_revision_id": endpoint["previous_model_revision_id"] if manageable else None,
            "owned": endpoint["owner_actor"] == actor.id,
            "manageable": manageable,
            "owner_actor": endpoint["owner_actor"] if manageable else None,
            "ready": ready,
            "runtime": {"reachable": applications is not None, "active": active,
                        "pending": application(endpoint["pending_model_revision_id"])
                        if manageable else None},
        }

    def single_view(endpoint: dict, actor: Actor, manageable: bool) -> dict:
        desired = desired_applications()
        applications, ready = runtime_snapshot([endpoint], desired)
        return endpoint_view(endpoint, actor, manageable, applications, desired,
                             ready.get(endpoint["id"], False))

    def visible_endpoint(endpoint_id: str, actor: Actor) -> tuple[dict, bool]:
        """소유자·관리자가 아니면 활성 판본이 지금 제공 중일 때만 보인다."""
        endpoint = store.get_serving_endpoint(endpoint_id)
        if endpoint is None:
            raise HTTPException(status_code=404, detail="Endpoint를 찾을 수 없습니다.")
        if actor.privileged or endpoint["owner_actor"] == actor.id:
            return endpoint, True
        active = endpoint["active_model_revision_id"]
        offering = store.get_model_offering(active) if active else None
        if endpoint["desired_state"] == "serving" and offering and offering["withdrawn_at"] is None:
            return endpoint, False
        access.check_ownership(actor, endpoint["owner_actor"], "serving_endpoint", endpoint_id)
        return endpoint, True

    def managed_endpoint(endpoint_id: str, actor: Actor) -> dict:
        """전환·중단·삭제 대상. 소유자 또는 관리자만 다룬다."""
        endpoint = store.get_serving_endpoint(endpoint_id)
        if endpoint is None:
            raise HTTPException(status_code=404, detail="Endpoint를 찾을 수 없습니다.")
        access.check_ownership(actor, endpoint["owner_actor"], "serving_endpoint", endpoint_id)
        return endpoint

    def change(action):
        try:
            return action()
        except ServingChangeRejected as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    @router.get(
        "/api/serving/endpoints",
        tags=["Serving"],
        summary="온라인 서빙 Endpoint 조회",
        description="소유자·관리자는 자신의(관리자는 전체) Endpoint를, 그 밖의 사용자는 지정한 모델을 "
        "지금 제공 중인 Endpoint만 봅니다. 실제 준비 상태는 서빙 Runtime에서 조회합니다.",
        response_model=list[ServingEndpointOut],
    )
    def list_endpoints(
        model_revision_id: str | None = Query(default=None, max_length=36),
        actor: Actor = READ_JOB,
    ):
        managed = store.list_serving_endpoints(
            owner_actor=None if actor.privileged else actor.id, model_revision_id=model_revision_id)
        shared = [] if actor.privileged or model_revision_id is None else [
            item for item in store.list_offered_serving_endpoints(model_revision_id)
            if item["owner_actor"] != actor.id]
        desired = desired_applications()
        applications, ready = runtime_snapshot(managed + shared, desired)
        return [endpoint_view(item, actor, manageable, applications, desired, ready.get(item["id"], False))
                for items, manageable in ((managed, True), (shared, False)) for item in items]

    @router.post(
        "/api/serving/endpoints",
        tags=["Serving"],
        summary="온라인 서빙 Endpoint 생성",
        description="소유한 활성 모델 판본으로 Endpoint를 만듭니다. 판본은 서빙 Runtime에서 준비가 "
        "확인된 뒤 활성 판본이 됩니다. 모델 제공과 별개입니다.",
        status_code=201,
        response_model=ServingEndpointOut,
    )
    def create_endpoint(body: ServingEndpointCreate, request: Request,
                        actor: Actor = MANAGE_MODEL):
        access.owned_model(body.model_revision_id, actor)
        endpoint = change(lambda: store.create_serving_endpoint(
            name=body.name, model_revision_id=body.model_revision_id, owner_actor=actor.id,
            owner_actor_type=actor.kind, privileged=actor.privileged, replica_capacity=capacity(),
            request_id=request.state.request_id))
        return single_view(endpoint, actor, True)

    @router.get(
        "/api/serving/endpoints/{endpoint_id}",
        tags=["Serving"],
        summary="온라인 서빙 Endpoint 상태 조회",
        response_model=ServingEndpointOut,
    )
    def get_endpoint(endpoint_id: str, actor: Actor = READ_JOB):
        endpoint, manageable = visible_endpoint(endpoint_id, actor)
        return single_view(endpoint, actor, manageable)

    @router.put(
        "/api/serving/endpoints/{endpoint_id}/revision",
        tags=["Serving"],
        summary="서빙 판본 전환 요청",
        description="새 판본을 준비하고, 서빙 Runtime이 실행 중으로 확인한 뒤 활성 판본을 바꿉니다. "
        "준비되기 전이나 실패해도 현재 판본이 계속 요청을 처리합니다.",
        response_model=ServingEndpointOut,
    )
    def request_revision(endpoint_id: str, body: ServingRevisionRequest, request: Request,
                         actor: Actor = MANAGE_MODEL):
        managed_endpoint(endpoint_id, actor)
        endpoint = change(lambda: store.request_serving_revision(
            endpoint_id, body.model_revision_id, actor_id=actor.id, actor_type=actor.kind,
            privileged=actor.privileged, replica_capacity=capacity(),
            request_id=request.state.request_id))
        return single_view(endpoint, actor, True)

    @router.post(
        "/api/serving/endpoints/{endpoint_id}/rollback",
        tags=["Serving"],
        summary="직전 판본으로 되돌리기",
        description="직전 판본을 다시 준비해 전환합니다. 준비 전까지 현재 판본이 계속 요청을 처리합니다.",
        response_model=ServingEndpointOut,
    )
    def rollback(endpoint_id: str, request: Request, actor: Actor = MANAGE_MODEL):
        managed_endpoint(endpoint_id, actor)
        endpoint = change(lambda: store.rollback_serving_endpoint(
            endpoint_id, actor_id=actor.id, actor_type=actor.kind, privileged=actor.privileged,
            replica_capacity=capacity(), request_id=request.state.request_id))
        return single_view(endpoint, actor, True)

    @router.delete(
        "/api/serving/endpoints/{endpoint_id}/revision-request",
        tags=["Serving"],
        summary="판본 전환 요청 취소",
        response_model=ServingEndpointOut,
    )
    def cancel_revision(endpoint_id: str, request: Request, actor: Actor = MANAGE_MODEL):
        managed_endpoint(endpoint_id, actor)
        endpoint = change(lambda: store.cancel_serving_revision(
            endpoint_id, actor_id=actor.id, actor_type=actor.kind,
            request_id=request.state.request_id))
        return single_view(endpoint, actor, True)

    @router.put(
        "/api/serving/endpoints/{endpoint_id}/state",
        tags=["Serving"],
        summary="서빙 중단·재개",
        description="중단하면 서빙 Runtime에서 내려가 새 요청을 받지 않습니다. 기록과 판본은 유지됩니다.",
        response_model=ServingEndpointOut,
    )
    def set_state(endpoint_id: str, body: ServingStateRequest, request: Request,
                  actor: Actor = MANAGE_MODEL):
        managed_endpoint(endpoint_id, actor)
        endpoint = change(lambda: store.set_serving_state(
            endpoint_id, body.desired_state, actor_id=actor.id, actor_type=actor.kind,
            replica_capacity=capacity() if body.desired_state == "serving" else None,
            request_id=request.state.request_id))
        return single_view(endpoint, actor, True)

    @router.delete(
        "/api/serving/endpoints/{endpoint_id}",
        tags=["Serving"],
        summary="중단된 Endpoint 삭제",
        status_code=204,
    )
    def delete_endpoint(endpoint_id: str, request: Request, actor: Actor = MANAGE_MODEL):
        managed_endpoint(endpoint_id, actor)
        change(lambda: store.delete_serving_endpoint(
            endpoint_id, actor_id=actor.id, actor_type=actor.kind,
            request_id=request.state.request_id))

    @router.post(
        "/api/serving/endpoints/{endpoint_id}/predict",
        tags=["Serving"],
        summary="온라인 추론",
        description="Endpoint의 활성 판본으로 관측값을 바로 계산합니다. 요청은 Job으로 남지 않습니다. "
        "다른 사용자의 Endpoint는 활성 판본이 제공 중일 때만 호출할 수 있습니다. 보관된 판본은 "
        "Playground·Scoring과 같이 새 계산에 쓰지 않습니다. "
        "실제로 계산한 복제본의 판본·설정 지문·출력 계약이 일치할 때만 결과를 전달합니다. "
        "배포 운영 상태를 조회하는 Dashboard는 추론 요청의 의존성이 아닙니다.",
        response_model=PredictionOut,
        response_model_exclude_none=True,
    )
    def predict(endpoint_id: str, body: PredictionRequest, actor: Actor = INFER):
        endpoint, _ = visible_endpoint(endpoint_id, actor)
        revision_id = endpoint["active_model_revision_id"]
        if (endpoint["desired_state"] != "serving" or not revision_id
                or (body.expected_model_revision_id is not None
                    and body.expected_model_revision_id != revision_id)):
            raise PlatformError("SOS-SERVING-NOT-READY")
        model = access.model_allowed(actor, access.model(revision_id), for_new_work=True)
        blocked = use_blocked(model)
        if blocked:
            raise PlatformError(blocked)
        rows = [_inference_row(model, values, f"{index}번째 관측값") for index, values in enumerate(body.inputs, start=1)]
        reference = (_inference_row(model, body.contribution_reference, "기여도의 기준 관측값")
                     if body.include_contributions and body.contribution_reference is not None else None)
        if client is None:
            raise PlatformError("SOS-SERVING-UNAVAILABLE")
        desired = application_config(endpoint_id, model)
        try:
            result = client.predict(endpoint_id, revision_id, rows, timeout, body.include_contributions, reference)
        except ServingRequestRejected as exc:
            # 404는 Ray가 재시작돼 애플리케이션이 아직 다시 준비되지 않은 상태다.
            raise PlatformError("SOS-SERVING-NOT-READY" if exc.status == 404
                                else "SOS-SERVING-UNAVAILABLE") from exc
        except ServingUnavailable as exc:
            raise PlatformError("SOS-SERVING-UNAVAILABLE") from exc
        # 복제본의 응답이 판본에 기록된 출력 계약(종류·방향·척도)과 결과 구조를 모두 따를 때만 전달한다.
        # Dashboard 관측 상태 대신 실제 계산한 복제본을 검증한다. 배포 설정 조정은 컨트롤러가 맡는다.
        expected = revision_output_contract(model)
        if not replica_matches(result, desired) or not response_matches(expected, result, len(rows)):
            raise PlatformError("SOS-SERVING-UNAVAILABLE")
        normalized = (
            {"normalized_inputs": [dict(zip(model["features"], row, strict=True)) for row in rows]}
            if all(isinstance(value, str) for row in rows for value in row) else {}
        )
        contributions = [
            {**item, "features": dict(zip(model["features"], item["features"], strict=True))}
            if item and "features" in item else item for item in result["contributions"]
        ] if body.include_contributions and result.get("contributions") is not None else None
        return {"endpoint_id": endpoint_id, "model_revision_id": revision_id,
                **expected.record(), "outputs": result["outputs"], **normalized,
                **({"contributions": contributions} if contributions is not None else {})}

    return router
