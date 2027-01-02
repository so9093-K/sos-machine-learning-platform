"""연속값을 예측하는 판본의 안전한 복원과 실제 예측.

모델은 시간대별 Ridge 24개와 그 잔차를 학습한 Gradient Boosting으로 이루어진다. 트리만으로는 학습에서
본 가장 높은 기온을 넘으면 예측이 더 변하지 않는다. 선형식이 기온의 변화를 이어 가고 트리는 나머지를 맞춘다.
지역을 지정한 입력은 이 전국 예측에, 지역별 수요의 Ridge 24개로 구한 지역의 비중을 곱한다.
"""

import math
from itertools import combinations
from pathlib import Path

import numpy as np
from sklearn.ensemble import HistGradientBoostingRegressor
from sklearn.linear_model import Ridge

from .ml_demand import (
    DEMAND_DTYPES,
    DEMAND_FEATURES,
    DEMAND_PREPROCESSING,
    DEMAND_REGIONS,
    DESIGN_WIDTH,
    checked_matrix,
    hourly_prediction,
    national_inputs,
    selected_share,
)
from .ml_library_versions import assert_library_versions
from .ml_outputs import REGRESSION_ALGORITHM, VALUE_PREDICTION_OUTPUT, revision_output_contract
from .model_artifacts import SAFE_LOADING, SKOPS

REGRESSION_SCHEMA = "hourly_ridge_boosting_regional_skops_v1"
TRUSTED_TYPES = ("sklearn.ensemble._hist_gradient_boosting.predictor.TreePredictor",)
# 기여도는 묶음의 모든 조합을 계산한다. 묶음이 늘 때마다 계산량이 두 배가 된다.
_MAX_GROUPS = 4


def _finite(value: object) -> bool:
    return type(value) in (float, int) and math.isfinite(value)


def regression_config(record: dict, features: list[str]) -> dict:
    """예측 대상의 이름·단위, 입력의 허용 범위와 값의 이름, 예측 설명의 기준을 확인한다."""
    target, ranges, groups = (record.get(name) for name in ("target", "input_ranges", "contribution_groups"))
    if (not isinstance(target, dict) or set(target) != {"label", "unit"}
            or not all(isinstance(value, str) and value.strip() for value in target.values())
            or not isinstance(ranges, dict) or not set(ranges) <= set(features)
            or any(not isinstance(pair, list) or len(pair) != 2 or not all(map(_finite, pair)) or pair[0] > pair[1]
                   for pair in ranges.values())
            or not isinstance(groups, list) or len(groups) > _MAX_GROUPS):
        raise ValueError("Invalid regression contract")
    # 정해진 값에 이름이 있는 입력만 기록한다. 이름은 허용 범위의 첫 값부터 하나씩 대응한다.
    labels = record.get("input_labels", {})
    if (not isinstance(labels, dict) or not set(labels) <= set(ranges)
            or any(not isinstance(names, list) or len(names) != ranges[name][1] - ranges[name][0] + 1
                   or not all(isinstance(value, str) and value.strip() for value in names)
                   for name, names in labels.items())):
        raise ValueError("Invalid regression input labels")
    grouped: list[str] = []
    for group in groups:
        if (not isinstance(group, dict) or set(group) != {"label", "reference"}
                or not isinstance(group["label"], str) or not group["label"].strip()
                or not isinstance(group["reference"], dict) or not group["reference"]
                or not all(map(_finite, group["reference"].values()))):
            raise ValueError("Invalid regression contribution group")
        grouped.extend(group["reference"])
    if not set(grouped) <= set(features) or len(set(grouped)) != len(grouped):
        raise ValueError("Regression contribution groups must use distinct model features")
    return {"target": target, "input_ranges": ranges, "input_labels": labels, "contribution_groups": groups}


def assert_runtime_compatible(revision: dict) -> None:
    runtime = revision["runtime"]
    if (revision["algorithm"] != REGRESSION_ALGORITHM
            or revision_output_contract(revision) != VALUE_PREDICTION_OUTPUT
            or runtime.get("model_format") != SKOPS or runtime.get("loading") != SAFE_LOADING
            or runtime.get("artifact_schema") != REGRESSION_SCHEMA
            or runtime.get("preprocessing_mode") != DEMAND_PREPROCESSING
            or revision["features"] != list(DEMAND_FEATURES)
            or runtime.get("feature_dtypes") != list(DEMAND_DTYPES)):
        raise ValueError("Unsupported regression runtime")
    regression_config(runtime.get("regression") or {}, revision["features"])
    assert_library_versions(runtime)


def _hourly_ridges(models: object, outputs: tuple[int, ...]) -> bool:
    return isinstance(models, list) and len(models) == 24 and all(
        type(model) is Ridge and np.shape(model.coef_) == (*outputs, DESIGN_WIDTH) and np.shape(model.intercept_) == outputs
        and np.isfinite(model.coef_).all() and np.isfinite(model.intercept_).all() for model in models)


def load_estimator(path: Path) -> dict:
    """전국 수요의 `hourly`(Ridge 24개)·`residual`(HistGradientBoostingRegressor)과 지역별 수요의 `regional`(Ridge 24개)만 복원한다."""
    import skops.io as sio

    if set(sio.get_untrusted_types(file=path)) - set(TRUSTED_TYPES):
        raise ValueError("Model artifact contains types outside the allowed list")
    estimator = sio.load(path, trusted=list(TRUSTED_TYPES))
    if not isinstance(estimator, dict) or set(estimator) != {"hourly", "residual", "regional"}:
        raise ValueError("Unsupported regression estimator")
    residual = estimator["residual"]
    if (not _hourly_ridges(estimator["hourly"], ()) or not _hourly_ridges(estimator["regional"], (len(DEMAND_REGIONS),))
            or type(residual) is not HistGradientBoostingRegressor
            or getattr(residual, "n_features_in_", None) != len(DEMAND_FEATURES) - 1):
        raise ValueError("Unsupported regression estimator")
    return estimator


class ValuePredictor:
    """입력 행마다 예측값 하나를 계산하고, 기준 조건과 달라진 만큼을 입력 묶음에 나눈다."""

    def __init__(self, estimator: dict, regression: dict):
        self.estimator = estimator
        self.regression = regression_config(regression, list(DEMAND_FEATURES))

    def predict_values(self, rows: object) -> np.ndarray:
        """shape=(N, 12) 입력의 예측값. shape=(N,) float64이며 단위는 `regression.target.unit`이다."""
        matrix = checked_matrix(rows)
        values = hourly_prediction(self.estimator["hourly"], matrix) + self.estimator["residual"].predict(national_inputs(matrix))
        values *= selected_share(self.estimator["regional"], matrix)
        if not np.isfinite(values).all():
            raise ValueError("Predicted value is not finite")
        return values

    def predict_records(self, rows: object) -> list[dict]:
        return [{"predicted_value": float(value)} for value in self.predict_values(rows)]

    def value_contributions(self, rows: object) -> list[dict]:
        """묶음별 Shapley 값. 묶음에 없는 입력은 그 행의 값을 그대로 둔다.

        Returns:
            행마다 `baseline`(모든 묶음이 기준 조건일 때의 예측값)과 묶음별 기여도. 모두 더하면 예측값이다.
        """
        matrix = checked_matrix(rows)
        groups = self.regression["contribution_groups"]
        count, width = len(groups), len(matrix)
        subsets = [frozenset(chosen) for size in range(count + 1) for chosen in combinations(range(count), size)]
        stacked = np.tile(matrix, (len(subsets), 1))
        for position, actual in enumerate(subsets):
            for index, group in enumerate(groups):
                if index not in actual:
                    for name, value in group["reference"].items():
                        stacked[position * width:(position + 1) * width, DEMAND_FEATURES.index(name)] = value
        predicted = dict(zip(subsets, self.predict_values(stacked).reshape(len(subsets), width), strict=True))
        totals = np.zeros((count, width))
        for index in range(count):
            for subset in subsets:
                if index not in subset:
                    weight = math.factorial(len(subset)) * math.factorial(count - len(subset) - 1) / math.factorial(count)
                    totals[index] += weight * (predicted[subset | {index}] - predicted[subset])
        return [{
            "scale": "target_unit", "baseline": float(predicted[frozenset()][row]),
            "groups": [{"label": group["label"], "contribution": float(totals[index, row])}
                       for index, group in enumerate(groups)],
        } for row in range(width)]


def restore_model(revision: dict, path: Path) -> ValuePredictor:
    return ValuePredictor(load_estimator(path), revision["runtime"]["regression"])
