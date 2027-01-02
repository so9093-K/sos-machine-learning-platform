"""SHAP 기여도의 점수 출력 일치·재현성·이전 Explanation 호환성."""

import numpy as np
import pytest

from sos_platform.ml_explanation import _permutation_shap_result
from sos_platform.ml_outputs import ISOLATION_FOREST_OUTPUT


@pytest.mark.parametrize("feature_count", [44, 76])
def test_permutation_shap_reconstructs_real_isolation_forest_score(feature_count):
    """설명 모델이 선형 함수가 아니라 실제 SOS IF 점수인 경우도 검증한다."""
    from sos_platform.ml_if_config import IsolationForestConfig
    from sos_platform.ml_isolation_forest import train_isolation_forest

    rng = np.random.default_rng(24)
    training = rng.normal(size=(70, feature_count))
    model = train_isolation_forest(
        training, IsolationForestConfig(n_estimators=24, random_state=42)
    )
    values = training[54].copy()
    values[0] += 4.0
    reference = np.median(training, axis=0).tolist()
    score = model.score_anomalies(values.reshape(1, -1))[0]
    result = _permutation_shap_result(
        "scoring", {"id": "model", "algorithm": "isolation_forest", "features": [f"f{i}" for i in range(feature_count)],
         "runtime": {"output": ISOLATION_FOREST_OUTPUT.record()}},
        4, values, reference, score, model,
    )
    assert len(result["feature_contributions"]) == feature_count
    assert result["baseline_score"] == pytest.approx(
        model.score_anomalies(np.asarray(reference).reshape(1, feature_count))[0], abs=1e-7
    )
    assert (result["baseline_score"] + sum(v["shap_value"] for v in result["feature_contributions"])) == pytest.approx(score, abs=1e-7)


def test_playground_explanation_api_checks_source_authority_and_status(tmp_path, monkeypatch):
    """Playground 설명은 요청자가 접근 가능한 성공한 원본 Job만 받는다."""
    import hashlib

    from fastapi.testclient import TestClient

    from sos_platform.api import create_app
    from sos_platform.security import Actor, IdentitySettings
    from sos_platform.store import Store

    owner_token = "explanation-owner-credential-verified-2026"
    other_token = "explanation-other-credential-verified-2026"
    identity = IdentitySettings("token", {
        hashlib.sha256(token.encode()).hexdigest():
            Actor(actor, "human", frozenset({"researcher"}))
        for token, actor in ((owner_token, "owner"), (other_token, "other"))
    })
    source = {
        "id": "playground-success", "kind": "ml_playground", "status": "Succeeded",
        "owner_actor": "owner",
        "spec": {"model_revision_id": "model", "model_owner_actor": "owner",
                 "features": {"first": 2}},
        "result": {"anomaly_score": 0.5},
    }
    model = {"id": "model", "owner_actor": "owner", "lifecycle_state": "Active", "algorithm": "isolation_forest",
             "features": ["first"], "runtime": {"output": ISOLATION_FOREST_OUTPUT.record(),
             "feature_reference_medians": [0.0], "feature_dtypes": ["Float64"]}}
    calls = []
    monkeypatch.setattr(Store, "get_job", lambda self, _: source)
    monkeypatch.setattr(Store, "get_model_revision", lambda self, _: model)

    def create_job(self, **kwargs):
        # Store 계약: 판본 상태는 새 Job을 만들 때 Store가 판정한다.
        if model["lifecycle_state"] != "Active":
            from sos_platform.errors import PlatformError
            raise PlatformError("SOS-ML-MODEL-INVALID")
        calls.append(kwargs)
        return {
            "id": "explanation-job", "kind": kwargs["kind"],
            "dataset_id": kwargs["dataset_id"], "spec": kwargs["spec"],
            "status": "Queued", "cancel_requested": False,
            "result": None, "error": None,
            "request_id": kwargs.get("request_id"),
            "created_at": "2026-01-01T00:00:00Z",
            "updated_at": "2026-01-01T00:00:00Z", "attempts": [],
        }

    monkeypatch.setattr(Store, "create_job", create_job)
    client = TestClient(create_app(tmp_path, identity=identity))
    headers = {"Authorization": f"Bearer {owner_token}",
               "Idempotency-Key": "explain-test-id-1"}
    payload = {"playground_job_id": source["id"],
               "method": "permutation_shap_median_v1"}
    assert client.post("/api/ml/explanations/jobs", json={"playground_job_id": source["id"]},
                       headers=headers).status_code == 422
    assert not calls
    response = client.post("/api/ml/explanations/jobs", json=payload, headers=headers)
    assert response.status_code == 202, response.text
    assert calls[-1]["dataset_id"] is None
    assert calls[-1]["spec"] == {
        "playground_job_id": source["id"], "source_owner_actor": "owner",
        "method": "permutation_shap_median_v1",
    }
    assert client.post(
        "/api/ml/explanations/jobs", json=payload,
        headers={**headers, "Authorization": f"Bearer {other_token}"},
    ).status_code == 404
    for bad_status in ("Queued", "Running", "Failed", "Cancelled"):
        source["status"] = bad_status
        assert client.post(
            "/api/ml/explanations/jobs", json=payload, headers=headers
        ).status_code == 409
    source["status"] = "Succeeded"
    for bad_score in (float("nan"), float("inf"), True):
        source["result"] = {"anomaly_score": bad_score}
        assert client.post(
            "/api/ml/explanations/jobs", json=payload, headers=headers
        ).status_code == 409
    source["result"] = {"anomaly_score": 0.5}
    model["lifecycle_state"] = "Deleted"
    assert client.post(
        "/api/ml/explanations/jobs", json=payload, headers=headers
    ).status_code == 409
    model["lifecycle_state"] = "Active"
    assert client.post(
        "/api/ml/explanations/jobs",
        json={**payload, "scoring_result_id": "invalid", "row_index": 0},
        headers=headers,
    ).status_code == 422
