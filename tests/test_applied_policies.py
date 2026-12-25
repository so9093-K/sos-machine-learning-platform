"""한 점수 결과의 판정 기준 비교가 기준을 만든 점수와 평가한 점수를 섞지 않는지 확인한다."""

import hashlib
import json

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine

from sos_platform.api import create_app
from sos_platform.schema_db import decision_policy_revisions, evaluation_revisions
from sos_platform.security import Actor, IdentitySettings
from sos_platform.store import Store


def _id(number: int) -> str:
    return f"00000000-0000-4000-8000-{number:012d}"


def _summary(predicted: int, **metrics) -> str:
    return json.dumps({"score_count": 1000, "predicted_anomalies": predicted,
                       "alert_rate": predicted / 1000, **metrics})


@pytest.fixture
def store(tmp_path):
    """score-a에 기준 1~3을 만들고, score-b의 기준 4를 score-a 평가에 재사용한 상태."""
    store = object.__new__(Store)
    store.engine = create_engine(f"sqlite:///{tmp_path / 'store.db'}")
    decision_policy_revisions.create(store.engine)
    evaluation_revisions.create(store.engine)

    def policy(number, scoring, predicted, owner="researcher"):
        return {"id": _id(number), "job_id": _id(number), "attempt_id": _id(number),
                "scoring_result_id": scoring, "mode": "quantile", "threshold": 0.5, "alert_fraction": 0.05,
                "decision_summary": _summary(predicted), "owner_actor": owner,
                "created_at": f"2026-12-0{number}T00:00:00Z"}

    def evaluation(number, scoring, applied, predicted, owner="researcher", **metrics):
        return {"id": _id(number), "job_id": _id(number), "attempt_id": _id(number),
                "scoring_result_id": scoring, "policy_revision_id": applied and _id(applied),
                "label_coverage": "full", "decision_metrics": _summary(predicted, **metrics),
                "ranking_metrics": None, "owner_actor": owner, "created_at": f"2026-12-{number}T00:00:00Z"}

    with store.connection() as db:
        db.execute(decision_policy_revisions.insert(), [
            policy(1, "score-a", 50), policy(2, "score-a", 10), policy(3, "score-a", 30, owner="other"),
            policy(4, "score-b", 50), policy(5, "score-b", 70),
        ])
        db.execute(evaluation_revisions.insert(), [
            evaluation(11, "score-a", 1, 50, precision=0.1), evaluation(12, "score-a", 1, 50, precision=0.8),
            evaluation(13, "score-a", 4, 389, precision=0.07), evaluation(14, "score-b", 2, 999),
            evaluation(15, "score-a", None, 0), evaluation(16, "score-a", 2, 10, owner="other"),
        ])
    yield store
    store.engine.dispose()


def test_applied_policies_report_review_of_the_requested_score(store):
    """재사용한 기준은 이 점수의 평가로 검토량을 표시하고 다른 점수의 평가는 섞지 않는다."""
    items = store.list_applied_policies("score-a", owner_actor="researcher", limit=10)
    assert [item["id"] for item in items] == [_id(4), _id(2), _id(1)]
    reused, unevaluated, evaluated = items
    assert reused["policy"]["scoring_result_id"] == "score-b"
    assert reused["policy"]["decision_summary"]["predicted_anomalies"] == 50
    assert reused["review"]["predicted_anomalies"] == 389
    # score-b에서의 평가와 다른 계정의 평가는 이 점수의 평가로 보이지 않는다.
    assert unevaluated["evaluation"] is None
    assert unevaluated["review"]["predicted_anomalies"] == 10
    assert evaluated["evaluation"]["id"] == _id(12)
    assert evaluated["evaluation"]["decision_metrics"]["precision"] == 0.8

    everyone = store.list_applied_policies("score-a", owner_actor=None, limit=10)
    assert [item["id"] for item in everyone] == [_id(4), _id(3), _id(2), _id(1)]
    assert everyone[2]["evaluation"]["id"] == _id(16)
    assert store.list_applied_policies("score-c", owner_actor=None, limit=10) == []


def test_applied_policies_api_scopes_before_paging_and_hides_other_scores(store, tmp_path, monkeypatch):
    """범위 밖 기준은 페이지를 차지하지 않으며 남의 점수 결과는 404로 거부한다."""
    tokens = {"researcher": "researcher-token-with-enough-entropy", "other": "other-actor-token-with-enough-entropy"}
    identity = IdentitySettings("token", {
        hashlib.sha256(token.encode()).hexdigest(): Actor(name, "human", frozenset({"researcher"}))
        for name, token in tokens.items()
    })
    listed = store.list_applied_policies
    monkeypatch.setattr(Store, "record_audit", lambda *args, **kwargs: None)
    monkeypatch.setattr(Store, "get_scoring_result", lambda self, identifier: {
        "id": identifier, "owner_actor": "researcher"} if identifier == "score-a" else None)
    monkeypatch.setattr(Store, "list_applied_policies", lambda self, *args, **kwargs: listed(*args, **kwargs))
    client = TestClient(create_app(tmp_path, identity=identity))
    path = "/api/ml/scoring/results/score-a/policies"
    researcher, other = [{"Authorization": f"Bearer {tokens[name]}"} for name in ("researcher", "other")]
    assert client.get(path).status_code == 401
    assert client.get(path, headers=other).status_code == 404
    assert client.get(path.replace("score-a", "missing"), headers=researcher).status_code == 404

    seen, cursor = [], None
    for expected_more in (True, True, False):
        page = client.get(path, params={"limit": 1, **({"cursor": cursor} if cursor else {})},
                          headers=researcher).json()
        seen += page["items"]
        cursor = page["next_cursor"]
        assert (cursor is not None) is expected_more
    assert [item["policy"]["id"] for item in seen] == [_id(4), _id(2), _id(1)]
    assert seen[0]["review"] == {"score_count": 1000, "predicted_anomalies": 389, "alert_rate": 0.389}
    assert seen[1]["evaluation"] is None
