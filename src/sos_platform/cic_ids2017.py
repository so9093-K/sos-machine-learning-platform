"""CNS2022 정정판 CIC-IDS2017 원본과 준비 판본의 고정 컬럼 계약.

학습 Feature 선택이나 분석 주제 카탈로그의 변경과 무관하게 원본을 해석한다.
준비 컬럼·처리 규칙이 달라지면 기존 요청의 의미를 바꾸지 않도록 준비 판본을 갱신한다.
"""

from pathlib import Path

import polars as pl

from .ml_observation_identity import OBSERVATION_ID_COLUMN
from .observation_preparation import materialize_observation_ids

CIC_SOURCE_ID = "cic-ids2017-cns2022"
CIC_RECIPE_VERSION = "2"
NOT_ATTEMPTED = -1
# 조사 문맥은 모델 입력과 독립적으로 준비 Dataset에 보존한다.
_FLOW_CONTEXT = ("Flow ID", "Src IP", "Src Port", "Dst IP", "Dst Port", "Protocol")

# 수정 CICFlowMeter가 흐름마다 출력한 통계 중 이 준비 판본이 보존하는 컬럼.
# 원본 헤더를 유지한다. 식별자·범주 표시값·정상 학습 구간에서 변하지 않는 URG 수는 포함하지 않는다.
CIC_FLOW_FEATURES = (
    "Flow Duration",
    "Total Fwd Packet",
    "Total Bwd packets",
    "Total Length of Fwd Packet",
    "Total Length of Bwd Packet",
    "Fwd Packet Length Max",
    "Fwd Packet Length Min",
    "Fwd Packet Length Mean",
    "Fwd Packet Length Std",
    "Bwd Packet Length Max",
    "Bwd Packet Length Min",
    "Bwd Packet Length Mean",
    "Bwd Packet Length Std",
    "Flow Bytes/s",
    "Flow Packets/s",
    "Flow IAT Mean",
    "Flow IAT Std",
    "Flow IAT Max",
    "Flow IAT Min",
    "Fwd IAT Total",
    "Fwd IAT Mean",
    "Fwd IAT Std",
    "Fwd IAT Max",
    "Fwd IAT Min",
    "Bwd IAT Total",
    "Bwd IAT Mean",
    "Bwd IAT Std",
    "Bwd IAT Max",
    "Bwd IAT Min",
    "Fwd PSH Flags",
    "Bwd PSH Flags",
    "Fwd RST Flags",
    "Bwd RST Flags",
    "Fwd Header Length",
    "Bwd Header Length",
    "Fwd Packets/s",
    "Bwd Packets/s",
    "Packet Length Min",
    "Packet Length Max",
    "Packet Length Mean",
    "Packet Length Std",
    "Packet Length Variance",
    "FIN Flag Count",
    "SYN Flag Count",
    "RST Flag Count",
    "PSH Flag Count",
    "ACK Flag Count",
    "CWR Flag Count",
    "ECE Flag Count",
    "Down/Up Ratio",
    "Average Packet Size",
    "Fwd Segment Size Avg",
    "Bwd Segment Size Avg",
    "Fwd Bytes/Bulk Avg",
    "Fwd Packet/Bulk Avg",
    "Fwd Bulk Rate Avg",
    "Bwd Bytes/Bulk Avg",
    "Bwd Packet/Bulk Avg",
    "Bwd Bulk Rate Avg",
    "Subflow Fwd Packets",
    "Subflow Fwd Bytes",
    "Subflow Bwd Packets",
    "Subflow Bwd Bytes",
    "FWD Init Win Bytes",
    "Bwd Init Win Bytes",
    "Fwd Act Data Pkts",
    "Fwd Seg Size Min",
    "Active Mean",
    "Active Std",
    "Active Max",
    "Active Min",
    "Idle Mean",
    "Idle Std",
    "Idle Max",
    "Idle Min",
    "Total TCP Flow Time",
)


# 준비 판본에서 확인된 원본 단위. 알 수 없는 단위는 기록하지 않는다.
_CIC_UNITS = {
    "Flow Duration": "µs",
    "Total TCP Flow Time": "µs",
    "Total Fwd Packet": "개",
    "Total Bwd packets": "개",
    "Total Length of Fwd Packet": "B",
    "Total Length of Bwd Packet": "B",
    "Fwd Act Data Pkts": "개",
    "Subflow Fwd Packets": "개",
    "Subflow Fwd Bytes": "B",
    "Subflow Bwd Packets": "개",
    "Subflow Bwd Bytes": "B",
    "Flow Bytes/s": "B/s",
    "Flow Packets/s": "개/s",
    "Fwd Packets/s": "개/s",
    "Bwd Packets/s": "개/s",
    "Fwd Packet Length Max": "B",
    "Fwd Packet Length Min": "B",
    "Fwd Packet Length Mean": "B",
    "Fwd Packet Length Std": "B",
    "Bwd Packet Length Max": "B",
    "Bwd Packet Length Min": "B",
    "Bwd Packet Length Mean": "B",
    "Bwd Packet Length Std": "B",
    "Packet Length Min": "B",
    "Packet Length Max": "B",
    "Packet Length Mean": "B",
    "Packet Length Std": "B",
    "Average Packet Size": "B",
    "Fwd Segment Size Avg": "B",
    "Bwd Segment Size Avg": "B",
    "Fwd Seg Size Min": "B",
    "Flow IAT Mean": "µs",
    "Flow IAT Std": "µs",
    "Flow IAT Max": "µs",
    "Flow IAT Min": "µs",
    "Fwd IAT Total": "µs",
    "Fwd IAT Mean": "µs",
    "Fwd IAT Std": "µs",
    "Fwd IAT Max": "µs",
    "Fwd IAT Min": "µs",
    "Bwd IAT Total": "µs",
    "Bwd IAT Mean": "µs",
    "Bwd IAT Std": "µs",
    "Bwd IAT Max": "µs",
    "Bwd IAT Min": "µs",
    "Fwd PSH Flags": "개",
    "Bwd PSH Flags": "개",
    "Fwd RST Flags": "개",
    "Bwd RST Flags": "개",
    "FIN Flag Count": "개",
    "SYN Flag Count": "개",
    "RST Flag Count": "개",
    "PSH Flag Count": "개",
    "ACK Flag Count": "개",
    "CWR Flag Count": "개",
    "ECE Flag Count": "개",
    "Fwd Header Length": "B",
    "Bwd Header Length": "B",
    "FWD Init Win Bytes": "B",
    "Bwd Init Win Bytes": "B",
    "Active Mean": "µs",
    "Active Std": "µs",
    "Active Max": "µs",
    "Active Min": "µs",
    "Idle Mean": "µs",
    "Idle Std": "µs",
    "Idle Max": "µs",
    "Idle Min": "µs",
}

def cic_feature_metadata(features: list[str]) -> dict[str, dict[str, str]]:
    """준비 판본의 실제 입력 특성에 해당하는 단위만 반환한다."""
    return {name: {"unit": _CIC_UNITS[name]} for name in features if name in _CIC_UNITS}


def _flows(path: Path) -> pl.LazyFrame:
    """원본 흐름 CSV. 관측 시각은 문서상 UTC이며 시간대 표기가 없어 UTC로 명시한다."""
    frame = pl.scan_csv(path, infer_schema_length=None)
    schema = frame.collect_schema()
    missing = [name for name in (*CIC_FLOW_FEATURES, "Timestamp", "Label", "Attempted Category")
               if name not in schema]
    if missing:
        raise ValueError(f"{path.name}: 필수 컬럼 없음 · {', '.join(missing[:8])}")
    return frame.with_columns(
        pl.col("Timestamp").str.to_datetime("%Y-%m-%d %H:%M:%S%.f", time_zone="UTC", strict=True).alias("ts"),
        pl.col("Label").alias("attack"),
    )


def prepare_cic_part(source: Path, role: str, output: Path) -> dict:
    """CNS2022 정정판 흐름 CSV 하나를 불변 준비 Dataset으로 바꾼다. 입력 크기와 관계없이 스트리밍으로 처리한다.

    - 효과 없이 끝난 공격 시도(Attempted Category != -1)는 정상·공격 어느 쪽으로도 단정할 수 없어 뺀다.
    - 흐름 통계의 무한값(지속 시간 0인 흐름의 초당 비율 등)은 임의의 수로 바꾸지 않고 결측으로 둔다.
    - `train`은 정상만 허용한다. `evaluation`은 `label`(공격 1·정상 0)과 원본 레이블 `attack`을 남긴다.
    - 제공 원본에 있는 연결 문맥과 판본에 고정된 UUID를 보존한다. 이 준비 판본의 통계 컬럼을 그대로 유지한다.

    Returns:
        행 수·공격 유형별 수·제외한 시도·결측으로 둔 무한값 수. Job 결과와 manifest에 남긴다.
    """
    flows = _flows(source)
    schema = flows.collect_schema()
    floats = [name for name in CIC_FLOW_FEATURES if schema[name].is_float()]
    attempted = pl.col("Attempted Category") != NOT_ATTEMPTED
    stats = flows.select(
        pl.len().alias("rows"),
        attempted.sum().alias("excluded"),
        *[(~pl.col(name).is_finite()).fill_null(False).sum().alias(name) for name in floats],
    ).collect(engine="streaming").row(0, named=True)
    kept = flows.filter(~attempted)
    attacks = dict(kept.group_by("attack").len().sort("attack").collect(engine="streaming").iter_rows())
    excluded = dict(flows.filter(attempted).group_by("attack").len().sort("attack")
                    .collect(engine="streaming").iter_rows())
    if role == "train" and (set(attacks) - {"BENIGN"} or excluded):
        raise ValueError("학습 입력에 정상(BENIGN)이 아닌 흐름이 있습니다.")
    finite = [
        (pl.when(pl.col(name).is_finite()).then(pl.col(name)).otherwise(None) if name in floats
         else pl.col(name)).alias(name)
        for name in CIC_FLOW_FEATURES
    ]
    labels = [] if role == "train" else [
        (pl.col("attack") != "BENIGN").cast(pl.Int8).alias("label"), pl.col("attack"),
    ]
    context = [name for name in _FLOW_CONTEXT if name in schema]
    prepared = kept.select(pl.col("ts"), *labels, *finite, *context)
    identity = materialize_observation_ids(prepared, output, column=OBSERVATION_ID_COLUMN)
    return {
        "rows": sum(attacks.values()),
        "column_metadata": cic_feature_metadata(list(CIC_FLOW_FEATURES)),
        "observation_context_columns": context,
        **identity,
        "attacks": attacks,
        "excluded_attempted": excluded,
        "nonfinite_to_missing": {name: stats[name] for name in floats if stats[name]},
    }
