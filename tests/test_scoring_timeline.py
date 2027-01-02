"""시간 탐색은 실제 관측을 유지하며 넓은 구간에서 극값을 보존한다."""
from contextlib import contextmanager
from datetime import UTC, datetime

import duckdb
import pytest

from sos_platform import scoring_timeline
from sos_platform.errors import InvalidRequestError


def test_timeline_returns_chronological_rows_and_interval_extrema(monkeypatch):
    @contextmanager
    def source(_store, _file):
        with duckdb.connect() as db:
            db.execute("""
                CREATE TABLE source AS SELECT row_index, CAST(anomaly_score AS DOUBLE) AS anomaly_score, observed_at, features FROM (
                    VALUES (0, .91, '2026-01-01T00:00:03Z', {'pressure': 1.0}),
                           (1, .72, '2026-01-01T00:00:01Z', {'pressure': 8.0}),
                           (2, .43, '2026-01-01T00:00:02Z', {'pressure': 3.0}),
                           (3, .81, '2026-01-01T00:00:10Z', {'pressure': NULL}),
                           (4, .91, '2026-01-01T00:00:04Z', {'pressure': 7.0})
                ) AS t(row_index, anomaly_score, observed_at, features)
            """)
            yield db
    monkeypatch.setattr(scoring_timeline, "source_connection", source)
    result = {"id": "r", "score_direction": "higher_is_more_anomalous", "row_count": 5, "feature_names": ["pressure"],
              "location": "saved", "sha256": "0" * 64}

    def timeline(**kwargs):
        return scoring_timeline.scoring_timeline(None, result, **{
            "start": None, "end": None, "feature": "pressure", "limit": 2, **kwargs,
        })

    grouped = timeline()
    assert grouped["mode"] == "intervals"
    assert grouped["count"] == 5
    first, last = grouped["items"]
    assert first["count"] == 4
    assert first["score_min"] == pytest.approx(.43)
    assert first["score_max"] == pytest.approx(.91)
    assert first["observation"]["row_index"] == 0
    assert (first["feature_min"], first["feature_max"]) == (1.0, 8.0)
    # 평균은 결측을 제외한 구간 전체에서 계산한다.
    assert first["score_mean"] == pytest.approx((.91 + .72 + .43 + .91) / 4)
    assert first["feature_mean"] == pytest.approx((1 + 8 + 3 + 7) / 4)
    assert last["feature_mean"] is None and last["score_mean"] == pytest.approx(.81)
    assert last["feature_min"] is None and last["observation"]["row_index"] == 3

    exact = timeline(start=datetime(2026, 1, 1, 0, 0, 1, tzinfo=UTC),
                     end=datetime(2026, 1, 1, 0, 0, 4, tzinfo=UTC), limit=8)
    assert exact["mode"] == "points"
    assert exact["count"] == 4
    assert [item["observation"]["row_index"] for item in exact["items"]] == [1, 2, 0, 4]
    assert [item["feature_min"] for item in exact["items"]] == [8.0, 3.0, 1.0, 7.0]
    assert all(item["score_mean"] == item["score_min"] and item["feature_mean"] == item["feature_min"]
               for item in exact["items"])
    # 한쪽 범위만 전체 관측 밖에서 요청하면 비어 있는 결과를 반환한다.
    assert timeline(start=datetime(2026,1,2,tzinfo=UTC))["count"] == 0
    with pytest.raises(InvalidRequestError):
        timeline(feature="not-a-model-input")
    with pytest.raises(InvalidRequestError):
        timeline(start=datetime(2026, 1, 1))


def test_timeline_without_recorded_observation_time_is_unavailable(monkeypatch):
    @contextmanager
    def source(_store, _file):
        with duckdb.connect() as db:
            db.execute("CREATE TABLE source AS SELECT 0 AS row_index, .5 AS anomaly_score")
            yield db
    monkeypatch.setattr(scoring_timeline, "source_connection", source)
    result = {"id": "r", "score_direction": "higher_is_more_anomalous", "feature_names": [], "location": "saved", "sha256": "0" * 64}
    response = scoring_timeline.scoring_timeline(None, result, start=None, end=None, feature=None, limit=2)
    assert response["mode"] == "unavailable"
    assert response["items"] == []


def test_timeline_api_reads_saved_parquet_only_for_owner(tmp_path, monkeypatch):
    from contextlib import nullcontext
    from pathlib import Path
    from types import SimpleNamespace

    import pyarrow as pa
    import pyarrow.parquet as pq
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from sos_platform import discovery, scoring_observations
    from sos_platform.security import CURRENT_ACTOR_DEP, Actor, resource_allowed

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
    store = SimpleNamespace(home=Path(tmp_path), get_scoring_result=lambda rid: result if rid == "r" else None)
    app = FastAPI()
    app.include_router(scoring_observations.scoring_observations_router(
        store, SimpleNamespace(check_ownership=lambda actor, owner, _kind, _id: resource_allowed(actor, owner)),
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


def test_date_and_group_context_filters_before_observation_selection(tmp_path, monkeypatch):
    from contextlib import nullcontext
    from types import SimpleNamespace

    import pyarrow as pa
    import pyarrow.parquet as pq
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from sos_platform import discovery, scoring_observations
    from sos_platform.security import CURRENT_ACTOR_DEP, Actor, resource_allowed

    path = tmp_path / "date-scores.parquet"
    pq.write_table(pa.Table.from_pylist([
        {"row_index": i, "positive_score": float(score), "predicted_class": predicted,
         "features": {"url": f"https://example.org/{i}"}, "observed_at": day, "observation_group": group}
        for i, (score, predicted, day, group) in enumerate([
            (.99, 1, "2026-01-02", "A"), (.80, 1, "2026-01-01", "A"),
            (.60, 0, "2026-01-01", "B"), (.40, 0, "2026-01-01", "A"),
            (.20, 0, "2026-01-01", "A"), (.10, 0, "2026-01-01", None),
        ])
    ]), path)

    monkeypatch.setattr(discovery, "cached_dataset_file", lambda *_: nullcontext(path))
    monkeypatch.setattr(discovery, "reserve_execution_memory", lambda *_: nullcontext())
    monkeypatch.setattr(discovery, "discovery_slot", lambda *_: nullcontext())
    result = {"id": "r", "score_direction": "higher_is_more_positive", "owner_actor": "alice",
              "row_count": 6, "feature_names": ["url"], "location": "saved", "sha256": "0" * 64,
              "score_summary": {"observation_time_column": "date", "observation_time_kind": "calendar_date",
                                "observation_group_column": "account"}}
    store = SimpleNamespace(home=tmp_path, get_scoring_result=lambda rid: result if rid == "r" else None)
    from sos_platform.api_errors import register_error_handlers

    app = FastAPI()
    register_error_handlers(app)
    app.include_router(scoring_observations.scoring_observations_router(
        store, SimpleNamespace(check_ownership=lambda actor, owner, _kind, _id: resource_allowed(actor, owner)),
    ))
    app.dependency_overrides[CURRENT_ACTOR_DEP.dependency] = lambda: Actor("alice", "human", frozenset({"viewer"}))
    filters = {"start_date": "2026-01-01", "end_date": "2026-01-01", "group_value": "A"}
    base = "/api/ml/scoring/results/r"
    with TestClient(app) as client:
        timeline = client.get(base + "/timeline", params=filters).json()
        assert timeline["count"] == 3
        assert timeline["items"][0]["start"] == timeline["items"][0]["end"] == "2026-01-01"
        assert timeline["items"][0]["predicted_positive"] == 1
        assert timeline["items"][0]["predicted_negative"] == 2
        first = client.get(base + "/observations", params={**filters, "limit": 1}).json()
        assert first["items"][0]["row_index"] == 1
        second = client.get(base + "/observations", params={**filters, "cursor": first["next_cursor"]}).json()
        assert [row["row_index"] for row in second["items"]] == [3, 4]
        # 클래스·문자열 조건을 기간과 그룹에 교차 적용한 뒤 제한한다.
        scoped = client.get(base + "/observations", params={**filters, "predicted_class": 0,
                            "search": "example.org/4", "limit": 1})
        assert scoped.status_code == 200, scoped.text
        assert [row["row_index"] for row in scoped.json()["items"]] == [4]
        assert scoped.json()["next_cursor"] is None
        groups = client.get(base + "/groups").json()["items"]
        assert groups[0] == {"value": "A", "count": 4}
        assert any(group == {"value": None, "count": 1} for group in groups)
        assert client.get(base + "/timeline", params={"start": "2026-01-01T00:00:00Z"}).status_code == 422
        # 시간 컬럼 이름이 요약에 기록되기 전의 분석도 저장 파일의 관측 시각으로 조회한다.
        del result["score_summary"]["observation_time_column"]
        recorded = client.get(base + "/observations", params={**filters, "limit": 1})
        assert recorded.status_code == 200, recorded.text
        assert recorded.json()["items"][0]["row_index"] == 1
        pq.write_table(pq.read_table(path).drop(["observed_at"]), path)
        assert client.get(base + "/observations", params=filters).status_code == 422
        assert client.get(base + "/timeline", params=filters).json()["mode"] == "unavailable"
