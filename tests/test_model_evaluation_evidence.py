"""모델 평가 조회의 실제 참조·소유권·페이지 경계를 확인한다."""

import hashlib

from fastapi.testclient import TestClient

from sos_platform.api import create_app
from sos_platform.security import Actor, IdentitySettings
from sos_platform.store import Store


def _evaluation(identifier, *, owner="supplier", scoring="score-a", policy=None):
    return {
        "id": identifier, "job_id": identifier, "attempt_id": identifier,
        "scoring_result_id": scoring, "policy_revision_id": policy,
        "label_coverage": "none", "decision_metrics": {"score_count": 48},
        "ranking_metrics": None, "owner_actor": owner, "created_at": "2026-10-29T00:00:00Z",
    }


def test_model_evidence_api_preserves_private_evaluation_access(tmp_path, monkeypatch):
    """제공받은 모델의 본인 평가만 조회하고 공급자·다른 모델의 근거는 노출하지 않는다."""
    subjects = {
        "supplier-token-with-enough-entropy": Actor("supplier", "service", frozenset({"automation"})),
        "consumer-token-with-enough-entropy": Actor("consumer", "human", frozenset({"researcher"})),
        "administrator-token-with-enough-entropy": Actor("admin", "human", frozenset({"administrator"})),
    }
    identity = IdentitySettings("token", {
        hashlib.sha256(token.encode()).hexdigest(): actor for token, actor in subjects.items()
    })
    monkeypatch.setattr(Store, "record_audit", lambda *args, **kwargs: None)
    monkeypatch.setattr(Store, "get_model_revision", lambda self, mid: {
        "id": mid, "owner_actor": "supplier",
    } if mid == "model-a" else None)
    monkeypatch.setattr(Store, "get_model_offering", lambda *args: {"withdrawn_at": None})
    queries = []
    subject = {"dataset_name": "tuesday.parquet", "policy": None}
    rows = [{**_evaluation(f"00000000-0000-4000-8000-{i:012d}"), **subject} for i in (3, 2, 1)]
    consumer_evaluation = {**_evaluation("00000000-0000-4000-8000-000000000004", owner="consumer"), **subject}

    def listed(self, mid, **kwargs):
        queries.append((mid, kwargs))
        if kwargs["owner_actor"] == "consumer":
            return [consumer_evaluation]
        return rows if kwargs["before"] is None else rows[2:]

    monkeypatch.setattr(Store, "list_model_evaluations", listed)
    client = TestClient(create_app(tmp_path, identity=identity))
    supplier, consumer, admin = [{"Authorization": f"Bearer {token}"} for token in subjects]
    path = "/api/ml/models/model-a/evaluations"
    assert client.get(path).status_code == 401
    assert queries == []
    own_result = client.get(path, headers=consumer)
    assert own_result.status_code == 200
    assert [row["id"] for row in own_result.json()["items"]] == [consumer_evaluation["id"]]
    assert queries[-1][1]["owner_actor"] == "consumer"
    monkeypatch.setattr(Store, "get_model_offering", lambda *args: None)
    count = len(queries)
    assert client.get(path, headers=consumer).status_code == 404
    assert len(queries) == count
    first = client.get(path, params={"limit": 2}, headers=supplier)
    assert first.status_code == 200
    assert len(first.json()["items"]) == 2
    assert queries[-1] == ("model-a", {"owner_actor": "supplier", "limit": 3, "before": None})
    second = client.get(path, params={"limit": 2, "cursor": first.json()["next_cursor"]}, headers=supplier)
    assert second.status_code == 200
    assert second.json()["next_cursor"] is None
    assert queries[-1][1]["before"]["id"] == rows[1]["id"]
    assert client.get(path, headers=admin).status_code == 200
    assert queries[-1][1]["owner_actor"] is None
    rows.clear()
    assert client.get(path, headers=supplier).json() == {"items": [], "next_cursor": None}
    assert client.get("/api/ml/models/missing/evaluations", headers=supplier).status_code == 404
    assert client.get(path, params={"limit": 51}, headers=supplier).status_code == 422
