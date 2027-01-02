"""Isolation Forest 점수 차이 분해의 정확성. 정답은 모든 특성 조합의 실제 점수로 구한 Shapley 값이다."""

import math
from itertools import combinations

import numpy as np
import pytest

from sos_platform.ml_if_config import IsolationForestConfig
from sos_platform.ml_inference import observation_contributions
from sos_platform.ml_isolation_forest import train_isolation_forest
from sos_platform.ml_outputs import ISOLATION_FOREST_OUTPUT


def _enumerated(model, row, reference):
    """기준에서 출발해 특성 집합을 row의 값으로 바꾼 모든 입력의 log2(점수)로 계산한 Shapley 값."""
    size = len(row)
    subsets = [frozenset(chosen) for count in range(size + 1) for chosen in combinations(range(size), count)]
    inputs = np.array([[row[i] if i in chosen else reference[i] for i in range(size)] for chosen in subsets])
    score = dict(zip(subsets, np.log2(model.score_anomalies(inputs)), strict=True))
    return [sum(math.factorial(len(chosen)) * math.factorial(size - len(chosen) - 1) / math.factorial(size)
                * (score[chosen | {index}] - score[chosen]) for chosen in subsets if index not in chosen)
            for index in range(size)]


@pytest.mark.parametrize(("log_scale", "config"), [
    (False, IsolationForestConfig(n_estimators=20, random_state=3)),
    (True, IsolationForestConfig(n_estimators=12, max_samples=40, max_features=0.6, random_state=5)),
])
def test_contributions_equal_enumerated_shapley_values(log_scale, config):
    rng = np.random.default_rng(11)
    training = rng.lognormal(sigma=1.5, size=(90, 6))
    model = train_isolation_forest(training, config, log_scale=log_scale)
    reference, rows = training[0], np.vstack([training[1:4] * 6, training[4]])
    rows[1, 2] = reference[2]
    for row, result in zip(rows, model.reference_contributions(rows, reference), strict=True):
        assert result["scale"] == "log2_score"
        assert result["features"] == pytest.approx(_enumerated(model, row, reference), abs=1e-12)
        # 기준과 기여도의 합은 실제 점수를 그대로 만든다.
        assert 2 ** (result["baseline"] + sum(result["features"])) == pytest.approx(
            model.score_anomalies([row])[0], abs=1e-12)
    assert model.reference_contributions(rows, reference)[1]["features"][2] == 0.0
    assert model.reference_contributions([reference], reference)[0]["features"] == [0.0] * 6


def test_contributions_need_a_reference_and_follow_missing_value_preprocessing():
    from dataclasses import replace

    from sos_platform.ml_if_preprocessing import FittedIFMedianImputer

    training = np.random.default_rng(2).normal(size=(60, 3))
    model = replace(train_isolation_forest(training, IsolationForestConfig(n_estimators=10, random_state=1)),
                    preprocessing=FittedIFMedianImputer(("a", "b", "c"), (0.1, 0.2, 0.3)))
    assert observation_contributions(model, ISOLATION_FOREST_OUTPUT, [[1.0, 2.0, 3.0]]) == [None]
    # JSON의 null은 학습 중앙값과 같은 입력이므로 기준이 중앙값이면 기여도가 없다.
    missing, filled = observation_contributions(
        model, ISOLATION_FOREST_OUTPUT, [[None, 2.0, 3.0], [0.1, 2.0, 3.0]], [0.1, None, 0.3])
    assert missing == filled
    assert missing["features"][0] == 0.0 and missing["features"][1] != 0.0
