"""Dashboard 가용성과 실제 추론을 분리하면서 다른 판본·시작 지문은 거부한다."""

from copy import deepcopy
from types import SimpleNamespace

from fastapi.testclient import TestClient

from sos_platform.api import create_app
from sos_platform.ml_outputs import BINARY_CLASSIFICATION_OUTPUT, ISOLATION_FOREST_OUTPUT
from sos_platform.security import IdentitySettings
from sos_platform.serving_client import ServingClient, ServingUnavailable, application_config
from sos_platform.store import Store


def revision_row() -> dict:
    """컨트롤러가 읽는 판본 행. 게시 뒤 바뀌는 보관·Registry 상태도 함께 읽힌다."""
    return {"id": "model-a", "algorithm": "isolation_forest", "features": ["x"], "params": {},
            "job_id": "job-a", "attempt_id": "attempt-a", "location": "s3://bucket/model",
            "sha256": "a" * 64, "lifecycle_state": "Active", "archived_at": None,
            "registry_model": None, "registry_version": None,
            "runtime": {"feature_dtypes": ["Float64"], "output": ISOLATION_FOREST_OUTPUT.record()}}


def test_digest_follows_model_not_operational_state():
    """보관·Registry 등록·조회 경로 차이는 복제본을 바꾸지 않고, 모델이 바뀌면 지문도 바뀐다."""
    def digest(**changes) -> str:
        return application_config("endpoint-a", {**revision_row(), **changes})["args"]["digest"]

    assert digest(group_archived_at=None) == digest()
    assert digest(registry_model="sos-if-a", registry_version="1") == digest()
    assert digest(archived_at="2026-11-01T00:00:00Z") == digest()
    assert digest(sha256="b" * 64) != digest()
    assert digest(runtime={"feature_dtypes": ["Float32"]}) != digest()


def test_predict_obeys_runtime_readiness_and_replica_digest(tmp_path, monkeypatch):
    model = revision_row()
    endpoint = {"id": "endpoint-a", "name": "activity", "desired_state": "serving",
                "active_model_revision_id": model["id"], "pending_model_revision_id": "model-b",
                "previous_model_revision_id": None, "owner_actor": "local-admin",
                "created_at": "2026-10-30T00:00:00Z", "updated_at": "2026-10-30T00:00:00Z"}
    desired = application_config(endpoint["id"], model)
    runtime = {desired["name"]: {"status": "RUNNING", "deployed_app_config": deepcopy(desired)}}
    answer = {"model_revision_id": model["id"], "digest": desired["args"]["digest"],
              **ISOLATION_FOREST_OUTPUT.record(), "outputs": [{"anomaly_score": .4}]}
    calls = []

    def predict(*args):
        calls.append(args)
        return answer

    dashboard_reads = []

    def applications():
        dashboard_reads.append(True)
        return runtime

    client = SimpleNamespace(applications=applications, predict=predict, probe=lambda *_: answer)
    client.is_ready = lambda *args: ServingClient.is_ready(client, *args)
    monkeypatch.setattr(ServingClient, "from_env", lambda: client)
    monkeypatch.setattr(Store, "get_serving_endpoint", lambda *_: endpoint)
    # 단건 조회는 사용 판정용 그룹 보관 상태를 함께 돌려준다. 컨트롤러의 조회에는 없다.
    monkeypatch.setattr(Store, "get_model_revision", lambda *_: {**model, "group_archived_at": None})
    monkeypatch.setattr(Store, "serving_applications", lambda *_: [
        {"endpoint_id": endpoint["id"], "revision": model}])
    api = TestClient(create_app(tmp_path, identity=IdentitySettings("development", {})))
    path = "/api/serving/endpoints/endpoint-a"
    body = {"inputs": [{"x": 2.5}]}
    assert api.get(path).json()["ready"] is True
    result = api.post(path + "/predict", json=body)
    assert result.status_code == 200
    assert "digest" not in result.json()  # 내부 복제본 검증 정보는 공개 추론 계약이 아니다.
    assert len(calls) == 1
    assert len(dashboard_reads) == 1
    # Playground가 선택한 판본과 다른 활성 판본은 실행하지 않는다.
    mismatched = api.post(path + "/predict", json={**body, "expected_model_revision_id": "model-b"})
    assert mismatched.status_code == 409
    assert len(calls) == 1

    runtime[desired["name"]]["deployed_app_config"]["args"]["digest"] = "external-change"
    answer["digest"] = "external-change"
    state = api.get(path).json()
    assert state["ready"] is False
    assert state["runtime"]["active"]["status"] == "OUT_OF_SYNC"
    assert api.post(path + "/predict", json=body).status_code == 503
    assert len(calls) == 2

    runtime[desired["name"]]["deployed_app_config"] = deepcopy(desired)
    runtime[desired["name"]]["status"] = "DEPLOYING"
    answer["digest"] = desired["args"]["digest"]
    assert api.get(path).json()["ready"] is True
    assert api.post(path + "/predict", json={**body, "expected_model_revision_id": model["id"]}).status_code == 200
    assert len(calls) == 3
    runtime[desired["name"]]["status"] = "RUNNING"
    # Dashboard가 일치해도 교체 중 남아 있는 이전 설정의 복제본 응답은 전달하지 않는다.
    answer["digest"] = "old-replica"
    assert api.post(path + "/predict", json=body).status_code == 503
    assert len(calls) == 4
    answer["digest"] = desired["args"]["digest"]
    assert api.post(path + "/predict", json=body).status_code == 200

    def unavailable(*_):
        raise ServingUnavailable("offline")

    client.applications = unavailable
    state = api.get(path).json()
    assert state["ready"] is True
    assert state["runtime"]["reachable"] is False
    assert api.post(path + "/predict", json=body).status_code == 200
    assert len(calls) == 6
    client.probe = unavailable
    client.predict = unavailable
    assert api.get(path).json()["ready"] is False
    assert api.post(path + "/predict", json=body).status_code == 503
    endpoint["desired_state"] = "stopped"
    assert api.post(path + "/predict", json=body).status_code == 409

def test_url_prediction_returns_actual_normalized_input(tmp_path, monkeypatch):
    """사용자 요청에서 제외한 URL 쿼리·fragment가 Serve 또는 재사용 입력으로 전달되지 않는다."""
    model = {**revision_row(), "algorithm": "logistic_regression", "features": ["url"],
             "runtime": {"feature_dtypes": ["String"], "preprocessing_mode": "url_text_v1",
                         "output": BINARY_CLASSIFICATION_OUTPUT.record()}}
    endpoint = {"id": "endpoint-a", "name": "url", "desired_state": "serving",
                "active_model_revision_id": model["id"], "pending_model_revision_id": None,
                "previous_model_revision_id": None, "owner_actor": "local-admin",
                "created_at": "2026-10-30T00:00:00Z", "updated_at": "2026-10-30T00:00:00Z"}
    desired = application_config(endpoint["id"], model)
    explained = {"scale": "log_odds", "baseline": -1.0, "positive_total": 3.0, "negative_total": -0.5,
                 "terms": [{"term": "pat", "contribution": 3.0}], "other_total": -0.5, "characters": [0.1, 0.2]}
    def predict(_endpoint, _version, rows, _timeout, contributions=False, reference=None):
        assert rows == [["https://example.org/path"]]
        return {"model_revision_id": model["id"], "digest": desired["args"]["digest"],
                **BINARY_CLASSIFICATION_OUTPUT.record(),
                "outputs": [{"positive_score": 0.9, "predicted_class": 1}],
                **({"contributions": [explained]} if contributions else {})}
    monkeypatch.setattr(ServingClient, "from_env", lambda: SimpleNamespace(predict=predict))
    monkeypatch.setattr(Store, "get_serving_endpoint", lambda *_: endpoint)
    monkeypatch.setattr(Store, "get_model_revision", lambda *_: {**model, "group_archived_at": None})
    api = TestClient(create_app(tmp_path, identity=IdentitySettings("development", {})))
    response = api.post("/api/serving/endpoints/endpoint-a/predict", json={
        "inputs": [{"url": "https://Example.ORG/path?private=ignored#fragment"}]})
    assert response.status_code == 200, response.text
    assert response.json()["normalized_inputs"] == [{"url": "https://example.org/path"}]
    assert response.json()["outputs"] == [{"positive_score": 0.9, "predicted_class": 1}]
    assert "contributions" not in response.json()
    # 글자별 영향은 요청한 경우에만 계산해 전달한다.
    response = api.post("/api/serving/endpoints/endpoint-a/predict", json={
        "inputs": [{"url": "https://example.org/path"}], "include_contributions": True})
    assert response.json()["contributions"] == [explained]


def test_numeric_prediction_returns_named_contributions_against_reference(tmp_path, monkeypatch):
    """기준 관측도 입력과 같은 서명으로 정렬·검증하고, 기여도는 특성 이름으로 돌려준다."""
    model = {**revision_row(), "features": ["x", "y"],
             "runtime": {"feature_dtypes": ["Float64", "Int64"], "output": ISOLATION_FOREST_OUTPUT.record()}}
    endpoint = {"id": "endpoint-a", "name": "numeric", "desired_state": "serving",
                "active_model_revision_id": model["id"], "pending_model_revision_id": None,
                "previous_model_revision_id": None, "owner_actor": "local-admin",
                "created_at": "2026-10-30T00:00:00Z", "updated_at": "2026-10-30T00:00:00Z"}
    desired = application_config(endpoint["id"], model)
    received = []
    def predict(_endpoint, _version, rows, _timeout, contributions=False, reference=None):
        received.append((rows, contributions, reference))
        explained = {"scale": "log2_score", "baseline": -1.0, "features": [0.25, 0.0]} if reference else None
        return {"model_revision_id": model["id"], "digest": desired["args"]["digest"],
                **ISOLATION_FOREST_OUTPUT.record(), "outputs": [{"anomaly_score": 0.6}],
                **({"contributions": [explained]} if contributions else {})}
    monkeypatch.setattr(ServingClient, "from_env", lambda: SimpleNamespace(predict=predict))
    monkeypatch.setattr(Store, "get_serving_endpoint", lambda *_: endpoint)
    monkeypatch.setattr(Store, "get_model_revision", lambda *_: {**model, "group_archived_at": None})
    api = TestClient(create_app(tmp_path, identity=IdentitySettings("development", {})))
    path, inputs = "/api/serving/endpoints/endpoint-a/predict", [{"y": 2, "x": 1.5}]
    response = api.post(path, json={"inputs": inputs, "include_contributions": True,
                                    "contribution_reference": {"y": 1, "x": None}})
    assert response.status_code == 200, response.text
    assert received[-1] == ([[1.5, 2.0]], True, [None, 1.0])
    assert response.json()["contributions"] == [{"scale": "log2_score", "baseline": -1.0, "features": {"x": 0.25, "y": 0.0}}]
    # 기준이 없으면 계산할 수 없으므로 null이고, 기여도를 요청하지 않으면 기준을 전달하지 않는다.
    assert api.post(path, json={"inputs": inputs, "include_contributions": True}).json()["contributions"] == [None]
    assert "contributions" not in api.post(path, json={"inputs": inputs, "contribution_reference": inputs[0]}).json()
    assert received[-1][2] is None
    calls = len(received)
    response = api.post(path, json={"inputs": inputs, "include_contributions": True, "contribution_reference": {"x": 1.0}})
    assert response.status_code == 422 and "기여도의 기준 관측값" in response.json()["detail"]
    assert len(received) == calls
