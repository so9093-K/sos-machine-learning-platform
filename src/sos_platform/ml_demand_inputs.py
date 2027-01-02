"""전력수요 모델의 날씨·달력 입력과 최근 실제 수요. 학습 기록과 앞으로의 예보를 같은 규칙으로 만든다.

날씨는 Open-Meteo(CC BY 4.0), 최근 수요는 한국전력거래소 전력수급현황(이용허락범위 제한 없음), 공휴일은 `holidays` 패키지를 쓴다. 공휴일은 학습 데이터 준비와 Dagster의 전망
작업에만 필요하므로 제품 의존성이 아닌 `dagster` 의존성 그룹에 둔다.
"""

import json
import time
from collections.abc import Callable
from datetime import date, timedelta
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

import polars as pl

from .ml_demand import DEMAND_DTYPES, DEMAND_FEATURES

DEMAND_TOPIC = "power_demand"
# 모델 입력의 시각·요일·날짜 기준.
DEMAND_TIMEZONE = "Asia/Seoul"
WEATHER_HISTORY_API = "https://archive-api.open-meteo.com/v1/archive"
WEATHER_FORECAST_API = "https://api.open-meteo.com/v1/forecast"
WEATHER_FORECAST_SOURCE = "Open-Meteo 일기예보"
# 5분마다 기록한 전국 수요(MW). 최근 1년을 인증 없이 내려받는다.
RECENT_DEMAND_CSV = "https://openapi.kpx.or.kr/downloadSukubCSV.do"
RECENT_DEMAND_SOURCE = "한국전력거래소 실제 수요"
SAMPLES_PER_HOUR = 12
# 전국 수요를 대표하도록 전력 사용이 큰 여섯 도시의 값을 평균한다.
CITIES = {
    "서울": (37.57, 126.98), "인천": (37.46, 126.71), "대전": (36.35, 127.38),
    "대구": (35.87, 128.60), "부산": (35.18, 129.08), "광주": (35.16, 126.85),
}
WEATHER = {
    "temperature": "temperature_2m", "humidity": "relative_humidity_2m",
    "solar_radiation": "shortwave_radiation", "precipitation": "precipitation",
}
TIME_METADATA = {
    "label": "관측 시각", "temporal_semantics": "source_clock",
    "description": "한국 표준시의 한 시간 구간 시작 시각. 시간순 조회를 위해 +00:00 표기 관례 사용.",
}
RATE_LIMIT_WAIT_SECONDS = 65


def read_url(open_url: Callable, url: str | Request, attempts: int = 4) -> bytes:
    """분당 호출 한도에 걸리면 한도가 풀릴 때까지 기다려 다시 요청한다."""
    for attempt in range(attempts):
        try:
            with open_url(url, timeout=120) as response:
                return response.read()
        except HTTPError as exc:
            if exc.code != 429 or attempt == attempts - 1:
                raise
            time.sleep(RATE_LIMIT_WAIT_SECONDS)
    raise AssertionError("unreachable")


def weather_hours(api: str, start: date, end: date, open_url: Callable = urlopen) -> pl.DataFrame:
    """여섯 도시의 평균 날씨. 한 시간 구간의 날씨는 그 구간이 끝나는 시각의 값을 쓴다.

    Args:
        api: 지난 날씨(`WEATHER_HISTORY_API`) 또는 예보(`WEATHER_FORECAST_API`).
        start: 첫 날짜(한국 표준시). 24시간 평균 기온을 위해 하루 전부터 읽는다.
        end: 마지막 날짜. 마지막 시간 구간이 끝나는 다음 날 0시까지 읽는다.
    """
    cities = []
    for latitude, longitude in CITIES.values():
        hours = json.loads(read_url(open_url, api + "?" + urlencode({
            "latitude": latitude, "longitude": longitude, "timezone": DEMAND_TIMEZONE,
            "start_date": (start - timedelta(days=1)).isoformat(), "end_date": (end + timedelta(days=1)).isoformat(),
            "hourly": ",".join(WEATHER.values()),
        })))["hourly"]
        cities.append(pl.DataFrame(
            {"at": hours["time"], **{name: hours[source] for name, source in WEATHER.items()}},
            schema={"at": pl.String, **{name: pl.Float64 for name in WEATHER}},
        ).drop_nulls())
    return (
        pl.concat(cities).with_columns(pl.col("at").str.to_datetime("%Y-%m-%dT%H:%M"))
        # 한 도시라도 값이 없는 시각은 평균의 의미가 달라져 제외한다.
        .group_by("at").agg(pl.len().alias("cities"), pl.col(list(WEATHER)).mean())
        .filter(pl.col("cities") == len(CITIES)).drop("cities").sort("at")
        .with_columns(temperature_24h=pl.col("temperature").rolling_mean(24))
        .with_columns(pl.col("at") - pl.duration(hours=1))
        .select(pl.col("at").dt.date().alias("day"), pl.col("at").dt.hour().cast(pl.Int64).alias("hour"),
                pl.exclude("at"))
    )


def recent_demand(start: date, end: date, open_url: Callable = urlopen) -> pl.DataFrame:
    """시간별 평균 수요. 한 시간 평균 MW는 학습한 시간별 수요(MWh)와 같은 값이다.

    Args:
        start: 첫 날짜(한국 표준시).
        end: 마지막 날짜. 오늘이면 지금까지의 기록만 반환한다.

    Returns:
        `day`, `hour`, `demand` 컬럼. 5분 기록이 두 개 넘게 빠진 시간은 진행 중이거나 평균이
        치우칠 수 있어 제외한다.

    Raises:
        ValueError: 응답이 예상한 형식의 수요 기록이 아니다.
    """
    body = urlencode({"startDate": start.isoformat(), "endDate": end.isoformat()}).encode()
    header, *lines = read_url(open_url, Request(RECENT_DEMAND_CSV, data=body)).decode("cp949").split()
    columns = header.split(",")
    try:
        at, load = columns.index("기준일시"), columns.index("현재수요(MW)")
        rows = [(cells[at], float(cells[load])) for cells in (line.split(",") for line in lines)]
    except (ValueError, IndexError) as exc:
        raise ValueError("전력수급현황의 형식이 다릅니다.") from exc
    return (
        pl.DataFrame(rows, schema={"at": pl.String, "demand": pl.Float64}, orient="row")
        .with_columns(pl.col("at").str.to_datetime("%Y%m%d%H%M%S"))
        .group_by(pl.col("at").dt.date().alias("day"), pl.col("at").dt.hour().cast(pl.Int64).alias("hour"))
        .agg(pl.len().alias("samples"), pl.col("demand").mean())
        .filter(pl.col("samples") >= SAMPLES_PER_HOUR - 2).drop("samples").sort("day", "hour")
    )


def calendar_days(start: date, end: date) -> pl.DataFrame:
    """날짜별 요일·공휴일 입력. 설·추석 연휴는 다른 공휴일보다 수요가 더 내려가 따로 구분한다."""
    import holidays

    names = holidays.country_holidays("KR", years=range(start.year - 1, end.year + 2), language="ko")
    days = [start + timedelta(days=index) for index in range((end - start).days + 1)]

    def kind(day: date) -> int:
        name = names.get(day, "")
        if "설날" in name or "추석" in name:
            return 2
        return int(bool(name) or (day.month, day.day) == (5, 1))

    def off(day: date) -> int:
        return int(day.weekday() >= 5 or kind(day) > 0)

    return pl.DataFrame({
        "day": days, "weekday": [day.weekday() for day in days], "holiday_kind": [kind(day) for day in days],
        "day_after_off": [off(day - timedelta(days=1)) for day in days],
        "day_before_off": [off(day + timedelta(days=1)) for day in days],
        "day_of_year": [day.timetuple().tm_yday for day in days],
    })


def demand_inputs(calendar: pl.DataFrame, weather: pl.DataFrame) -> pl.DataFrame:
    """날짜마다 24시간의 전국 수요 입력. 컬럼은 `ts`와 모델 입력 순서의 Feature다.

    Raises:
        ValueError: 날씨가 빠지거나 겹친 시간이 있다.
    """
    frame = (
        calendar.join(weather, on="day", how="left").with_columns(region=pl.lit(0))
        .with_columns(pl.col(name).cast(getattr(pl, dtype)) for name, dtype in zip(DEMAND_FEATURES, DEMAND_DTYPES, strict=True))
        .with_columns((pl.col("day").cast(pl.Datetime("us", "UTC")) + pl.duration(hours=pl.col("hour"))).alias("ts"))
        .select("ts", *DEMAND_FEATURES).sort("ts")
    )
    if frame.height != calendar.height * 24 or frame["ts"].n_unique() != frame.height or sum(frame.null_count().row(0)):
        raise ValueError("날씨에 빠지거나 겹친 시간이 있습니다.")
    return frame
