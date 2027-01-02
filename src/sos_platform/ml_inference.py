"""신뢰된 모델 어댑터로 관측값 점수를 계산한다.

기록형 Playground Job과 온라인 추론(Ray Serve)이 같은 계산을 쓴다. 출력의 의미는 ml_outputs,
모델 복원·검증은 ml_runtime, 입력 서명 검증과 정렬은 ml_input이 맡는다.
"""

import math
from collections.abc import Sequence
from typing import Protocol

import numpy as np


class AnomalyScorer(Protocol):
    """관측별 이상 점수를 계산하는 현재 실행 경계. 학습·직렬화 구현은 포함하지 않는다."""

    def score_anomalies(self, features: object) -> Sequence[float]: ...


def _numeric_rows(rows: Sequence[Sequence[float | None]]) -> np.ndarray:
    """JSON으로 받은 입력 행. None은 결측 NaN이다."""
    return np.array([[math.nan if value is None else value for value in row] for row in rows], dtype=np.float64)


def score_observations(adapter: AnomalyScorer, rows: Sequence[Sequence[float | None]]) -> list[float]:
    """정렬된 입력 행의 이상 점수를 계산한다. None은 결측으로 학습 기준 전처리를 따른다.

    Raises:
        ValueError: 계산된 점수가 유한하지 않은 경우.
    """
    scores = [float(score) for score in adapter.score_anomalies(_numeric_rows(rows))]
    if not all(math.isfinite(score) for score in scores):
        raise ValueError("Anomaly score is not finite")
    return scores


def predict_observations(adapter, contract, rows) -> list[dict]:
    """출력 계약에 맞는 실제 관측 결과. Worker와 Serve가 공유한다."""
    from .ml_outputs import (
        ANOMALY_SCORE_V1,
        BINARY_CLASSIFICATION_V1,
        VALUE_PREDICTION_V1,
        output_records,
    )

    if contract.output_type == ANOMALY_SCORE_V1:
        return output_records(contract, score_observations(adapter, rows))
    if contract.output_type in {BINARY_CLASSIFICATION_V1, VALUE_PREDICTION_V1}:
        return adapter.predict_records(rows)
    raise ValueError("Unsupported model output")


def observation_contributions(adapter, contract, rows, reference=None) -> list[dict | None]:
    """입력이 모델 점수에 준 기여도. 이 계산을 지원하지 않는 관측은 None이다.

    문자열 분류는 모델의 기본값을, 값 예측은 판본에 기록한 기준 조건을, Isolation Forest는 reference 행을
    기준으로 한다.
    """
    from .ml_outputs import BINARY_CLASSIFICATION_V1, ISOLATION_FOREST_OUTPUT, VALUE_PREDICTION_V1

    if contract.output_type == BINARY_CLASSIFICATION_V1:
        return [adapter.input_contributions(row) for row in rows]
    if contract.output_type == VALUE_PREDICTION_V1:
        return adapter.value_contributions(rows)
    if contract == ISOLATION_FOREST_OUTPUT and reference is not None:
        return adapter.reference_contributions(_numeric_rows(rows), _numeric_rows([reference])[0])
    return [None] * len(rows)
