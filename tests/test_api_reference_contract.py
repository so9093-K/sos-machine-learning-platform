"""문서에 공개한 API 상태·인증 계약이 실제 HTTP 동작과 일치하는지 확인한다."""

import hashlib
from types import SimpleNamespace

from fastapi.testclient import TestClient

from sos_platform import api_control
from sos_platform.api import create_app
from sos_platform.errors import PlatformError
from sos_platform.ml_outputs import ISOLATION_FOREST_OUTPUT
from sos_platform.security import Actor, IdentitySettings
from sos_platform.store import Store


def test_openapi_health_ready_and_bearer_contract(tmp_path):
    app = create_app(tmp_path, identity=IdentitySettings("development", {}))
    schema = app.openapi()
    paths = schema["paths"]
    health = paths["/api/health"]["get"]
    ready = paths["/api/ready"]["get"]

    assert health["responses"]["200"]["content"]["application/json"]["schema"] == {
        "$ref": "#/components/schemas/HealthOut"
    }
    assert ready["responses"]["200"]["content"]["application/json"]["schema"] == {
        "$ref": "#/components/schemas/ReadyOut"
    }
    assert ready["responses"]["503"]["content"]["application/json"]["schema"] == {
        "$ref": "#/components/schemas/ReadyOut"
    }
    assert "security" not in health
    assert "security" not in ready
    assert schema["components"]["securitySchemes"]["HTTPBearer"]["scheme"] == "bearer"
    assert paths["/api/v2/auth/me"]["get"]["security"] == [{"HTTPBearer": []}]
    assert paths["/api/ml/train/jobs"]["post"]["security"] == [{"HTTPBearer": []}]


def test_status_responses_and_token_permissions(tmp_path, monkeypatch):
    app = create_app(tmp_path / "development", identity=IdentitySettings("development", {}))
    client = TestClient(app)
    assert client.get("/api/health").json() == {"status": "ok"}

    # 외부 저장소·Worker를 호출하지 않고 Ready의 두 가지 HTTP 계약만 확인한다.
    monkeypatch.setattr(Store, "initialize", lambda self: None)
    monkeypatch.setattr(Store, "worker_ready", lambda self: False)
    monkeypatch.setattr(
        api_control,
        "ObjectStore",
        lambda: SimpleNamespace(ready=lambda: None),
    )
    # Worker 장애는 API 전체 장애가 아니라 Job 실행 기능의 장애다.
    degraded = client.get("/api/ready")
    assert degraded.status_code == 200
    assert degraded.json() == {
        "status": "degraded",
        "services": {"database": "ready", "storage": "ready"},
        "features": {"job_execution": "unavailable", "online_serving": "not_configured"},
    }
    monkeypatch.setattr(Store, "worker_ready", lambda self: True)
    ready = client.get("/api/ready")
    assert ready.status_code == 200
    assert ready.json() == {
        "status": "ready",
        "services": {"database": "ready", "storage": "ready"},
        "features": {"job_execution": "ready", "online_serving": "not_configured"},
    }
    monkeypatch.setattr(api_control, "ObjectStore", lambda: SimpleNamespace(ready=lambda: 1 / 0))
    unavailable = client.get("/api/ready")
    assert unavailable.status_code == 503
    assert unavailable.json()["status"] == "unavailable"

    token = "valid-test-token-with-enough-entropy-value"
    fingerprint = hashlib.sha256(token.encode()).hexdigest()
    identity = IdentitySettings(
        "token", {fingerprint: Actor("viewer-a", "human", frozenset({"viewer"}))}
    )
    token_client = TestClient(create_app(tmp_path / "token", identity=identity))
    assert token_client.get("/api/v2/auth/me").status_code == 401
    authorized = {"Authorization": f"Bearer {token}"}
    assert token_client.get("/api/v2/auth/me", headers=authorized).status_code == 200
    assert token_client.get("/api/storage/policy", headers=authorized).status_code == 403


def test_public_branding_and_admin_edit_contract(tmp_path, monkeypatch):
    """인증 전 브랜드 조회와 관리자 설정 변경의 경계를 확인한다."""
    brand = {"name": "SOS"}

    monkeypatch.setattr(Store, "brand_name", lambda self: brand["name"])

    def update_brand(self, value, *, actor_id, actor_type, request_id):
        assert actor_id == "admin-a"
        assert actor_type == "human"
        brand["name"] = value

    monkeypatch.setattr(Store, "set_brand_name", update_brand)
    viewer_token = "valid-viewer-token-with-enough-entropy"
    admin_token = "valid-admin-token-with-enough-entropy"
    subjects = {
        hashlib.sha256(viewer_token.encode()).hexdigest():
            Actor("viewer-a", "human", frozenset({"viewer"})),
        hashlib.sha256(admin_token.encode()).hexdigest():
            Actor("admin-a", "human", frozenset({"administrator"})),
    }
    client = TestClient(create_app(tmp_path, identity=IdentitySettings("token", subjects)))
    initial = client.get("/api/branding")
    assert initial.json() == {"brand_name": "SOS"}
    assert initial.headers["cache-control"] == "no-store"
    payload = {"brand_name": "연구 플랫폼"}
    assert client.put("/api/branding", json=payload).status_code == 401
    viewer = {"Authorization": f"Bearer {viewer_token}"}
    assert client.put("/api/branding", json=payload, headers=viewer).status_code == 403
    admin = {"Authorization": f"Bearer {admin_token}"}
    changed = client.put("/api/branding", json=payload, headers=admin)
    assert changed.status_code == 200
    assert changed.json() == payload
    assert client.get("/api/branding").json() == payload
    for invalid in ("   ", "A\u007fB", "A\nB", "x" * 49):
        assert client.put("/api/branding", json={"brand_name": invalid}, headers=admin).status_code == 422
    assert client.get("/api/branding").json() == payload
    assert client.get("/api/instance").status_code == 401


def test_model_authoring_is_separate_from_general_execution(tmp_path, monkeypatch):
    """일반 실행 토큰이 직접 API로 학습·정의 변경을 우회하지 못한다."""
    actors = {
        "analysis-token-with-enough-entropy": Actor("owner", "human", frozenset({"researcher"})),
        "automation-token-with-enough-entropy": Actor("owner", "service", frozenset({"automation"})),
    }
    identity = IdentitySettings("token", {
        hashlib.sha256(token.encode()).hexdigest(): actor for token, actor in actors.items()
    })
    source = {"id": "source", "version": "v1", "kind": "file", "name": "input",
              "location": "s3://test/source.parquet", "owner_actor": "owner"}
    submitted = []
    monkeypatch.setattr(Store, "get_dataset", lambda self, identifier: source if identifier == "source" else None)
    monkeypatch.setattr(Store, "get_job", lambda self, identifier: None)
    monkeypatch.setattr(Store, "get_model_revision", lambda self, identifier: None)

    def create_job(self, **values):
        submitted.append(values)
        return {**values, "id": "job-1", "status": "Queued", "result": None,
                "error": None, "error_code": None, "cancel_requested": False,
                "created_at": "2026-10-29T00:00:00Z", "updated_at": "2026-10-29T00:00:00Z",
                "attempts": []}

    monkeypatch.setattr(Store, "create_job", create_job)
    client = TestClient(create_app(tmp_path, identity=identity))
    analyst, automation = [{"Authorization": "Bearer " + token, "Idempotency-Key": "authoring-test-01"}
                        for token in actors]
    train = {"dataset_id": "source", "features": ["f1"]}
    definition = {"feature_dataset_id": "source", "entity_column": "host",
                  "timestamp_column": "event_time", "features": ["f1"]}
    for path, body in [
        ("/api/ml/train/jobs", train),
        ("/api/ml/train/jobs/missing/fork", {}),
        ("/api/ml/models/imports", {"mlflow_model": "producer-model", "mlflow_version": "1"}),
        ("/api/features/services/jobs", definition),
        ("/api/features/services/missing/retirement/jobs", {}),
        ("/api/ml/model-groups", {"registry_key": "test", "title": "test"}),
    ]:
        assert client.post(path, json=body, headers=analyst).status_code == 403, path
    assert submitted == []
    # 일반 실행·기록 조회는 제작 권한 변경의 영향을 받지 않는다.
    assert client.get("/api/jobs/missing", headers=analyst).status_code == 404
    assert client.post("/api/ml/scoring/jobs", json={
        "dataset_id": "source", "model_revision_id": "missing",
    }, headers=analyst).status_code == 404
    assert client.post("/api/ml/train/jobs", json=train, headers=automation).status_code == 202
    assert submitted[-1]["kind"] == "ml_train"
    assert "topic_id" not in submitted[-1]["spec"]
    assert client.post("/api/ml/train/jobs", json={**train, "topic_id": "network_flow_anomaly"},
                       headers=automation).status_code == 202
    assert submitted[-1]["spec"]["topic_id"] == "network_flow_anomaly"
    assert submitted[-1]["spec"]["features"] == ["f1"]
    assert client.post("/api/ml/train/jobs", json={**train, "topic_id": "unknown"},
                       headers=automation).status_code == 422
    assert client.post("/api/ml/models/imports", json={
        "mlflow_model": "producer-model", "mlflow_version": "1", "topic_id": "activity_anomaly",
    }, headers=automation).status_code == 202
    assert submitted[-1]["spec"]["topic_id"] == "activity_anomaly"
    assert client.post("/api/features/services/jobs", json=definition, headers=automation).status_code == 202
    assert submitted[-1]["kind"] == "feature_register"
    capabilities = client.get("/api/v2/auth/me", headers=analyst).json()["capabilities"]
    assert "job.create" in capabilities
    assert not {"model.train", "feature.manage", "model.manage"}.intersection(capabilities)


def test_offered_model_cross_actor_use_withdrawal_and_result_ownership(tmp_path, monkeypatch):
    """제공은 모델 사용만 허용하며 중단 후 신규 실행과 과거 결과를 구별한다."""
    from sos_platform import api_ml_models, api_ml_results

    actors = {
        "supplier-token-with-enough-entropy": Actor("supplier", "service", frozenset({"automation"})),
        "consumer-token-with-enough-entropy": Actor("consumer", "human", frozenset({"researcher"})),
        "other-supplier-with-enough-entropy": Actor("other", "service", frozenset({"automation"})),
    }
    identity = IdentitySettings("token", {
        hashlib.sha256(token.encode()).hexdigest(): actor for token, actor in actors.items()
    })
    supplier, consumer, other = [{"Authorization": f"Bearer {token}",
                                "Idempotency-Key": "offering-contract-01"} for token in actors]
    model = {"id": "model", "owner_actor": "supplier", "job_id": "training",
        "attempt_id": "attempt", "dataset_id": "training-data", "dataset_version": "v1",
        "source_kind": "sos_training", "source": None,
        "algorithm": "isolation_forest", "location": "s3://test/model", "sha256": "abc",
        "features": ["a"], "params": {}, "training_score_summary": {},
        "runtime": {"feature_dtypes": ["Float64"], "output": ISOLATION_FOREST_OUTPUT.record()},
        "created_at": "2026-10-29T00:00:00Z", "lifecycle_state": "Active", "registry_version": "1"}
    offering = {}
    submitted = []
    monkeypatch.setattr(Store, "record_audit", lambda *args, **kwargs: None)
    monkeypatch.setattr(Store, "get_model_revision", lambda self, mid: model if mid == "model" else None)
    monkeypatch.setattr(Store, "get_model_offering", lambda self, mid: dict(offering) or None)
    # 공개 평가 근거는 별도 계약(test_published_evaluations)에서 확인한다.
    monkeypatch.setattr(Store, "list_offering_evaluations", lambda self, mid: [])
    monkeypatch.setattr(Store, "get_dataset", lambda self, did: {
        "id": did, "owner_actor": "consumer" if did == "user-data" else "supplier", "version": "v1"})
    monkeypatch.setattr(Store, "get_job", lambda self, jid: {
        "id": jid, "kind": "ml_train", "owner_actor": "supplier"})
    monkeypatch.setattr(api_ml_models.MLflowSettings, "from_env", lambda: object())
    monkeypatch.setattr(api_ml_models, "MLflowClient", lambda settings: object())
    monkeypatch.setattr(api_ml_results, "discovery_columns", lambda store, dataset: {
        "columns": [{"name": "a", "dtype": "Float64"}]})

    def offer(self, mid, **values):
        offering.update(description=values["description"], offered_by=values["actor_id"],
                        offered_at="2026-10-29T00:00:00Z", withdrawn_at=None)
        return dict(offering)

    def withdraw(self, mid, **values):
        offering["withdrawn_at"] = "2026-10-29T01:00:00Z"
        return dict(offering)

    def listing(self, **kwargs):
        return [{"id": "model", "created_at": offering["offered_at"], "model": model,
                 "description": offering["description"], "offered_by": "supplier",
                 "offered_at": offering["offered_at"]}] if offering and not offering["withdrawn_at"] else []

    def create(self, **values):
        # Store 계약: 같은 키는 원래 Job을 돌려주고, 새 Job은 접수 시점의 제공 여부로 판정한다.
        assert values["require_model_offering"] is True
        assert values["spec"]["model_owner_actor"] == "supplier"
        previous = next((job for job in submitted
                         if job["idempotency_key"] == values["idempotency_key"]), None)
        if previous is None:
            if offering.get("withdrawn_at"):
                raise PlatformError("SOS-ML-MODEL-NOT-OFFERED")
            submitted.append(values)
            previous = values
        return {**previous, "id": "score-job", "status": "Queued", "result": None,
            "cancel_requested": False, "error": None, "attempts": [],
            "created_at": model["created_at"], "updated_at": model["created_at"]}

    def update_topic(self, mid, **values):
        assert values["owner_actor"] == "supplier"
        model["topic_id"] = values["topic_id"]

    monkeypatch.setattr(Store, "update_model_topic", update_topic)
    monkeypatch.setattr(Store, "offer_model", offer)
    monkeypatch.setattr(Store, "withdraw_model_offering", withdraw)
    monkeypatch.setattr(Store, "list_model_offerings", listing)
    monkeypatch.setattr(Store, "create_job", create)
    scoring = {"id": "scored", "owner_actor": "consumer", "job_id": "score-job",
        "attempt_id": "score-attempt", "model_revision_id": "model", "dataset_id": "user-data",
        "dataset_version": "v1", "location": "s3://test/scores", "sha256": "abc", "row_count": 2,
        "score_direction": "higher_is_more_anomalous", "feature_names": ["a"],
        "score_summary": {}, "ranking_metrics": None, "label_column": None,
        "created_at": model["created_at"]}
    monkeypatch.setattr(Store, "get_scoring_result", lambda self, sid: scoring)
    client = TestClient(create_app(tmp_path, identity=identity))
    path = "/api/ml/models/model/offering"
    body = {"dataset_id": "user-data", "model_revision_id": "model"}
    assert client.get("/api/ml/models/model", headers=consumer).status_code == 404
    assert client.put(path, json={"description": "설명"}, headers=consumer).status_code == 403
    assert client.put(path, json={"description": "설명"}, headers=other).status_code == 404
    assert client.put(path, json={"description": "목적·입력·한계"}, headers=supplier).json()["offered"] is True
    assert client.get("/api/ml/offered-models", headers=consumer).json()["items"][0]["model"]["id"] == "model"
    assert client.get("/api/ml/models/model", headers=consumer).status_code == 200
    topic_path = "/api/ml/models/model/topic"
    topic_body = {"topic_id": "network_flow_anomaly"}
    assert client.put(topic_path, json=topic_body, headers=consumer).status_code == 403
    assert client.put(topic_path, json=topic_body, headers=other).status_code == 404
    assert client.put(topic_path, json={"topic_id": "unknown"}, headers=supplier).status_code == 422
    updated = client.put(topic_path, json=topic_body, headers=supplier).json()
    assert updated["topic_id"] == "network_flow_anomaly" and updated["features"] == ["a"]
    assert client.get("/api/ml/models/model", headers=consumer).json()["topic_id"] == "network_flow_anomaly"
    assert client.get("/api/ml/offered-models", headers=consumer).json()["items"][0]["model"]["topic_id"] == "network_flow_anomaly"
    assert client.put(topic_path, json={"topic_id": None}, headers=supplier).json()["topic_id"] is None
    assert client.get("/api/datasets/training-data", headers=consumer).status_code == 404
    assert client.get("/api/jobs/training", headers=consumer).status_code == 404
    assert client.post("/api/ml/scoring/jobs", json=body, headers=consumer).status_code == 202
    assert client.delete(path, headers=consumer).status_code == 403
    assert client.delete(path, headers=supplier).json()["offered"] is False
    assert client.get("/api/ml/offered-models", headers=consumer).json()["items"] == []
    # 제공 중단 뒤에도 같은 키 재전송은 원래 Job을 받고, 새 키의 새 계산은 거부된다.
    assert client.post("/api/ml/scoring/jobs", json=body, headers=consumer).json()["id"] == "score-job"
    renewed = client.post("/api/ml/scoring/jobs", json=body,
                          headers={**consumer, "Idempotency-Key": "offering-contract-02"})
    assert renewed.status_code == 409 and renewed.json()["code"] == "SOS-ML-MODEL-NOT-OFFERED"
    assert len(submitted) == 1
    assert client.get("/api/ml/scoring/results/scored", headers=consumer).status_code == 200
    assert client.get("/api/ml/scoring/results/scored", headers=other).status_code == 404
    # 기존의 모순된 기록에서도 삭제 중인 모델을 제공 중으로 표시하지 않는다.
    model["lifecycle_state"] = "Deleting"
    offering["withdrawn_at"] = None
    assert client.get(path, headers=supplier).json()["offered"] is False


def test_dataset_origin_job_reference_keeps_dataset_ownership(tmp_path, monkeypatch):
    """저장된 게시 Job만 반환하고 타 Actor의 Dataset 출처는 공개하지 않는다."""
    owner = Actor("owner", "human", frozenset({"researcher"}))
    other = Actor("other", "human", frozenset({"researcher"}))
    identity = IdentitySettings("token", {
        hashlib.sha256(b"owner-token-000000000000000000000000").hexdigest(): owner,
        hashlib.sha256(b"other-token-000000000000000000000000").hexdigest(): other,
    })
    dataset = {"id": "derived", "name": "prepared", "kind": "file", "location": "s3://data/prepared",
               "version": "v1", "created_at": "2026-10-31T00:00:00Z", "owner_actor": "owner",
               "source_job_id": "transform-job"}
    monkeypatch.setattr(Store, "get_dataset", lambda *_: dataset)
    monkeypatch.setattr(Store, "record_audit", lambda *args, **kwargs: None)
    client = TestClient(create_app(tmp_path, identity=identity))
    response = client.get("/api/datasets/derived", headers={"Authorization": "Bearer owner-token-000000000000000000000000"})
    assert response.status_code == 200
    assert response.json()["source_job_id"] == "transform-job"
    assert client.get("/api/datasets/derived", headers={"Authorization": "Bearer other-token-000000000000000000000000"}).status_code == 404
    dataset["source_job_id"] = None
    assert client.get("/api/datasets/derived", headers={"Authorization": "Bearer owner-token-000000000000000000000000"}).json()["source_job_id"] is None


def test_model_training_evidence_is_private_in_detail_and_offering_list(tmp_path, monkeypatch):
    """모델 소비자는 입력 계약·참고 분위만 받고, 학습 규모를 우회 조회할 수 없다."""
    from copy import deepcopy

    actors = {
        "owner-token-with-at-least-32-characters": Actor("supplier", "service", frozenset({"automation"})),
        "admin-token-with-at-least-32-characters": Actor("admin", "human", frozenset({"administrator"})),
        "consumer-token-with-at-least-32-chars": Actor("consumer", "human", frozenset({"researcher"})),
        "other-supplier-token-at-least-32-chars": Actor("other", "service", frozenset({"automation"})),
    }
    identity = IdentitySettings("token", {hashlib.sha256(key.encode()).hexdigest(): actor for key, actor in actors.items()})
    model = {"id": "model", "owner_actor": "supplier", "job_id": "training", "attempt_id": "attempt",
             "dataset_id": "private-data", "dataset_version": "v1", "algorithm": "isolation_forest",
             "source_kind": "sos_training", "source": None,
             "location": "s3://models/artifact", "sha256": "abc", "features": ["a"], "params": {},
             "training_score_summary": {"score_count": 10000, "histogram": {"bin_counts": [6000, 4000]}},
             "runtime": {"feature_dtypes": ["Float64"], "feature_reference_medians": [5.0], "output": ISOLATION_FOREST_OUTPUT.record(),
                         "feature_metadata": {"a": {"unit": "ms", "label": "지속 시간"}},
                         "training_selection": {"source_rows": 20000, "selected_rows": 10000},
                         "training_missing_policy": "train_median", "preprocessing_mode": "train_median_v1",
                         "feature_retrieval": {"retrieval_job_id": "private-job"},
                         "feature_training_profile": {"method": "sampled_linear_quantiles_v1",
                             "input_space": "model_input_after_preprocessing", "row_count": 10000,
                             "sample_rows": 4096, "sampling_seed": 42,
                             "features": {"a": {"min": 0, "p10": 1, "p50": 5, "p90": 9, "max": 10, "count": 10000}}}},
             "created_at": "2026-10-31T00:00:00Z", "lifecycle_state": "Active", "registry_version": "1"}
    model.update(group_title="비공개 그룹", group_description="비공개 설명",
                 offering_title=None, offering_description="사용 목적")
    original = deepcopy(model)
    offering = {"withdrawn_at": None}
    monkeypatch.setattr(Store, "get_model_revision", lambda *_: model)
    monkeypatch.setattr(Store, "get_model_offering", lambda *_: offering)
    monkeypatch.setattr(Store, "list_model_offerings", lambda *args, **kwargs: [
        {"id": "model", "created_at": model["created_at"], "model": model, "description": "사용 목적",
         "offered_by": "supplier", "offered_at": model["created_at"]}])
    client = TestClient(create_app(tmp_path, identity=identity))
    for token, actor in actors.items():
        headers = {"Authorization": f"Bearer {token}"}
        detail = client.get("/api/ml/models/model", headers=headers)
        page = client.get("/api/ml/offered-models", headers=headers)
        assert detail.status_code == page.status_code == 200
        for result in (detail.json(), page.json()["items"][0]["model"]):
            full = actor.privileged or actor.id == "supplier"
            assert result["creation_evidence_visible"] is full
            assert result["display_name"] == ("비공개 그룹" if full else None)
            assert result["usage_description"] == "사용 목적"
            assert result["features"] == ["a"]
            assert result["runtime"]["feature_dtypes"] == ["Float64"]
            assert result["runtime"]["feature_reference_medians"] == [5.0]
            assert result["feature_metadata"]["a"]["unit"] == "ms"
            assert result["feature_metadata"]["a"]["label"] == "지속 시간"
            assert result["playground_supported"] is True
            assert "permutation_shap_median_v1" in result["explanation_methods"]
            assert result["new_work_block_reason"] is None
            if full:
                for key in ("dataset_id", "dataset_version", "job_id", "attempt_id", "location", "sha256", "params"):
                    assert result[key] == original[key]
                assert result["runtime"] == original["runtime"]
                assert result["training_score_summary"] == original["training_score_summary"]
            else:
                assert set(result) == {"id", "algorithm", "source_kind", "features", "created_at", "registry_version",
                                       "lifecycle_state", "archived_at", "group_archived_at",
                                       "creation_evidence_visible", "output_type", "feature_metadata",
                                       "playground_supported", "explanation_methods", "new_work_block_reason",
                                       "training_score_summary", "runtime", "display_name", "usage_description", "topic_id"}
                assert not {"dataset_id", "dataset_version", "job_id", "attempt_id", "location", "sha256", "params",
                            "source"}.intersection(result)
                assert result["training_score_summary"] == {}
                assert set(result["runtime"]) == {"feature_dtypes", "feature_reference_medians",
                                                  "feature_training_profile", "output", "feature_metadata"}
                assert set(result["runtime"]["feature_training_profile"]) == {"method", "input_space", "features"}
                assert set(result["runtime"]["feature_training_profile"]["features"]["a"]) == {"min", "p10", "p50", "p90", "max"}
    assert model == original  # 응답 투영이 Worker·추론에 전달할 원본을 바꾸지 않는다.
    model["offering_description"] = None
    model["offering_title"] = "제공 이름"
    consumer_token = next(token for token, actor in actors.items() if actor.id == "consumer")
    headers = {"Authorization": f"Bearer {consumer_token}"}
    detail = client.get("/api/ml/models/model", headers=headers).json()
    assert detail["display_name"] == "제공 이름"
    assert detail["usage_description"] is None  # 비공개 그룹 설명으로 대체하지 않는다.
    page = client.get("/api/ml/offered-models", headers=headers).json()
    assert page["items"][0]["model"]["display_name"] == "제공 이름"
    # 이전 기본 제목으로 저장된 기본 그룹도 소유자에게 모델 이름으로 표시하지 않는다.
    model.update(registry_key="default", group_title="기본 활동 이상 탐지")
    owner_headers = {"Authorization": "Bearer owner-token-with-at-least-32-characters"}
    assert client.get("/api/ml/models/model", headers=owner_headers).json()["display_name"] == "제공 이름"
    model["offering_title"] = None
    assert client.get("/api/ml/models/model", headers=owner_headers).json()["display_name"] is None
    offering["withdrawn_at"] = model["created_at"]
    token = next(token for token, actor in actors.items() if actor.id == "consumer")
    assert client.get("/api/ml/models/model", headers={"Authorization": f"Bearer {token}"}).json()["creation_evidence_visible"] is False


def test_result_scoped_job_list_keeps_owner_and_kind_filters(tmp_path, monkeypatch):
    """선택 결과의 작업만 조회하며 기존 계정·종류 필터도 유지한다."""
    token = "valid-test-token-for-scoped-job-history"
    actor = Actor("researcher-a", "human", frozenset({"researcher"}))
    identity = IdentitySettings("token", {hashlib.sha256(token.encode()).hexdigest(): actor})
    calls = []

    def jobs(self, **kwargs):
        calls.append(kwargs)
        return []

    monkeypatch.setattr(Store, "jobs", jobs)
    client = TestClient(create_app(tmp_path, identity=identity))
    scoring_id = "00000000-0000-4000-8000-000000000001"
    response = client.get(
        "/api/jobs",
        params={"kind": "ml_evaluate", "scoring_result_id": scoring_id, "limit": 10},
        headers={"Authorization": f"Bearer {token}"},
    )
    assert response.status_code == 200
    assert response.json()["items"] == []
    assert calls == [{
        "limit": 11,
        "before": None,
        "actor_id": actor.id,
        "kinds": ["ml_evaluate"],
        "model_revision_id": None,
        "scoring_result_id": scoring_id,
        "row_index": None,
        "playground_job_id": None,
        "explanation_method": None,
        "statuses": None,
    }]
    headers = {"Authorization": f"Bearer {token}"}
    method = "permutation_shap_median_v1"
    response = client.get("/api/jobs", params={
        "kind": "ml_explain", "scoring_result_id": scoring_id, "row_index": 0,
        "explanation_method": method, "status": ["Running", "Succeeded"], "limit": 1,
    }, headers=headers)
    assert response.status_code == 200
    assert calls[-1]["actor_id"] == actor.id
    assert calls[-1]["row_index"] == 0
    assert calls[-1]["explanation_method"] == method
    assert calls[-1]["statuses"] == ["Running", "Succeeded"]
    assert calls[-1]["limit"] == 2
    response = client.get("/api/jobs", params={
        "kind": "ml_explain", "playground_job_id": scoring_id, "explanation_method": method,
    }, headers=headers)
    assert response.status_code == 200
    assert calls[-1]["playground_job_id"] == scoring_id
    assert calls[-1]["scoring_result_id"] is None
    assert client.get("/api/jobs", params={"row_index": 0}, headers=headers).status_code == 422
    assert client.get("/api/jobs", params={
        "scoring_result_id": scoring_id, "playground_job_id": scoring_id,
    }, headers=headers).status_code == 422


def test_selected_input_reports_known_unit_mismatch_before_scoring(tmp_path, monkeypatch):
    """같은 이름·자료형이어도 양쪽에 기록된 단위가 다르면 선택과 실행에서 같은 차이를 반환한다."""
    from sos_platform import api_datasets, api_ml_results

    dataset = {"id": "data", "version": "v1", "kind": "file", "name": "flows",
               "owner_actor": "owner", "source_job_id": "import",
               "column_metadata": {"Flow Duration": {"unit": "µs"}}}
    model = {"id": "model", "owner_actor": "owner", "features": ["Flow Duration"],
             "runtime": {"feature_dtypes": ["Float64"], "feature_metadata": {"Flow Duration": {"unit": "ms"}}}}
    columns = {"dataset_id": "data", "version": "v1", "total": 1,
               "columns": [{"name": "Flow Duration", "dtype": "Float64"}]}
    monkeypatch.setattr(Store, "get_dataset", lambda *_: dataset)
    monkeypatch.setattr(Store, "get_model_revision", lambda *_: model)
    monkeypatch.setattr(Store, "create_job", lambda *_, **__: (_ for _ in ()).throw(AssertionError("unexpected Job")))
    monkeypatch.setattr(api_datasets, "discovery_columns", lambda *_, **__: dict(columns))
    monkeypatch.setattr(api_ml_results, "discovery_columns", lambda *_, **__: dict(columns))
    monkeypatch.setattr(api_datasets, "discovery_preview", lambda *_, **__: {
        "schema": {"Flow Duration": "Float64"}, "rows": [{"Flow Duration": 1000}], "returned_rows": 1,
    })
    client = TestClient(create_app(tmp_path, identity=IdentitySettings("development", {})))
    report = client.get("/api/datasets/data/columns?model_revision_id=model").json()["model_input"]
    assert report["unit_mismatches"] == [{"name": "Flow Duration", "actual": "µs", "expected": "ms"}]
    assert not report["ready"]
    from contextlib import nullcontext
    import polars as pl
    monkeypatch.setattr(api_datasets, "reserve_execution_memory", lambda *_, **__: nullcontext())
    monkeypatch.setattr(api_datasets, "pinned_scan_dataset", lambda *_, **__: nullcontext(
        pl.DataFrame({"Flow Duration": [1000.0]}).lazy()))
    prepared = client.post("/api/features/preview", json={"dataset_id": "data", "model_revision_id": "model",
        "transform": {"steps": [{"op": "cast", "column": "Flow Duration", "dtype": "Float64"}]}})
    assert prepared.status_code == 200
    assert prepared.json()["model_input"] == report
    assert client.get("/api/datasets/data/preview?model_revision_id=model").json()["model_input"] == report
    assert client.post("/api/ml/scoring/jobs", json={"dataset_id": "data", "model_revision_id": "model"}).status_code == 422
    model["runtime"].pop("feature_metadata")
    assert client.get("/api/datasets/data/columns?model_revision_id=model").json()["model_input"]["ready"]
