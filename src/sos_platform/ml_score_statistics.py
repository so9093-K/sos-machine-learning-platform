"""관측 점수의 방향·임계값·평가 의미를 정의하는 순수 로직.

프레임워크의 점수 공간을 플랫폼의 의사결정과 혼동하지 않는다.
학습 모델·저장소·HTTP·MLflow에 의존하지 않는 계약만 포함한다.
"""

import math

from .ml_outputs import ISOLATION_FOREST_OUTPUT, VALUE_PREDICTION_OUTPUT


def histogram_edges(low: float, high: float, *, bins: int = 32) -> list[float]:
    """실제 점수 범위의 고정 폭 구간을 결정한다. 동일 점수일 때는 표시 폭만 부여한다."""
    if not isinstance(bins, int) or isinstance(bins, bool) or not 1 <= bins <= 128:
        raise ValueError("Histogram bin count is invalid")
    if not math.isfinite(low) or not math.isfinite(high) or low > high:
        raise ValueError("Histogram score bounds are invalid")
    if low == high:
        half_width = max(abs(low) * 0.01, 1e-6)
        left, right = low - half_width, high + half_width
    else:
        left, right = low, high
    step = (right - left) / bins
    if not math.isfinite(step) or step <= 0:
        raise ValueError("Histogram score range is invalid")
    edges = [left + step * i for i in range(bins)] + [right]
    if any(previous >= following for previous, following in zip(edges, edges[1:])):
        # 근접한 float 점수 두 값의 차이가 32개 구간보다 작으면 엣지가
        # 같은 float로 반올림된다. 구간만 확장해 중복 경계를 없앤다.
        min_span = 2 * bins * max(math.ulp(low), math.ulp(high))
        expanded = (min_span - (high - low)) / 2
        left, right = low - expanded, high + expanded
        step = (right - left) / bins
        edges = [left + step * i for i in range(bins)] + [right]
        if not all(math.isfinite(edge) for edge in edges) or any(
            previous >= following for previous, following in zip(edges, edges[1:])
        ):
            raise ValueError("Histogram score range cannot be represented accurately")
    return edges


def checked_alert_fraction(alert_fraction: object) -> float:
    if isinstance(alert_fraction, bool) or not isinstance(alert_fraction, (int, float)):
        raise ValueError("Alert fraction must be numeric")
    if not math.isfinite(alert_fraction) or not 0 < alert_fraction < 1:
        raise ValueError("Alert fraction must be between 0 and 1")
    return float(alert_fraction)


def quantile_position(count: int, alert_fraction: float) -> tuple[int, int, float]:
    """오름차순 점수에서 임계값을 보간할 두 순위와 보간 위치."""
    position = (count - 1) * (1 - checked_alert_fraction(alert_fraction))
    return math.floor(position), math.ceil(position), position


def interpolate_threshold(lower_value: float, upper_value: float, lower: int, position: float) -> float:
    return lower_value + (upper_value - lower_value) * (position - lower)


def checked_threshold(threshold: object) -> float | None:
    if threshold is None:
        return None
    if isinstance(threshold, bool) or not isinstance(threshold, (int, float)):
        raise ValueError("Threshold must be numeric")
    if not math.isfinite(threshold):
        raise ValueError("Threshold must be finite")
    return float(threshold)


def score_statistics(
    *,
    count: int,
    score_min: float,
    score_max: float,
    score_mean: float,
    direction: str = ISOLATION_FOREST_OUTPUT.score_direction,
    threshold: float | None = None,
    predicted: int | None = None,
    confusion: tuple[int, int, int, int] | None = None,
) -> dict:
    """점수 파일의 집계에서 판정·평가 결과를 만든다.

    Args:
        count: 점수 수.
        score_min / score_max / score_mean: 점수 분포. 평균은 정확 합(fsum)으로 계산한다.
        direction: 실제 판본의 점수 방향.
        threshold: 판정 임계값(점수 >= 임계값이면 이상). 없으면 판정하지 않는다.
        predicted: 임계값 이상인 점수 수.
        confusion: 레이블이 있을 때 (tp, fp, tn, fn).
    """
    result: dict = {
        "score_direction": direction,
        "score_count": count,
        "score_min": score_min,
        "score_max": score_max,
        "score_mean": score_mean,
        "threshold": None,
        ("predicted_anomalies" if direction == ISOLATION_FOREST_OUTPUT.score_direction else "predicted_positive"): None,
        "alert_rate": None,
        "evaluation_kind": "unlabeled",
    }
    if direction == VALUE_PREDICTION_OUTPUT.score_direction:
        # 예측값에는 임계값으로 나누는 판정이 없다.
        if threshold is not None or confusion is not None:
            raise ValueError("Value predictions do not support decision thresholds")
        return {name: result[name] for name in
                ("score_direction", "score_count", "score_min", "score_max", "score_mean")}
    if threshold is not None:
        result.update(
            threshold=float(threshold),
            **{("predicted_anomalies" if direction == ISOLATION_FOREST_OUTPUT.score_direction else "predicted_positive"): predicted},
            alert_rate=predicted / count,
        )
    if confusion is None:
        return result
    tp, fp, tn, fn = confusion
    precision = tp / (tp + fp) if tp + fp else None
    recall = tp / (tp + fn) if tp + fn else None
    if precision is None or recall is None:
        f1 = None
    else:
        f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
    result.update(
        evaluation_kind="labeled",
        true_positives=tp,
        false_positives=fp,
        true_negatives=tn,
        false_negatives=fn,
        precision=precision,
        recall=recall,
        f1=f1,
    )
    return result
