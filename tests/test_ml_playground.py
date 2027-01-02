"""Playground는 Dataset 없이 동작하되 모델 계약·점수 의미를 유지한다."""

import math
from types import SimpleNamespace

import pytest

from sos_platform.ml_input import ordered_playground_input
from sos_platform.ml_outputs import ISOLATION_FOREST_OUTPUT
from sos_platform.ml_playground import run_playground_scoring


def _model():
    return {
        "id": "model-one", "owner_actor": "actor-1", "algorithm": "isolation_forest",
        "features": ["a", "b"],
        "runtime": {
            "feature_dtypes": ["Float64", "Int64"],
            "artifact_schema": "if_model_with_preprocessing_v1",
            "preprocessing_mode": "train_median_v1",
            "output": ISOLATION_FOREST_OUTPUT.record(),
        },
    }


def test_playground_feature_order_and_input_validation():
    model = _model()
    assert ordered_playground_input(model, {"b": 2, "a": 1.5}) == [1.5, 2.0]
    with pytest.raises(ValueError, match="exactly match"):
        ordered_playground_input(model, {"a": 1})
    with pytest.raises(ValueError, match="exactly match"):
        ordered_playground_input(model, {"a": 1, "b": 2, "secret": 3})
    with pytest.raises(ValueError, match="numeric"):
        ordered_playground_input(model, {"a": True, "b": 2})
    with pytest.raises(ValueError, match="must be an integer"):
        ordered_playground_input(model, {"a": 1.5, "b": 2.4})
    with pytest.raises(ValueError, match="dtype range"):
        ordered_playground_input({**model, "runtime": {
            **model["runtime"], "feature_dtypes": ["Float64", "Int8"],
        }}, {"a": 1.5, "b": 128})
    with pytest.raises(ValueError, match="dtype range"):
        ordered_playground_input({**model, "runtime": {
            **model["runtime"], "feature_dtypes": ["Float32", "Int64"],
        }}, {"a": 1e39, "b": 2})
    with pytest.raises(ValueError, match="finite"):
        ordered_playground_input(model, {"a": math.inf, "b": 2})
    with pytest.raises(ValueError, match="exact float64"):
        ordered_playground_input(model, {"a": 2**53 + 1, "b": 2})
    assert math.isnan(ordered_playground_input(model, {"a": None, "b": 2})[0])


def test_playground_score_matches_trained_isolation_forest(monkeypatch, tmp_path):
    """동일 모델을 통한 Playground 계산과 기존 모델 어댑터의 점수가 일치한다."""
    import numpy as np
    from sklearn.ensemble import IsolationForest

    from sos_platform.ml_if_config import IsolationForestConfig
    from sos_platform.ml_isolation_forest import TrainedIsolationForest

    train = np.array([[1.0, 2.0], [2.0, 5.0], [3.0, 8.0], [50.0, 100.0]])
    estimator = IsolationForest(n_estimators=12, random_state=42).fit(train)
    adapter = TrainedIsolationForest(
        estimator, IsolationForestConfig(n_estimators=12), n_features=2,
    )
    monkeypatch.setattr(
        "sos_platform.ml_playground.load_model_revision",
        lambda model, scratch: adapter,
    )
    model = _model()
    store = SimpleNamespace(get_model_revision=lambda _: model, home=tmp_path)
    values = {"b": 5, "a": 2.0}
    result = run_playground_scoring(store, {
        "model_revision_id": model["id"], "model_owner_actor": model["owner_actor"],
        "features": values,
    })
    assert result["anomaly_score"] == adapter.score_anomalies(
        np.array([[2.0, 5.0]])
    )[0]
