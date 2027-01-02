"""전력수요 모델의 입력 특성과 시간대별 선형식의 입력 행렬.

한 행은 한 시간의 전력수요를 정하는 달력·날씨 조건과 수요를 구할 지역이다. 과거 수요는 입력으로 쓰지 않으므로
기온이나 휴일을 바꾼 하루를 그대로 계산할 수 있다. 시각은 한국 표준시이며 hour는 그 한 시간의 시작 시각이다.
"""

import numpy as np

DEMAND_PREPROCESSING = "calendar_weather_region_v1"
# 지역 입력의 1번부터 차례로 놓은 이름. 0은 전국이다. 한국전력 지역본부의 관할이 시·도 경계를 넘는 곳은
# 경계가 맞도록 묶는다(예: 인천본부는 부천·김포·시흥을, 부산울산본부는 김해·양산을 맡는다).
DEMAND_REGIONS = ("서울", "인천·경기", "강원", "충북", "대전·세종·충남", "전북", "광주·전남", "대구·경북", "부산·울산·경남", "제주")
REGION_LABELS = ["전국", *DEMAND_REGIONS]

_CALENDAR = "달력"
_WEATHER = "날씨"
DEMAND_INPUTS = {
    "hour": {"label": "시각", "unit": "시", "display_group": _CALENDAR, "description": "한 시간 구간의 시작 시각(한국 표준시, 0~23)"},
    "weekday": {"label": "요일", "display_group": _CALENDAR, "description": "월요일 0부터 일요일 6까지"},
    "holiday_kind": {"label": "공휴일 구분", "display_group": _CALENDAR,
                     "description": "0 공휴일 아님, 1 공휴일·근로자의 날, 2 설·추석 연휴"},
    "day_after_off": {"label": "전날 휴일", "display_group": _CALENDAR, "value_kind": "binary",
                      "description": "전날이 주말이나 공휴일이면 1"},
    "day_before_off": {"label": "다음 날 휴일", "display_group": _CALENDAR, "value_kind": "binary",
                       "description": "다음 날이 주말이나 공휴일이면 1"},
    "temperature": {"label": "기온", "unit": "°C", "display_group": _WEATHER, "description": "여섯 도시의 평균 기온"},
    "temperature_24h": {"label": "24시간 평균 기온", "unit": "°C", "display_group": _WEATHER,
                        "description": "해당 시각까지 24시간의 평균 기온"},
    "humidity": {"label": "습도", "unit": "%", "display_group": _WEATHER, "description": "여섯 도시의 평균 상대습도"},
    "solar_radiation": {"label": "일사량", "unit": "W/m²", "display_group": _WEATHER,
                        "description": "여섯 도시의 평균 수평면 일사량"},
    "precipitation": {"label": "강수량", "unit": "mm", "display_group": _WEATHER, "description": "여섯 도시의 평균 강수량"},
    "day_of_year": {"label": "연중 날짜", "display_group": _CALENDAR, "description": "1월 1일을 1로 센 날짜"},
    "region": {"label": "지역", "display_group": "지역",
               "description": ", ".join(f"{code} {name}" for code, name in enumerate(REGION_LABELS))},
}
DEMAND_FEATURES = tuple(DEMAND_INPUTS)
DEMAND_DTYPES = tuple(
    "Float64" if DEMAND_INPUTS[name]["display_group"] == _WEATHER else "Int64" for name in DEMAND_FEATURES
)
# 정해진 값만 뜻이 있는 입력의 허용 범위. 날씨는 학습에서 보지 못한 값도 계산한다.
DEMAND_INPUT_RANGES = {
    "hour": [0, 23], "weekday": [0, 6], "holiday_kind": [0, 2],
    "day_after_off": [0, 1], "day_before_off": [0, 1], "day_of_year": [1, 366],
    "region": [0, len(DEMAND_REGIONS)],
}
# 예측 설명의 기준. 냉난방이 거의 없는 기온의 평일(수요일)과 비교한다.
DEMAND_CONTRIBUTION_GROUPS = [
    {"label": "기온", "reference": {"temperature": 18.0, "temperature_24h": 18.0}},
    {"label": "요일·휴일", "reference": {"weekday": 2, "holiday_kind": 0, "day_after_off": 0, "day_before_off": 0}},
]

# 냉방·난방 수요가 시작되고 가팔라지는 기온. 구간마다 다른 기울기를 학습한다.
_COOLING = (18.0, 22.0, 26.0, 29.0)
_HEATING = (15.0, 8.0, 0.0)
_DAY_KINDS = 9
DESIGN_WIDTH = _DAY_KINDS + 2 * (len(_COOLING) + len(_HEATING)) + 4


def _column(matrix: np.ndarray, name: str) -> np.ndarray:
    return matrix[:, DEMAND_FEATURES.index(name)]


def checked_matrix(rows: object) -> np.ndarray:
    """실행할 수 있는 입력 행렬. shape=(N, 12), float64.

    Raises:
        ValueError: 결측·무한값이 있거나 달력 입력이 정해진 값을 벗어났다.
    """
    matrix = np.asarray(rows, dtype=np.float64)
    if matrix.ndim != 2 or matrix.shape[1] != len(DEMAND_FEATURES) or not np.isfinite(matrix).all():
        raise ValueError("Demand inputs must be a complete finite matrix")
    for name, (low, high) in DEMAND_INPUT_RANGES.items():
        values = _column(matrix, name)
        if ((values < low) | (values > high) | (values != np.floor(values))).any():
            raise ValueError(f"Demand input {name} is outside its defined values")
    return matrix


def hourly_design(matrix: np.ndarray) -> np.ndarray:
    """시간대별 선형식의 입력. 요일·공휴일 종류와 기온 구간별 초과분으로 이루어진다.

    Args:
        matrix: `checked_matrix`가 확인한 입력.

    Returns:
        shape=(N, DESIGN_WIDTH) float64. 기온 항은 마지막 구간의 기울기로 이어져 학습 범위 밖에서도 반응한다.
    """
    holiday = _column(matrix, "holiday_kind").astype(int)
    kind = np.where(holiday > 0, 6 + holiday, _column(matrix, "weekday").astype(int))
    temperatures = [_column(matrix, "temperature"), _column(matrix, "temperature_24h")]
    return np.column_stack([
        np.eye(_DAY_KINDS)[kind],
        *[np.maximum(values - start, 0) for values in temperatures for start in _COOLING],
        *[np.maximum(start - values, 0) for values in temperatures for start in _HEATING],
        _column(matrix, "solar_radiation") / 100, _column(matrix, "humidity") / 10,
        _column(matrix, "day_after_off"), _column(matrix, "day_before_off"),
    ])


def national_inputs(matrix: np.ndarray) -> np.ndarray:
    """전국 수요를 정하는 입력. 지역을 제외한 shape=(N, 11)."""
    return np.delete(matrix, DEMAND_FEATURES.index("region"), axis=1)


def hourly_prediction(hourly: list, matrix: np.ndarray) -> np.ndarray:
    """각 행의 시간대에 해당하는 선형식의 값. shape=(N,)이며 여러 값을 예측하는 선형식이면 shape=(N, 값의 수)."""
    design, hours = hourly_design(matrix), _column(matrix, "hour").astype(int)
    values = np.empty((len(matrix), *np.shape(hourly[0].intercept_)))
    for hour in np.unique(hours):
        rows = hours == hour
        values[rows] = hourly[hour].predict(design[rows])
    return values


def region_shares(regional: list, matrix: np.ndarray) -> np.ndarray:
    """지역별 수요의 선형식으로 구한 모든 지역의 비중. shape=(N, 지역 수)이며 행의 합은 1이다.

    비중을 바로 직선으로 맞추면 학습한 기온을 벗어난 입력에서 기온 반응이 큰 지역이 다른 지역의 비중을 지나치게 줄인다.
    """
    values = hourly_prediction(regional, matrix)
    return values / values.sum(axis=1, keepdims=True)


def selected_share(regional: list, matrix: np.ndarray) -> np.ndarray:
    """각 행에서 고른 지역의 비중. shape=(N,)이며 전국은 1이다."""
    regions = _column(matrix, "region").astype(int)
    values, chosen = np.ones(len(matrix)), regions > 0
    if chosen.any():
        values[chosen] = region_shares(regional, matrix[chosen])[np.arange(chosen.sum()), regions[chosen] - 1]
    return values
