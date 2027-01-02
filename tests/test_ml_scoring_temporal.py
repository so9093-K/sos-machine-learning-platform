"""시간순 Calibration/Test 구간 점수화와 Batch 결과 계약을 검증한다."""

from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import polars as pl
import pytest

from sos_platform import ml_scoring
from sos_platform.ml_outputs import ISOLATION_FOREST_OUTPUT
from sos_platform.score_files import quantile_threshold_file, summarize_scores


class RecordingScorer:
    def __init__(self):
        self.batch_lengths = []

    def score_anomalies(self, features):
        self.batch_lengths.append(len(features))
        return tuple(float(x[0]) / 1000.0 for x in features)


@pytest.fixture

def scoring_env(monkeypatch, tmp_path):
    model = {
        "id": "model-v1",
        "owner_actor": "researcher",
        "algorithm": "isolation_forest",
        "dataset_id": "data-one",
        "dataset_version": "pinned-v1",
        "features": ["count"],
        "runtime": {
            "artifact_schema": "if_model_with_preprocessing_v1",
            "preprocessing_mode": "train_median_v1",
            "feature_dtypes": ["Float64"],
            "output": ISOLATION_FOREST_OUTPUT.record(),
            "training_selection": {
                "temporal_split": {
                    "timestamp_column": "ts",
                    "train_end": "2026-01-01T04:00:00+00:00",
                    "calibration_end": "2026-01-01T07:00:00+00:00",
                    "train_rows": 4,
                    "calibration_rows": 3,
                    "test_rows": 2,
                }
            },
        },
    }
    dataset = {"id": "data-one", "version": "pinned-v1"}
    rows = pl.DataFrame({
        "ts": [f"2026-01-01T{x:02d}:00:00Z" for x in range(9)],
        "count": [float(x) for x in range(9)],
    })
    frames = [rows]
    @contextmanager
    def scan(_store, _dataset):
        yield frames[0].lazy()

    monkeypatch.setattr(ml_scoring, "pinned_scan_dataset", scan)
    scorer = RecordingScorer()
    monkeypatch.setattr(
        ml_scoring, "load_model_revision",
        lambda _model, _cache: scorer,
    )
    store = SimpleNamespace(home=tmp_path, get_model_revision=lambda _: model)
    return store, model, dataset, scorer, frames


def scope(partition):
    return {
        "partition": partition,
        "timestamp_column": "ts",
        "train_end": "2026-01-01T04:00:00Z",
        "calibration_end": "2026-01-01T07:00:00Z",
    }


def spec(partition=None):
    result = {
        "model_revision_id": "model-v1",
        "model_owner_actor": "researcher",
        "dataset_version": "pinned-v1",
    }
    if partition is not None:
        result["temporal_scope"] = scope(partition)
    return result


def test_time_scoped_calibration_test_results_are_disjoint(scoring_env, tmp_path):
    store, _, dataset, scorer, _ = scoring_env
    calibration_path = tmp_path / "calibration.parquet"
    test_path = tmp_path / "test.parquet"
    cal = ml_scoring.run_dataset_scoring(store, dataset, spec("calibration"), calibration_path)
    tst = ml_scoring.run_dataset_scoring(store, dataset, spec("test"), test_path)
    assert cal["row_count"] == 3
    assert tst["row_count"] == 2
    assert cal["score_summary"]["temporal_scope"]["partition"] == "calibration"
    assert tst["score_summary"]["temporal_scope"]["partition"] == "test"
    assert cal["score_summary"]["training_data_reused"] is False
    assert tst["score_summary"]["training_data_reused"] is False
    assert cal["score_summary"]["temporal_scope"]["dataset_version"] == "pinned-v1"
    assert cal["score_summary"]["temporal_scope"]["calibration_rows"] == 3
    cal_rows = pl.read_parquet(calibration_path)
    test_rows = pl.read_parquet(test_path)
    assert cal_rows["row_index"].to_list() == [0, 1, 2]
    assert test_rows["row_index"].to_list() == [0, 1]
    assert cal_rows["anomaly_score"].to_list() == pytest.approx([0.004, 0.005, 0.006])
    assert test_rows["anomaly_score"].to_list() == pytest.approx([0.007, 0.008])
    assert test_rows["observed_at"].to_list() == [
        "2026-01-01T07:00:00Z", "2026-01-01T08:00:00Z"
    ]
    assert scorer.batch_lengths == [3, 2]
    assert not any(p.name.startswith("ml-score-") for p in tmp_path.iterdir())


def test_unscoped_scoring_preserves_utc_observation_time_and_row_alignment(scoring_env, tmp_path):
    """일반 Dataset 점수화도 시간 메타데이터를 각 Scoring 행에 고정한다."""
    store, _, dataset, _, frames = scoring_env
    frames[0] = pl.DataFrame({
        "count": [10.0, 20.0, 30.0],
        "ts": [
            "2026-01-01T00:00:00Z",
            "2026-01-01T09:00:00+09:00",
            "2026-01-01T01:30:00+01:00",
        ],
    })
    request = spec()
    request["observation_time_column"] = "ts"
    path = tmp_path / "unscoped-time.parquet"
    response = ml_scoring.run_dataset_scoring(store, dataset, request, path)
    rows = pl.read_parquet(path)
    assert response["row_count"] == 3
    assert "temporal_scope" not in response["score_summary"]
    assert rows["row_index"].to_list() == [0, 1, 2]
    assert rows["anomaly_score"].to_list() == pytest.approx([0.01, 0.02, 0.03])
    assert all(datetime.fromisoformat(value).utcoffset().total_seconds() == 0
               for value in rows["observed_at"].to_list())
    assert rows["observed_at"].to_list()[0] == rows["observed_at"].to_list()[1]
    assert datetime.fromisoformat(rows["observed_at"].to_list()[2]) == datetime(
        2026, 1, 1, 0, 30, tzinfo=timezone.utc,
    )


 


def test_policy_reads_verified_scoring_file(scoring_env, monkeypatch, tmp_path):
    """Policy/Evaluation은 검증한 결과 파일을 순회·외부 정렬하며 전체 행의 점수를 집계한다."""
    import hashlib
    import shutil

    from sos_platform import ml_decision

    store, _, dataset, _, frames = scoring_env
    frames[0] = pl.DataFrame({"count": np.arange(20_021, dtype=np.float64)})
    file = tmp_path / "scores.parquet"
    result = ml_scoring.run_dataset_scoring(store, dataset, spec(), file)
    key = "results/score-job/attempt-1.scores.parquet"

    class LocalStorage:
        def location(self, requested):
            return f"mock://{requested}"

        def get(self, requested, destination, *, expected_sha256):
            assert requested == key
            assert hashlib.sha256(file.read_bytes()).hexdigest() == expected_sha256
            shutil.copyfile(file, destination)

    monkeypatch.setattr(ml_decision, "ObjectStore", lambda: LocalStorage())
    (tmp_path / "cache").mkdir()
    scoring = {
        "id": "scoring-a", "job_id": "score-job", "attempt_id": "attempt-1",
        "location": f"mock://{key}", "sha256": hashlib.sha256(file.read_bytes()).hexdigest(),
        "row_count": result["row_count"], "owner_actor": "researcher",
        "score_direction": result["score_direction"],
    }
    with ml_decision._verified_scoring(store, scoring, _stage_owner(store)) as (path, budget):
        threshold = quantile_threshold_file(path, 0.01, budget)
        # 0~20.020 사이의 20,021개 점수: 99% 위치는 19,819.8번째(0부터).
        assert threshold == pytest.approx(19.8198)
        summary = summarize_scores(path, threshold=threshold)
        assert summary["score_count"] == 20_021
        assert summary["score_min"] == 0.0
        assert summary["score_max"] == pytest.approx(20.020)
        assert summary["score_mean"] == pytest.approx(10.010)
        assert summary["predicted_anomalies"] == 201
        assert summary["alert_rate"] == pytest.approx(201 / 20_021)
    row = ml_decision._verified_scoring_row(store, scoring, 20_011, _stage_owner(store))
    assert row["row_index"] == 20_011
    assert row["features"]["count"] == pytest.approx(20_011.0)
    assert row["anomaly_score"] == pytest.approx(20.011)
    with pytest.raises(ValueError, match="out of bounds"):
        ml_decision._verified_scoring_row(store, scoring, 20_021, _stage_owner(store))

    # 특정 행을 읽을 때 전체 Scoring 파일의 pl.read_parquet를 호출하면 회귀다.
    monkeypatch.setattr(
        pl, "read_parquet",
        lambda *_args, **_kwargs: (_ for _ in ()).throw(
            AssertionError("Explanation loaded entire Scoring DataFrame")
        ),
    )
    target = ml_decision._verified_scoring_row(store, scoring, 20_000, _stage_owner(store))
    assert target["row_index"] == 20_000
    scoring["row_count"] += 1
    with pytest.raises(ValueError, match="row count"):
        ml_decision._verified_scoring_row(store, scoring, 20_000, _stage_owner(store))


def test_scoring_stage_never_follows_symlinks(tmp_path):
    from sos_platform.result_staging import result_stage_bytes, result_stage_prefix

    root = tmp_path / "results"
    root.mkdir()
    output = root / "test.pending.scores.parquet"
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "private.txt").write_text("preserve")
    (root / f"{result_stage_prefix(output)}evil").symlink_to(
        outside, target_is_directory=True
    )
    with pytest.raises(ValueError, match="owned directory"):
        result_stage_bytes(output)
    assert (outside / "private.txt").read_text() == "preserve"


def _stage_owner(store):
    """Worker가 정책·평가·설명 Attempt에 넘기는 Stage 소유 경로(Attempt 결과 경로)."""
    results = Path(store.home) / "results"
    results.mkdir(exist_ok=True)
    return results / "job.attempt.pending.parquet"
