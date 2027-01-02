"""제공 모델의 공개 기록: 공개한 분석의 관측값만 다른 계정이 읽고, 나머지 소유권 검사는 그대로다."""

import hashlib
import json

import pytest
from fastapi.testclient import TestClient

from sos_platform import scoring_observations
from sos_platform.api import create_app
from sos_platform.errors import InvalidRequestError
from sos_platform.security import Actor, IdentitySettings
from sos_platform.store import Store
from sos_platform.store_models import check_publishable_record, published_record

TOKEN = "consumer-token-with-enough-entropy"
RESULT = "/api/ml/scoring/results/{}"
READS = ("/observations", "/timeline", "/groups")


def test_published_result_opens_only_observation_reads(tmp_path, monkeypatch):
    identity = IdentitySettings("token", {
        hashlib.sha256(TOKEN.encode()).hexdigest(): Actor("consumer", "human", frozenset({"researcher"})),
    })
    monkeypatch.setattr(Store, "record_audit", lambda *args, **kwargs: None)
    monkeypatch.setattr(Store, "get_scoring_result", lambda self, rid: {
        "id": rid, "owner_actor": "supplier", "score_direction": "higher_is_more_anomalous", "score_summary": {}, "row_count": 1})
    monkeypatch.setattr(Store, "is_published_result", lambda self, rid: rid == "published")
    reached = []
    for name in ("ranked_scoring_rows", "scoring_timeline", "observation_groups"):
        def read(store, scoring, *args, **kwargs):
            reached.append(scoring["id"])
            raise InvalidRequestError("권한 확인 통과")
        monkeypatch.setattr(scoring_observations, name, read)
    client = TestClient(create_app(tmp_path, identity=identity))
    headers = {"Authorization": f"Bearer {TOKEN}"}

    for path in READS:
        assert client.get(RESULT.format("published") + path, headers=headers).status_code == 422
    assert reached == ["published"] * 3
    for path in READS:
        assert client.get(RESULT.format("private") + path, headers=headers).status_code == 404
    for path in ("", "/comparisons", "/compare-observations?other_result_id=published", "/policies", "/reusable-policies"):
        assert client.get(RESULT.format("published") + path, headers=headers).status_code == 404, path
    body = {"scoring_result_id": "published", "row_index": 0, "method": "permutation_shap_median_v1"}
    created = client.post("/api/ml/explanations/jobs", json=body, headers={**headers, "Idempotency-Key": "published-1"})
    assert created.status_code == 404


def test_only_readable_results_of_the_same_model_group_are_publishable():
    check_publishable_record({"same_group": True, "owner_actor": "supplier"}, "supplier", False)
    check_publishable_record({"same_group": True, "owner_actor": "supplier"}, "admin", True)
    for row, privileged in ((None, True), ({"same_group": False, "owner_actor": "supplier"}, True),
                            ({"same_group": True, "owner_actor": "other"}, False)):
        with pytest.raises(InvalidRequestError):
            check_publishable_record(row, "supplier", privileged)


def test_published_record_hides_dataset_references():
    record = published_record({
        "note": "2025년", "published_at": "t2", "public_source_id": "metropt3", "id": "result", "model_revision_id": "model",
        "row_count": 2, "score_direction": "higher_is_more_anomalous", "label_column": None, "created_at": "t1",
        "feature_names": json.dumps(["a"]), "owner_actor": "supplier", "dataset_id": "private-dataset", "location": "s3://private",
        "score_summary": json.dumps({"score_count": 2, "observation_identity": {"dataset_id": "private-dataset"}}),
    }, "consumer", False)
    assert "private" not in json.dumps(record) and "supplier" not in json.dumps(record)
    assert record["can_open_analysis"] is False
    assert record["result"]["score_summary"] == {"score_count": 2}
