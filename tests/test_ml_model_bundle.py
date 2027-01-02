"""신뢰된 Model Revision 번들의 학습·복원·Scoring·설명 연결을 검증한다."""

import hashlib
import shutil
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace

import joblib
import numpy as np
import polars as pl
import pytest

from sos_platform import ml_decision, ml_runtime, ml_scoring, ml_training
from sos_platform.ml_if_preprocessing import FittedIFMedianImputer


class LocalObjects:
    """Job/Attempt 경로와 SHA-256을 확인하는 테스트용 객체 저장소."""

    def __init__(self, files: dict[str, Path]):
        self.files = files

    def location(self, key: str) -> str:
        return f"mock://{key}"

    def get(self, key: str, destination: Path, *, expected_sha256: str) -> None:
        file = self.files[key]
        actual = hashlib.sha256(file.read_bytes()).hexdigest()
        if actual != expected_sha256:
            raise ValueError("Artifact integrity mismatch")
        shutil.copyfile(file, destination)


@pytest.fixture

def trained_bundle(monkeypatch, tmp_path):
    """완전 입력으로 새 모델을 학습하고 객체 게시된 모델 판본을 구성한다."""
    (tmp_path / "cache").mkdir()
    training = pl.DataFrame({
        "volume": [1.0, 2.0, 3.0, 4.0, 5.0, 9.0],
        "count": [10.0, 12.0, 11.0, 15.0, 20.0, 30.0],
    })

    @contextmanager
    def scan_training(_store, _dataset):
        yield training.lazy()

    monkeypatch.setattr(ml_training, "pinned_scan_dataset", scan_training)
    model_file = tmp_path / "saved-model.joblib"
    result = ml_training.train_dataset(
        None,
        {"id": "data-a", "version": "train-v1"},
        {
            "algorithm": "isolation_forest",
            "dataset_version": "train-v1",
            "features": ["volume", "count"],
            "feature_metadata": {"volume": {"unit": "B", "label": "전송량"}},
            "params": {"n_estimators": 8, "random_state": 4},
            "training_input": {"mode": "all"},
            "missing_policy": "reject",
            "temporal_split": None,
        },
        model_file,
    )
    key = "results/job-1/attempt-1.model.joblib"
    files = {key: model_file}
    storage = LocalObjects(files)
    monkeypatch.setattr(ml_runtime, "ObjectStore", lambda: storage)
    monkeypatch.setattr(ml_decision, "ObjectStore", lambda: storage)
    revision = {
        "id": "model-1",
        "job_id": "job-1",
        "attempt_id": "attempt-1",
        "dataset_id": "data-a",
        "dataset_version": "train-v1",
        "algorithm": "isolation_forest",
        "location": storage.location(key),
        "sha256": hashlib.sha256(model_file.read_bytes()).hexdigest(),
        "runtime": result["runtime"],
        "features": result["features"],
        "params": result["params"],
        "owner_actor": "owner-1",
    }
    store = SimpleNamespace(
        home=tmp_path,
        get_model_revision=lambda name: revision if name == "model-1" else None,
    )
    return store, revision, storage, files, model_file


def test_train_artifact_keeps_fitted_preprocessing_and_revision_evidence(trained_bundle):
    store, revision, _, _, path = trained_bundle
    bundle = joblib.load(path)
    assert bundle["schema"] == "if_model_with_preprocessing_v1"
    assert type(bundle["preprocessing"]) is FittedIFMedianImputer
    assert bundle["preprocessing"].feature_names == ("volume", "count")
    assert list(bundle["preprocessing"].medians) == revision["runtime"]["feature_reference_medians"]
    assert revision["runtime"]["preprocessing_mode"] == "train_median_v1"
    assert revision["runtime"]["feature_metadata"] == {"volume": {"unit": "B", "label": "전송량"}}
    restored = ml_runtime.load_model_revision(revision, store.home)
    assert restored.preprocessing == bundle["preprocessing"]


def test_restored_bundle_applies_same_training_medians_to_unseen_nulls(trained_bundle):
    store, revision, _, _, _ = trained_bundle
    restored = ml_runtime.load_model_revision(revision, store.home)
    median = revision["runtime"]["feature_reference_medians"][0]
    with_null = restored.score_anomalies([[np.nan, 17.0]])
    with_median = restored.score_anomalies([[median, 17.0]])
    assert with_null == with_median


def test_scoring_and_explanation_use_same_bundle_without_refitting(
    monkeypatch, trained_bundle, tmp_path
):
    store, revision, storage, files, _ = trained_bundle
    evaluated = pl.DataFrame({
        "volume": [None, 3.0, 50.0],
        "count": [16.0, 20.0, 1.0],
        "observation_uuid": [
            f"00000000-0000-4000-8000-{index:012x}" for index in range(3)
        ],
    })

    @contextmanager
    def scan_evaluation(_store, _dataset):
        yield evaluated.lazy()

    monkeypatch.setattr(ml_scoring, "pinned_scan_dataset", scan_evaluation)
    pending = tmp_path / "saved-scores.parquet"
    spec = {
        "model_revision_id": revision["id"],
        "model_owner_actor": revision["owner_actor"],
        "dataset_version": "test-v1",
        "observation_id_column": "observation_uuid",
    }
    summary = ml_scoring.run_dataset_scoring(
        store, {"id": "data-b", "version": "test-v1"}, spec, pending
    )
    assert summary["row_count"] == 3
    scores = pl.read_parquet(pending)
    restored = ml_runtime.load_model_revision(revision, store.home)
    median = revision["runtime"]["feature_reference_medians"][0]
    expected = restored.score_anomalies([[median, 16.0], [3.0, 20.0], [50.0, 1.0]])
    np.testing.assert_allclose(scores["anomaly_score"].to_numpy(), expected)

    scoring_key = "results/score-1/attempt-2.scores.parquet"
    files[scoring_key] = pending
    scoring = {
        "id": "scoring-1",
        "job_id": "score-1",
        "attempt_id": "attempt-2",
        "model_revision_id": revision["id"],
        "owner_actor": revision["owner_actor"],
        "row_count": 3,
        "dataset_id": "data-b",
        "dataset_version": "test-v1",
        "score_summary": summary["score_summary"],
        "location": storage.location(scoring_key),
        "sha256": hashlib.sha256(pending.read_bytes()).hexdigest(),
    }
    store.get_scoring_result = lambda name: scoring if name == "scoring-1" else None
    from sos_platform.ml_explanation import explain_scored_row

    explanation = explain_scored_row(
        store, {"scoring_result_id": scoring["id"], "source_owner_actor": "owner-1",
                "row_index": 0, "method": "median_reference_feature_replacement"}, _stage_owner(store)
    )
    assert explanation["score"] == pytest.approx(expected[0])
    assert explanation["source_observation"] == {
        "dataset_id": "data-b",
        "dataset_version": "test-v1",
        "id_column": "observation_uuid",
        "observation_id": "00000000-0000-4000-8000-000000000000",
    }
    first = explanation["feature_sensitivities"][0]
    assert first["feature"] == "volume"
    assert first["missing_imputed"] is True
    assert first["actual_value"] is None
    assert first["anomaly_score_delta"] == pytest.approx(0.0, abs=1e-12)


@pytest.mark.parametrize("field, changed", [
    ("features", ["count", "volume"]),
    ("reference", [123.0, 456.0]),
    ("schema", "unknown_bundle"),
    ("mode", "unknown_mode"),
])
def test_corrupted_revision_contract_rejected(trained_bundle, field, changed):
    store, revision, _, _, _ = trained_bundle
    tampered = {**revision, "runtime": {**revision["runtime"]}}
    if field == "features":
        tampered["features"] = changed
    elif field == "reference":
        tampered["runtime"]["feature_reference_medians"] = changed
    elif field == "schema":
        tampered["runtime"]["artifact_schema"] = changed
    else:
        tampered["runtime"]["preprocessing_mode"] = changed
    with pytest.raises(ValueError):
        ml_runtime.load_model_revision(tampered, store.home)


def _stage_owner(store):
    """Worker가 정책·평가·설명 Attempt에 넘기는 Stage 소유 경로(Attempt 결과 경로)."""
    results = Path(store.home) / "results"
    results.mkdir(exist_ok=True)
    return results / "job.attempt.pending.parquet"


def test_external_model_package_without_training_statistics_can_score(monkeypatch, trained_bundle, tmp_path):
    from sos_platform import ml_import
    from sos_platform.ml_model_package import package_isolation_forest

    store, revision, _, _, _ = trained_bundle
    model = ml_runtime.load_model_revision(revision, store.home)
    files = package_isolation_forest(model, feature_dtypes=revision["runtime"]["feature_dtypes"])

    class Registry:
        def get(self, endpoint, params):
            return {"model_version": {"name": "external", "version": "1", "status": "READY"}}

        def model_version_artifact(self, name, version, filename, destination, *, limit):
            destination.write(files[filename])

    monkeypatch.setattr(ml_import.MLflowSettings, "from_env", lambda: object())
    monkeypatch.setattr(ml_import, "MLflowClient", lambda settings: Registry())
    artifact = tmp_path / "external.skops"
    imported = ml_import.import_registered_model({"mlflow_model": "external", "mlflow_version": "1"}, artifact)
    assert imported["training_score_summary"] == {}
    assert "feature_training_profile" not in imported["runtime"]
    from sos_platform.ml_if_runtime import restore_model
    restored = restore_model(imported, artifact)
    values = [[np.nan, 17.0], [20.0, 1.0]]
    np.testing.assert_array_equal(restored.score_anomalies(values), model.score_anomalies(values))


def test_log_scaled_model_keeps_original_input_units_and_scores_after_import(monkeypatch, tmp_path):
    from sos_platform import ml_import
    from sos_platform.duckdb_spill import SpillBudget
    from sos_platform.ml_if_config import IsolationForestConfig
    from sos_platform.ml_if_preprocessing import LOG_PREPROCESSING_MODE
    from sos_platform.ml_if_runtime import restore_model
    from sos_platform.ml_if_training import fit_if_training
    from sos_platform.ml_model_package import package_numeric_anomaly_model

    rng = np.random.default_rng(0)
    matrix = np.column_stack([np.r_[rng.integers(0, 6, 190), rng.integers(50_000, 90_000, 10)], rng.normal(0, 3, 200)])
    budget = SpillBudget(stage=tmp_path, memory_mib=256, max_stage_bytes=64 * 1024 * 1024,
                         stage_error="STAGE", capacity_error="CAPACITY")
    fitted = {scaled: fit_if_training(matrix, ["count", "delta"], IsolationForestConfig(), budget,
                                      staged=False, log_scale=scaled) for scaled in (False, True)}
    # 몇천 배 큰 값이 섞인 학습에서도 작은 값의 차이를 구별한다.
    gap = {scaled: np.subtract(*item.model.score_anomalies([[40.0, 0.0], [3.0, 0.0]])) for scaled, item in fitted.items()}
    assert gap[True] > 1.5 * gap[False]
    assert fitted[True].feature_profile["features"]["count"] == fitted[False].feature_profile["features"]["count"]

    model = fitted[True].model
    files = package_numeric_anomaly_model(model, feature_dtypes=["Int64", "Float64"])

    class Registry:
        def get(self, endpoint, params):
            return {"model_version": {"name": "external", "version": "1", "status": "READY"}}

        def model_version_artifact(self, name, version, filename, destination, *, limit):
            destination.write(files[filename])

    monkeypatch.setattr(ml_import.MLflowSettings, "from_env", lambda: object())
    monkeypatch.setattr(ml_import, "MLflowClient", lambda settings: Registry())
    artifact = tmp_path / "log.skops"
    imported = ml_import.import_registered_model({"mlflow_model": "external", "mlflow_version": "1"}, artifact)
    assert imported["runtime"]["preprocessing_mode"] == LOG_PREPROCESSING_MODE
    restored = restore_model(imported, artifact)
    values = [[np.nan, -8.0], [40.0, 1.0], [70_000.0, 0.0]]
    np.testing.assert_array_equal(restored.score_anomalies(values), model.score_anomalies(values))


def test_pca_external_model_uses_same_batch_and_single_score(monkeypatch, tmp_path):
    from sos_platform import ml_import, ml_playground
    from sos_platform.ml_if_preprocessing import fit_if_median_imputer
    from sos_platform.ml_model_package import package_numeric_anomaly_model
    from sos_platform.ml_pca_runtime import fit_pca

    features = ["x", "y", "z"]
    matrix = np.array([[i, i * 2, i * 3] for i in range(1, 20)], dtype=np.float64)
    preprocessing = fit_if_median_imputer(matrix, feature_names=features)
    model = fit_pca(preprocessing.transform(matrix, feature_names=features), preprocessing, .9)
    files = package_numeric_anomaly_model(model, feature_dtypes=["Float64"] * 3)

    class Registry:
        def get(self, endpoint, params):
            return {"model_version": {"name": "pca", "version": "1", "status": "READY"}}

        def model_version_artifact(self, name, version, filename, destination, *, limit):
            destination.write(files[filename])

    monkeypatch.setattr(ml_import.MLflowSettings, "from_env", lambda: object())
    monkeypatch.setattr(ml_import, "MLflowClient", lambda settings: Registry())
    path = tmp_path / "pca.skops"
    imported = ml_import.import_registered_model(
        {"mlflow_model": "pca", "mlflow_version": "1", "algorithm": "pca_reconstruction"}, path)
    key = "results/job-pca/attempt-pca.model.skops"
    objects = LocalObjects({key: path})
    monkeypatch.setattr(ml_runtime, "ObjectStore", lambda: objects)
    revision = {**imported, "id": "pca", "job_id": "job-pca", "attempt_id": "attempt-pca",
                "owner_actor": "owner", "location": objects.location(key),
                "sha256": hashlib.sha256(path.read_bytes()).hexdigest()}
    (tmp_path / "cache").mkdir()
    store = SimpleNamespace(home=tmp_path, get_model_revision=lambda _: revision)
    data = pl.DataFrame({"x": [2.0, 2.0], "y": [4.0, 40.0], "z": [6.0, None]})

    @contextmanager
    def scan(_store, _dataset):
        yield data.lazy()

    monkeypatch.setattr(ml_scoring, "pinned_scan_dataset", scan)
    pending = tmp_path / "scores.parquet"
    result = ml_scoring.run_dataset_scoring(
        store, {"id": "dataset", "version": "v1"},
        {"model_revision_id": "pca", "model_owner_actor": "owner", "dataset_version": "v1"}, pending)
    scores = pl.read_parquet(pending)["anomaly_score"]
    single = ml_playground.run_playground_scoring(
        store, {"model_revision_id": "pca", "model_owner_actor": "owner",
                "features": {"x": 2.0, "y": 40.0, "z": None}})
    assert scores[1] == pytest.approx(single["anomaly_score"])
    assert scores[1] > scores[0]
    assert result["score_summary"]["score_scale"] == "standardized_mean_squared_reconstruction_error"
