"""시간 탐색은 실제 관측을 유지하며 넓은 구간에서 극값을 보존한다."""
from contextlib import contextmanager


def test_timeline_api_reads_saved_parquet_only_for_owner(tmp_path, monkeypatch):
    from contextlib import nullcontext
    from pathlib import Path
    from types import SimpleNamespace

    import pyarrow as pa
    import pyarrow.parquet as pq
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from sos_platform import discovery, scoring_observations
    from sos_platform.api_access import ResourceAccess
    from sos_platform.security import CURRENT_ACTOR_DEP, Actor

    path = tmp_path / "scores.parquet"
    pq.write_table(pa.Table.from_pylist([
        {"row_index": 0, "anomaly_score": 0.8, "features": {"pressure": 7.0},
         "observation_id": "obs-0", "observed_at": "2026-01-01T00:00:00+00:00"},
        {"row_index": 1, "anomaly_score": 0.4, "features": {"pressure": 4.0},
         "observation_id": "obs-1", "observed_at": "2026-01-01T00:01:00+00:00"},
    ]), path)
    opened = []

    @contextmanager
    def cached(_store, _dataset):
        opened.append(path)
        yield path

    monkeypatch.setattr(discovery, "cached_dataset_file", cached)
    monkeypatch.setattr(discovery, "reserve_execution_memory", lambda *_: nullcontext())
    monkeypatch.setattr(discovery, "discovery_slot", lambda *_: nullcontext())
    result = {"id": "r", "score_direction": "higher_is_more_anomalous", "owner_actor": "alice", "row_count": 2, "feature_names": ["pressure"],
              "location": "saved", "sha256": "0" * 64}
    store = SimpleNamespace(home=Path(tmp_path), get_scoring_result=lambda rid: result if rid == "r" else None,
                            is_published_result=lambda _id: False, record_audit=lambda **_: None)
    app = FastAPI()
    app.include_router(scoring_observations.scoring_observations_router(
        store, ResourceAccess(store, "token"),
    ))
    actor = Actor("bob", "human", frozenset({"viewer"}))
    app.dependency_overrides[CURRENT_ACTOR_DEP.dependency] = lambda: actor
    with TestClient(app) as client:
        url = "/api/ml/scoring/results/r/timeline"
        assert client.get(url).status_code == 404
        assert not opened
        actor = Actor("alice", "human", frozenset({"viewer"}))
        response = client.get(url, params={"feature": "pressure"})
        assert response.status_code == 200, response.text
        payload = response.json()
        assert payload["mode"] == "points"
        assert payload["count"] == 2
        assert payload["items"][0]["observation"]["observation_id"] == "obs-0"
        assert payload["items"][1]["feature_min"] == 4.0
        assert opened == [path]
