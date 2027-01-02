"""MetroPT-3 공기압축기 관측 원본의 준비 판본과 센서 의미."""

from datetime import UTC, datetime
from pathlib import Path

import polars as pl

from .ml_observation_identity import OBSERVATION_ID_COLUMN
from .observation_preparation import materialize_observation_ids

METROPT3_SOURCE_ID = "metropt3"
METROPT3_RECIPE_VERSION = "1"
# 제공처의 첫 달 학습 권장안과 후속 한 달의 기준 설정 기간.
METROPT3_TRAIN_END = datetime(2020, 3, 1, tzinfo=UTC)
METROPT3_CALIBRATION_END = datetime(2020, 4, 1, tzinfo=UTC)
METROPT3_ANALOG_FEATURES = (
    "TP2", "TP3", "H1", "DV_pressure", "Reservoirs", "Oil_temperature", "Motor_current",
)
METROPT3_STATE_FEATURES = (
    "COMP", "DV_eletric", "Towers", "MPG", "LPS", "Pressure_switch", "Oil_level", "Caudal_impulses",
)
METROPT3_FEATURES = (*METROPT3_ANALOG_FEATURES, *METROPT3_STATE_FEATURES)
# 제공처의 정비 보고에 남은 공기 누출(Air leak, High stress) 구간. 원본 기록 시각과 같은 시간 축이다.
# https://archive.ics.uci.edu/dataset/791/metropt+3+dataset 의 Failure Information.
METROPT3_AIR_LEAKS = (
    (datetime(2020, 4, 18, 0, 0, tzinfo=UTC), datetime(2020, 4, 18, 23, 59, tzinfo=UTC)),
    (datetime(2020, 5, 29, 23, 30, tzinfo=UTC), datetime(2020, 5, 30, 6, 0, tzinfo=UTC)),
    (datetime(2020, 6, 5, 10, 0, tzinfo=UTC), datetime(2020, 6, 7, 14, 30, tzinfo=UTC)),
    (datetime(2020, 7, 15, 14, 30, tzinfo=UTC), datetime(2020, 7, 15, 19, 0, tzinfo=UTC)),
)

# 원본에는 시간대 정보가 없다. 기록된 벽시계를 변경하지 않는 +00:00 시간 축을
# 분할·조회에 사용하며, 실제 UTC 수집 시각으로 확인되었다고 주장하지 않는다.
SOURCE_TIME_NOTE = "원본 기록 시각(시간대 미기록). 시간순 조회를 위해 +00:00 표기 관례 사용."


def _analog(label: str, unit: str, group: str, description: str) -> dict[str, str]:
    return {"label": label, "unit": unit, "display_group": group, "description": description}


def _state(label: str, description: str) -> dict[str, str]:
    return {"label": label, "display_group": "운전 상태", "value_kind": "binary", "description": description}


_METADATA = {
    "TP2": _analog("압축기 압력", "bar", "압력", "압축기의 압력 센서"),
    "TP3": _analog("공압 패널 압력", "bar", "압력", "공압 패널에서의 압력"),
    "H1": _analog("분리 필터 압력", "bar", "압력", "사이클론 분리 필터 배출 과정의 압력"),
    "DV_pressure": _analog("건조기 배출 압력", "bar", "압력", "공기 건조기 배출 과정의 압력차"),
    "Reservoirs": _analog("저장 탱크 압력", "bar", "압력", "저장 탱크 하류의 압력"),
    "Oil_temperature": _analog("오일 온도", "°C", "온도", "압축기 오일 온도"),
    "Motor_current": _analog("모터 전류", "A", "전력", "삼상 모터 한 상의 전류"),
    "COMP": _state("공기 흡입 밸브 상태", "압축기 흡입 밸브 전기 신호. 원본의 0·1 상태값."),
    "DV_eletric": _state("배출 밸브 상태", "압축기 배출 밸브 제어 신호"),
    "Towers": _state("건조 타워 상태", "공기 건조·배출 타워 선택 신호"),
    "MPG": _state("압축기 부하 제어", "압축기 부하 운전을 시작하는 전기 신호"),
    "LPS": _state("저압 감지 신호", "저압 감지 스위치 신호"),
    "Pressure_switch": _state("건조기 압력 스위치", "공기 건조 타워 배출 감지 신호"),
    "Oil_level": _state("오일 레벨 신호", "오일 레벨 감지 전기 신호"),
    "Caudal_impulses": _state("공기 유량 펄스", "저장 탱크로 흐르는 공기의 펄스 신호"),
    "source_index": {"label": "원본 관측 인덱스", "description": "원본 CSV의 첫 컬럼"},
    "source_timestamp": {"label": "원본 기록 시각", "description": SOURCE_TIME_NOTE},
    "ts": {"label": "관측 시각", "description": SOURCE_TIME_NOTE, "temporal_semantics": "source_clock"},
}


def metropt3_feature_metadata(features: list[str]) -> dict[str, dict[str, str]]:
    """원본이 제공하는 실제 센서 의미와 표기 정의."""
    return {name: dict(_METADATA[name]) for name in features if name in _METADATA}


def prepare_metropt3_part(source: Path, role: str, output: Path) -> dict:
    """원본 관측값을 보존하고 시간순 분석에 쓰는 Dataset을 준비한다.

    observations는 전체, analysis는 학습·기준 설정 후 기간이다.
    별도 정비 기록은 센서 특성이나 행 레이블로 합치지 않는다.
    """
    if role not in {"observations", "analysis"}:
        raise ValueError("지원하지 않는 MetroPT-3 데이터 부분")
    frame = pl.scan_csv(source)
    names = frame.collect_schema().names()
    required = ["", "timestamp", *METROPT3_FEATURES]
    if any(name not in names for name in required):
        raise ValueError("MetroPT-3 필수 컬럼 없음")
    prepared = frame.select(
        pl.col("").cast(pl.Int64).alias("source_index"),
        pl.col("timestamp").alias("source_timestamp"),
        pl.col("timestamp").str.to_datetime("%Y-%m-%d %H:%M:%S", time_zone="UTC", strict=True).alias("ts"),
        *[pl.col(name).cast(pl.Float64) for name in METROPT3_ANALOG_FEATURES],
        *[pl.col(name).cast(pl.Float64) for name in METROPT3_STATE_FEATURES],
    )
    # 원본 디지털 채널 값은 0·1이다. 소수형 상태를 정수로 조용히 잘라내지 않는다.
    invalid = prepared.select(
        pl.any_horizontal([~pl.col(name).is_in([0.0, 1.0]) for name in METROPT3_STATE_FEATURES])
        .fill_null(False).sum()
    ).collect(engine="streaming").item()
    if invalid:
        raise ValueError("MetroPT-3 디지털 센서의 원본 상태값이 0·1 범위와 다릅니다.")
    prepared = prepared.with_columns(pl.col(name).cast(pl.Int8) for name in METROPT3_STATE_FEATURES)
    if role == "analysis":
        prepared = prepared.filter(pl.col("ts") >= METROPT3_CALIBRATION_END)
    identity = materialize_observation_ids(prepared, output, column=OBSERVATION_ID_COLUMN)
    stats = pl.scan_parquet(output).select(
        pl.len().alias("rows"), pl.col("ts").min().alias("start"), pl.col("ts").max().alias("end"),
    ).collect(engine="streaming").row(0, named=True)
    return {
        "rows": stats["rows"],
        "column_metadata": metropt3_feature_metadata(prepared.collect_schema().names()),
        "observation_context_columns": ["source_index", "source_timestamp", "ts"],
        "observation_time_convention": SOURCE_TIME_NOTE,
        "observed_start": stats["start"].isoformat(),
        "observed_end": stats["end"].isoformat(),
        **identity,
    }
