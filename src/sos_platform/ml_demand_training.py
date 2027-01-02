"""전력수요 모델의 학습과 이후 기간 평가. 전국 수요와 지역별 수요의 비율을 따로 학습한다."""

from datetime import date

import numpy as np
import polars as pl
from sklearn.ensemble import HistGradientBoostingRegressor
from sklearn.linear_model import Ridge

from .ml_demand import (
    DEMAND_CONTRIBUTION_GROUPS,
    DEMAND_DTYPES,
    DEMAND_FEATURES,
    DEMAND_INPUT_RANGES,
    DEMAND_REGIONS,
    REGION_LABELS,
    checked_matrix,
    hourly_design,
    hourly_prediction,
    national_inputs,
    region_shares,
)
from .ml_regression_runtime import ValuePredictor

DEMAND_TARGET = "demand"
DEMAND_TARGET_RECORD = {"label": "전력수요", "unit": "MWh"}
DEMAND_TIME = "ts"
DEMAND_PARAMS = {
    "ridge_alpha": 5.0, "half_life_years": 1.0, "max_iter": 400, "learning_rate": 0.05,
    "max_leaf_nodes": 31, "min_samples_leaf": 40, "l2_regularization": 1.0, "random_state": 0,
}


def demand_regression_record() -> dict:
    """판본에 남기는 예측 대상·입력 범위·예측 설명의 기준."""
    return {"target": DEMAND_TARGET_RECORD, "input_ranges": DEMAND_INPUT_RANGES, "input_labels": {"region": REGION_LABELS},
            "contribution_groups": DEMAND_CONTRIBUTION_GROUPS}


def _fit_hourly(matrix: np.ndarray, target: np.ndarray, weights: np.ndarray) -> list[Ridge]:
    """0시부터 23시까지 시간대마다 하나씩 맞춘 선형식."""
    design, hours = hourly_design(matrix), matrix[:, DEMAND_FEATURES.index("hour")].astype(int)
    hourly = []
    for hour in range(24):
        rows = hours == hour
        if not rows.any():
            raise ValueError("Demand training requires every hour of the day")
        hourly.append(Ridge(alpha=DEMAND_PARAMS["ridge_alpha"]).fit(
            design[rows], target[rows], sample_weight=weights[rows]))
    return hourly


def _weights(age_years: np.ndarray) -> np.ndarray:
    return 0.5 ** (age_years / DEMAND_PARAMS["half_life_years"])


def fit_demand(matrix: np.ndarray, target: np.ndarray, age_years: np.ndarray) -> dict:
    """전국 수요의 시간대별 선형식을 먼저 맞추고 남은 오차를 트리로 학습한다.

    Args:
        matrix: shape=(N, 12) 입력.
        target: shape=(N,) 한 시간 전국 전력수요(MWh).
        age_years: shape=(N,) 학습 종료 시점에서 거슬러 센 햇수. 전력수요의 수준이 해마다 달라 최근 기록에
            더 큰 가중치를 준다.
    """
    matrix, weights = checked_matrix(matrix), _weights(age_years)
    hourly = _fit_hourly(matrix, target, weights)
    residual = HistGradientBoostingRegressor(**{
        name: DEMAND_PARAMS[name] for name in
        ("max_iter", "learning_rate", "max_leaf_nodes", "min_samples_leaf", "l2_regularization", "random_state")
    }).fit(national_inputs(matrix), target - hourly_prediction(hourly, matrix), sample_weight=weights)
    return {"hourly": hourly, "residual": residual}


def _recorded_shares(frame: pl.DataFrame) -> np.ndarray:
    """기록한 지역별 사용량의 비중. shape=(N, 지역 수)이며 행의 합은 1이다."""
    usage = frame.select(DEMAND_REGIONS).to_numpy()
    return usage / usage.sum(axis=1, keepdims=True)


def _fit_regions(frame: pl.DataFrame) -> list[Ridge]:
    """지역별 비중으로 나눈 전국 수요의 시간대별 선형식. 시간대마다 모든 지역을 함께 예측한다."""
    years = frame[DEMAND_TIME].dt.year()
    return _fit_hourly(checked_matrix(frame.select(DEMAND_FEATURES).to_numpy()),
                       _recorded_shares(frame) * frame.select(DEMAND_TARGET).to_numpy(),
                       _weights((years.max() - years).cast(pl.Float64).to_numpy()))


def _share_errors(frame: pl.DataFrame) -> dict:
    """마지막 해를 뺀 기록으로 학습해 마지막 해의 지역별 비중과 비교한 평균 절대 백분율 오차."""
    last = frame[DEMAND_TIME].dt.year() == frame[DEMAND_TIME].dt.year().max()
    train, test = frame.filter(~last), frame.filter(last)
    if not train.height:
        raise ValueError("Regional demand data must cover at least two years")
    errors = np.abs(region_shares(_fit_regions(train), test.select(DEMAND_FEATURES).to_numpy()) / _recorded_shares(test) - 1)
    return {"rows": test.height, "year": test[DEMAND_TIME].dt.year().max(),
            "mean_absolute_percentage_error": float(errors.mean()),
            "by_region": dict(zip(DEMAND_REGIONS, errors.mean(axis=0).tolist(), strict=True))}


def error_summary(actual: np.ndarray, predicted: np.ndarray) -> dict:
    """실제값과 예측값의 평균 절대 오차와 평균 절대 백분율 오차."""
    if len(actual) != len(predicted) or not len(actual) or not (actual > 0).all():
        raise ValueError("Demand evaluation requires positive actual values")
    errors = np.abs(predicted - actual)
    return {"rows": len(actual), "mean_absolute_error": float(errors.mean()),
            "mean_absolute_percentage_error": float((errors / actual).mean())}


def _fit_until(frame: pl.DataFrame, year: int) -> dict:
    """`year`년부터 쓸 모델을 학습한다. 기록의 가중치는 `year`에서 거슬러 센 햇수로 정한다."""
    age = (year - frame[DEMAND_TIME].dt.year()).cast(pl.Float64).to_numpy()
    return fit_demand(frame.select(DEMAND_FEATURES).to_numpy(), frame[DEMAND_TARGET].to_numpy(), age)


def train_demand(frame: pl.DataFrame, regions: pl.DataFrame, *, evaluation_start: date,
                 refit: bool = False) -> tuple[dict, dict]:
    """`evaluation_start` 이전 기록으로 학습하고 그 이후 기록으로 평가한다.

    지역별 기록은 전국 합계보다 적고 공개가 늦다. 사용량의 크기 대신 비중만 써서 전국 수요를 나눈다.

    Args:
        frame: `ts`, 모델 입력, 전국 수요 `demand`.
        regions: `ts`와 `DEMAND_REGIONS`의 지역별 사용량. 입력은 `frame`의 같은 시각에서 가져온다.
        refit: 평가를 마친 뒤 평가 기간까지 넣어 다시 학습한 모델을 반환한다. 평가 오차는 다시 학습하기 전의 값이다.

    Raises:
        ValueError: 필수 컬럼·자료형·결측 조건이 다르거나 어느 한 기간에 기록이 없다.
    """
    expected = dict(zip(DEMAND_FEATURES, DEMAND_DTYPES, strict=True))
    if any(str(frame.schema.get(name)) != dtype for name, dtype in expected.items()) \
            or DEMAND_TARGET not in frame.columns or DEMAND_TIME not in frame.columns:
        raise ValueError("Demand data columns or dtypes are invalid")
    if frame.select(pl.any_horizontal(pl.all().is_null()).any()).item():
        raise ValueError("Demand data must not contain missing values")
    usage = regions.select(DEMAND_TIME, *DEMAND_REGIONS) if set(DEMAND_REGIONS) <= set(regions.columns) else None
    if usage is None or usage[DEMAND_TIME].n_unique() != usage.height or not usage.select(
            pl.all_horizontal((pl.col(DEMAND_REGIONS) > 0).fill_null(False)).all()).item():
        raise ValueError("Regional demand data must have one positive value per hour and region")
    days = frame[DEMAND_TIME].dt.date()
    train, test = frame.filter(days < evaluation_start), frame.filter(days >= evaluation_start)
    if not train.height or not test.height:
        raise ValueError("Demand data must cover both training and evaluation periods")
    shared = train.join(usage, on=DEMAND_TIME)
    estimator = _fit_until(train, evaluation_start.year) | {"regional": _fit_regions(shared)}
    model = ValuePredictor(estimator, demand_regression_record())
    predicted = model.predict_values(test.select(DEMAND_FEATURES).to_numpy())
    report = {
        "rows": {"train": train.height, "test": test.height},
        "periods": {name: [part[DEMAND_TIME].min().date().isoformat(), part[DEMAND_TIME].max().date().isoformat()]
                    for name, part in (("train", train), ("test", test))},
        "test": error_summary(test[DEMAND_TARGET].to_numpy(), predicted),
        "region_shares": _share_errors(shared),
    }
    if refit:
        estimator = _fit_until(frame, test[DEMAND_TIME].max().year + 1) | {"regional": _fit_regions(frame.join(usage, on=DEMAND_TIME))}
        report["rows"]["refit"] = frame.height
        report["periods"]["refit"] = [report["periods"]["train"][0], report["periods"]["test"][1]]
    return estimator, report
