"""모델 그룹 분리·삭제 경계의 위험만 확인하는 가벼운 계약 테스트."""

from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from fastapi import HTTPException

from sos_platform import model_deletion
from sos_platform.object_store import ObjectStore
from sos_platform.security import Actor


def test_s3_rejects_non_model_deletion():
    storage = object.__new__(ObjectStore)
    with pytest.raises(ValueError):
        storage.permanently_delete("datasets/user-parquet")
    with pytest.raises(ValueError):
        storage.permanently_delete("results/abc.scores.parquet")


def test_versioned_s3_delete_does_not_create_new_marker():
    storage = object.__new__(ObjectStore)
    storage.config = SimpleNamespace(s3_bucket="sos-test")
    state = [
        {"Key": "results/job/attempt.model.joblib", "VersionId": "one"},
        {"Key": "results/job/attempt.model.joblib", "VersionId": "two"},
    ]
    client = Mock()
    client.list_object_versions.side_effect = lambda **kwargs: {
        "Versions": list(state),
    }
    def delete_versions(**kwargs):
        refs = kwargs["Delete"]["Objects"]
        state[:] = [item for item in state if item not in refs]
        return {"Deleted": refs}
    client.delete_objects.side_effect = delete_versions
    client.get_bucket_versioning.return_value = {"Status": "Enabled"}
    client.head_object.side_effect = RuntimeError("deleted")
    storage.client = client
    # S3 head_object must produce 404 to confirm absence.
    from botocore.exceptions import ClientError
    client.head_object.side_effect = ClientError(
        {"Error": {"Code": "404"}, "ResponseMetadata": {"HTTPStatusCode": 404}},
        "HeadObject",
    )
    storage.permanently_delete("results/job/attempt.model.joblib")
    client.delete_object.assert_not_called()
    assert not state


def test_model_delete_does_not_mark_completed_when_s3_fails(monkeypatch):
    actor = Actor("researcher-one", "human", frozenset({"researcher"}))
    item = {
        "id": "model-id", "job_id": "job", "attempt_id": "attempt",
        "owner_actor": "researcher-one", "algorithm": "isolation_forest",
        "registry_model": "sos-if-test", "registry_version": "2", "sha256": "a" * 64,
        "location": "s3://bucket/results/job/attempt.model.joblib",
        "lifecycle_state": "Active", "runtime": '{"model_format": "joblib"}',
    }
    calls = []
    monkeypatch.setattr(model_deletion, "begin_delete",
                        lambda store, model_id, user, destination: (calls.append("begin") or (item, True)))
    monkeypatch.setattr(model_deletion, "finish_delete",
                        lambda store, model_id, user: calls.append("finish"))
    class Registry:
        def __init__(self, *args, **kwargs):
            pass
        def get(self, endpoint, params):
            # 지우기 전에 읽는 버전은 여전히 이 판본의 기록이다.
            return {"model_version": {
                "name": params["name"], "version": params["version"], "source": item["location"],
                "tags": [{"key": "sos.job_id", "value": "job"}, {"key": "sos.sha256", "value": "a" * 64}],
            }}
        def delete(self, *args, **kwargs):
            calls.append("registry")
            return {}
    class Storage:
        def key(self, location):
            return "results/job/attempt.model.joblib"
        def permanently_delete(self, key):
            calls.append("s3")
            raise OSError("offline")
    monkeypatch.setattr(model_deletion, "MLflowClient", Registry)
    monkeypatch.setattr(model_deletion, "ObjectStore", Storage)
    monkeypatch.setattr(model_deletion, "MLflowSettings",
                        SimpleNamespace(from_env=lambda: SimpleNamespace(endpoint="http://mlflow:5000")))
    router = model_deletion.model_deletion_router(object())
    endpoint = next(route.endpoint for route in router.routes
                    if getattr(route, "path", "") == "/api/ml/models/{revision_id}")
    with pytest.raises(HTTPException) as error:
        endpoint("model-id", confirm=True, actor=actor)
    assert error.value.status_code == 503
    assert calls == ["begin", "registry", "s3"]


def test_invalid_model_object_key_never_deletes_registry_version(monkeypatch):
    actor = Actor("researcher-one", "human", frozenset({"researcher"}))
    model = {
        "id": "model-id", "job_id": "job", "attempt_id": "attempt",
        "registry_model": "sos-if-test", "registry_version": "2",
        "location": "s3://bucket/results/unrelated.model.joblib",
        "lifecycle_state": "Active", "runtime": '{"model_format": "joblib"}',
    }
    monkeypatch.setattr(model_deletion, "begin_delete", lambda *_: (model, True))
    monkeypatch.setattr(model_deletion, "finish_delete", lambda *_: pytest.fail(
        "Mismatched artifact must not be marked deleted"))
    monkeypatch.setattr(model_deletion.MLflowSettings, "from_env",
                        lambda: SimpleNamespace(endpoint="http://mlflow:5000"))
    class Storage:
        def key(self, location):
            return location.split("s3://bucket/", 1)[1]
        def permanently_delete(self, key):
            pytest.fail("Wrong artifact must never be deleted")
    class Registry:
        def __init__(self, *args, **kwargs):
            pytest.fail("Registry must not be changed before artifact validation")
    monkeypatch.setattr(model_deletion, "ObjectStore", Storage)
    monkeypatch.setattr(model_deletion, "MLflowClient", Registry)
    router = model_deletion.model_deletion_router(object())
    endpoint = next(route.endpoint for route in router.routes
                    if getattr(route, "path", "") == "/api/ml/models/{revision_id}")
    with pytest.raises(HTTPException) as err:
        endpoint("model-id", confirm=True, actor=actor)
    assert err.value.status_code == 503


@pytest.mark.parametrize("state", ["Active", "Deleting"])
def test_offered_model_requires_withdrawal_before_deletion(state):
    from contextlib import nullcontext

    actor = Actor("supplier", "service", frozenset({"automation"}))
    db = Mock()
    row = {"id": "model", "owner_actor": actor.id, "lifecycle_state": state,
           "job_id": "job", "registry_version": None}
    db.execute.side_effect = [
        Mock(**{"mappings.return_value.one_or_none.return_value": row}),
        Mock(**{"mappings.return_value.first.return_value": None}),
        Mock(**{"scalar_one_or_none.return_value": 1}),
    ]
    store = SimpleNamespace(connection=lambda: nullcontext(db))
    with pytest.raises(HTTPException) as error:
        model_deletion.begin_delete(store, "model", actor, None)
    assert error.value.status_code == 409
    assert "먼저 모델 제공을 중단" in error.value.detail
    assert db.execute.call_count == 3  # 외부 삭제나 상태 전환 전에 거부한다.
