"""값 예측 모델의 저장·복원, 예측 설명의 합, 예측 오차 계산의 정확성."""

from datetime import date, datetime, timedelta

import numpy as np
import polars as pl
import pyarrow as pa
import pyarrow.parquet as pq
import pytest

from sos_platform.ml_demand import DEMAND_DTYPES, DEMAND_FEATURES, DEMAND_REGIONS
from sos_platform.ml_demand_training import DEMAND_PARAMS, demand_regression_record, train_demand
from sos_platform.ml_model_package import (
    ESTIMATOR_FILE,
    MANIFEST_FILE,
    package_demand_model,
    read_manifest,
    restore_package,
)
from sos_platform.score_files import value_errors


def _records() -> pl.DataFrame:
    """2023년 9월부터 2024년 2월까지의 시간별 가상 기록. 기온과 휴일에 따라 수요가 달라진다."""
    rng = np.random.default_rng(4)
    times = [datetime(2023, 9, 1) + timedelta(hours=index) for index in range(24 * 180)]
    hour, weekday = np.array([item.hour for item in times]), np.array([item.weekday() for item in times])
    temperature = rng.uniform(-10, 35, len(times))
    off = (weekday >= 5).astype(int)
    columns = {
        "hour": hour, "weekday": weekday, "holiday_kind": rng.integers(0, 3, len(times)),
        "day_after_off": np.roll(off, 24), "day_before_off": np.roll(off, -24),
        "temperature": temperature, "temperature_24h": temperature + rng.normal(size=len(times)),
        "humidity": rng.uniform(20, 95, len(times)), "solar_radiation": rng.uniform(0, 900, len(times)),
        "precipitation": rng.exponential(.2, len(times)),
        "day_of_year": np.array([item.timetuple().tm_yday for item in times]),
        "region": np.zeros(len(times), dtype=int),
    }
    demand = 50_000 + 600 * np.abs(temperature - 18) - 9_000 * off - 4_000 * columns["holiday_kind"] + 500 * hour
    return pl.DataFrame({"ts": times, **columns, "demand": demand + rng.normal(0, 300, len(times))},
                        schema_overrides=dict(zip(DEMAND_FEATURES, map(pl.__dict__.get, DEMAND_DTYPES), strict=True)))


def _regions(frame: pl.DataFrame) -> pl.DataFrame:
    """지역마다 크기와 기온 반응이 다른 가상 사용량."""
    return frame.select("ts", *[
        (100.0 * (index + 1) + (index % 3) * (pl.col("temperature") - 18).abs()).alias(name)
        for index, name in enumerate(DEMAND_REGIONS)
    ])


def test_restored_model_keeps_predictions_and_contributions_add_up(tmp_path):
    from sos_platform.ml_regression_runtime import ValuePredictor

    frame = _records()
    estimator, report = train_demand(frame, _regions(frame), evaluation_start=date(2024, 1, 15))
    record = demand_regression_record()
    files = package_demand_model(estimator, params=DEMAND_PARAMS, regression=record)
    (tmp_path / ESTIMATOR_FILE).write_bytes(files[ESTIMATOR_FILE])
    restored = restore_package(read_manifest(files[MANIFEST_FILE]), tmp_path / ESTIMATOR_FILE)

    later = frame.filter(pl.col("ts") >= datetime(2024, 1, 15))
    rows = later.select(DEMAND_FEATURES).to_numpy()
    predicted = restored.predict_values(rows)
    np.testing.assert_array_equal(predicted, ValuePredictor(estimator, record).predict_values(rows))
    assert report["test"]["mean_absolute_error"] == pytest.approx(np.abs(predicted - later["demand"].to_numpy()).mean())
    for value, item in zip(predicted[:48], restored.value_contributions(rows[:48]), strict=True):
        assert item["baseline"] + sum(group["contribution"] for group in item["groups"]) == pytest.approx(value, abs=1e-6)

    # 지역별 예측을 모두 더하면 전국 예측이다.
    region, parts = DEMAND_FEATURES.index("region"), []
    for code in range(1, len(DEMAND_REGIONS) + 1):
        rows[:, region] = code
        parts.append(restored.predict_values(rows))
    np.testing.assert_allclose(np.sum(parts, axis=0), predicted, rtol=1e-9)
    assert parts[0][0] < parts[-1][0]


def test_value_errors_match_every_recorded_row(tmp_path):
    actual, predicted = np.array([100.0, 200.0, 400.0]), np.array([110.0, 190.0, 300.0])
    path = tmp_path / "scores.parquet"
    pq.write_table(pa.table({"predicted_value": predicted, "actual_value": actual}), path, row_group_size=2)
    assert value_errors(path) == {"mean_absolute_error": pytest.approx(40.0),
                                  "mean_absolute_percentage_error": pytest.approx((.1 + .05 + .25) / 3)}
    # 실제값 0이 있으면 백분율 오차는 정의하지 않는다.
    pq.write_table(pa.table({"predicted_value": predicted, "actual_value": [0.0, 200.0, 400.0]}), path, row_group_size=2)
    assert value_errors(path)["mean_absolute_percentage_error"] is None


def test_forecast_hours_follow_the_interval_end_and_the_previous_day():
    import io
    import json

    from sos_platform.ml_demand_inputs import CITIES, WEATHER_FORECAST_API, weather_hours

    times = [datetime(2026, 1, 9) + timedelta(hours=index) for index in range(24 * 3)]
    asked = []

    def open_url(url, timeout):
        # 도시마다 다른 기온. 시각이 1시간 지날 때 1℃씩 오른다.
        shift = len(asked)
        asked.append(url)
        hours = {name: [index + shift for index in range(len(times))] for name in
                 ("temperature_2m", "relative_humidity_2m", "shortwave_radiation", "precipitation")}
        return io.BytesIO(json.dumps({"hourly": {"time": [f"{item:%Y-%m-%dT%H:%M}" for item in times], **hours}}).encode())

    weather = weather_hours(WEATHER_FORECAST_API, date(2026, 1, 10), date(2026, 1, 10), open_url)
    day = weather.filter(pl.col("day") == date(2026, 1, 10))
    mean_shift = sum(range(len(CITIES))) / len(CITIES)
    assert len(asked) == len(CITIES) and "start_date=2026-01-09&end_date=2026-01-11" in asked[0]
    assert day["hour"].to_list() == list(range(24))
    # 0~1시 구간은 1시의 값이며, 24시간 평균은 전날 2시부터 그 시각까지다.
    assert day["temperature"][0] == pytest.approx(25 + mean_shift)
    assert day["temperature_24h"][0] == pytest.approx(sum(range(2, 26)) / 24 + mean_shift)
