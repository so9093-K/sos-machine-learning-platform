"""원본 Dataset 관측치 UUID와 Scoring·Explanation의 연결 계약을 검증한다."""


import numpy as np
import polars as pl
from test_ml_scoring_temporal import scope, scoring_env, spec  # noqa: F401

from sos_platform import ml_scoring
from sos_platform.ml_outputs import ISOLATION_FOREST_OUTPUT


def observation_uuid(index: int) -> str:
    """개인정보가 없는 반복 가능한 테스트 관측치 식별자."""
    return f"00000000-0000-4000-8000-{index:012x}"


def test_observation_uuid_preserved_across_batches(scoring_env, tmp_path):
    store, _, dataset, scorer, frames = scoring_env
    n = 50_021
    frames[0] = pl.DataFrame({
        "count": np.arange(n, dtype=np.float64),
        "observation_uuid": [observation_uuid(i) for i in range(n)],
        "user_name": ["private-name"] * n,
        "host_ip": ["192.0.2.10"] * n,
    })
    request = spec()
    request["observation_id_column"] = "observation_uuid"
    dest = tmp_path / "identity.parquet"
    summary = ml_scoring.run_dataset_scoring(store, dataset, request, dest)
    values = pl.read_parquet(dest)
    assert summary["row_count"] == n
    assert values["observation_id"][0] == observation_uuid(0)
    assert values["observation_id"][-1] == observation_uuid(n - 1)
    assert values["row_index"].to_list() == list(range(n))
    assert all(batch <= ml_scoring.SCORING_BATCH_ROWS for batch in scorer.batch_lengths)
    assert "user_name" not in values.columns
    assert "host_ip" not in values.columns
    assert "private-name" not in str(summary)
    assert "192.0.2.10" not in str(summary)
    assert summary["score_summary"]["observation_identity"] == {
        "kind": "opaque_uuid4",
        "source_column": "observation_uuid",
        "validated_rows": n,
        "unique_within": "selected_scoring_scope",
        "dataset_id": dataset["id"],
        "dataset_version": dataset["version"],
    }


def test_http_scoring_identity_option_respects_dataset_and_model_ownership(
    monkeypatch, tmp_path
):
    """식별자 옵션으로 별도의 Dataset·Model 열람 권한을 우회할 수 없다."""
    from unittest.mock import Mock

    from fastapi.testclient import TestClient

    from sos_platform import api, api_ml_results
    from sos_platform.security import Actor, IdentitySettings

    dataset = {"id": "dataset-a", "version": "v1", "owner_actor": "alice"}
    model = {"id": "model-a", "owner_actor": "alice", "registry_version": "1", "algorithm": "isolation_forest",
             "features": ["f1"], "runtime": {"feature_dtypes": ["Float64"], "output": ISOLATION_FOREST_OUTPUT.record()}}
    fake_store = Mock()
    fake_store.get_dataset.return_value = dataset
    fake_store.get_model_revision.return_value = model
    # 다른 Actor에게 제공되지 않은 모델 판본이다.
    fake_store.get_model_offering.return_value = None

    def created(**kwargs):
        return {
            "id": "score-job", "kind": kwargs["kind"], "dataset_id": kwargs["dataset_id"],
            "spec": kwargs["spec"], "status": "Queued", "cancel_requested": False,
            "result": None, "error": None, "attempts": [],
            "created_at": "2026-01-01T00:00:00Z", "updated_at": "2026-01-01T00:00:00Z",
        }

    fake_store.create_job.side_effect = created
    monkeypatch.setattr(api, "Store", lambda home: fake_store)
    monkeypatch.setattr(api_ml_results, "discovery_columns", lambda store, dataset: {
        "columns": [{"name": "f1", "dtype": "Float64"}]})
    monkeypatch.setenv("SOS_MLFLOW_TRACKING_URI", "http://localhost:5000")
    app = api.create_app(tmp_path, identity=IdentitySettings("development", {}))
    app.dependency_overrides[api_ml_results.CREATE_JOB_DEP.dependency] = (
        lambda: Actor("alice", "human", frozenset({"researcher"}))
    )
    request = {
        "dataset_id": dataset["id"],
        "model_revision_id": model["id"],
        "observation_id_column": "observation_uuid",
    }
    with TestClient(app) as client:
        response = client.post("/api/ml/scoring/jobs", json=request)
        assert response.status_code == 202, response.text
        fixed = fake_store.create_job.call_args.kwargs["spec"]
        assert fixed["observation_id_column"] == "observation_uuid"
        assert fixed["dataset_version"] == dataset["version"]

        dataset["owner_actor"] = "bob"
        denied_dataset = client.post("/api/ml/scoring/jobs", json=request)
        assert denied_dataset.status_code == 404
        dataset["owner_actor"] = "alice"

        model["owner_actor"] = "bob"
        denied_model = client.post("/api/ml/scoring/jobs", json=request)
        assert denied_model.status_code == 404
