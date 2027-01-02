"""현재 ML 어댑터들이 공유하는 모델 입력 타입 계약.

API 사전 검사도 사용하므로 ML 계산 라이브러리에 의존하지 않는다.
"""

import math
from collections.abc import Mapping

import polars as pl

from .feature_metadata import dataset_feature_metadata, feature_metadata

INTEGER_DTYPES = frozenset(
    (pl.Int8, pl.Int16, pl.Int32, pl.Int64, pl.UInt8, pl.UInt16, pl.UInt32, pl.UInt64)
)
NUMERIC = INTEGER_DTYPES | frozenset((pl.Float32, pl.Float64))
NUMERIC_DTYPE_NAMES = frozenset(str(dtype) for dtype in NUMERIC)


def model_input_report(
    features: list[str], recorded_dtypes: list[str], columns: Mapping[str, str],
    *, model_metadata: Mapping | None = None, dataset_metadata: Mapping | None = None,
) -> dict:
    """실제 입력 구조와 양쪽에서 명시된 단위의 차이. 미기록 단위는 실패 조건이 아니다."""
    missing = [name for name in features if name not in columns]
    mismatches = [
        {"name": name, "actual": columns[name], "expected": expected}
        for name, expected in zip(features, recorded_dtypes, strict=True)
        if name in columns
        and (columns[name] != expected or expected not in NUMERIC_DTYPE_NAMES | {"String"})
    ]
    unit_mismatches = []
    for name in features:
        if name not in columns:
            continue
        expected = (model_metadata or {}).get(name, {}).get("unit")
        actual = (dataset_metadata or {}).get(name, {}).get("unit")
        if expected and actual and actual != expected:
            unit_mismatches.append({"name": name, "actual": actual, "expected": expected})
    return {"missing": missing, "mismatches": mismatches, "unit_mismatches": unit_mismatches,
            "ready": not (missing or mismatches or unit_mismatches)}


def dataset_model_input_report(dataset: dict, model: dict, columns: Mapping[str, str]) -> dict:
    """고정 Dataset·모델 판본의 공통 입력 비교."""
    features = model["features"]
    return {"model_revision_id": model["id"], **model_input_report(
        features, model["runtime"]["feature_dtypes"], columns,
        model_metadata=feature_metadata(model["runtime"].get("feature_metadata"), features),
        dataset_metadata=dataset_feature_metadata(dataset, features))}


def input_report_issues(report: Mapping) -> list[str]:
    """구조화한 결과를 기존 Job 오류 표현으로 변환한다."""
    def listed(names: list[str]) -> str:
        return ", ".join(names[:5]) + (f" 외 {len(names) - 5}개" if len(names) > 5 else "")

    issues = []
    missing = report["missing"]
    if missing:
        issues.append(f"모델 입력 Feature {len(missing)}개가 Dataset에 없습니다: {listed(missing)}")
    for key, label in (("mismatches", "자료형"), ("unit_mismatches", "단위")):
        items = report[key]
        if items:
            names = [f"{item['name']}(실제 {item['actual']}, 요구 {item['expected']})" for item in items]
            issues.append(f"{label}이 모델과 다른 Feature {len(items)}개: {listed(names)}")
    return issues

# 부분집합(sample) 학습 입력의 선택 알고리즘. 학습 입력 근거에 기록한다.
TRAINING_SELECTION = "canonical_multiset_v1"


# IEEE 754 binary32의 최대 유한값.
FLOAT32_MAX = 3.4028234663852886e38
MAX_PLAYGROUND_FEATURES = 256
MAX_ONLINE_INFERENCE_ROWS = 100
MAX_EXACT_FLOAT64_INTEGER = 2**53


def ordered_playground_input(model: dict, values: dict) -> list[float | str]:
    """모델 입력 서명과 값의 정확성·결측 조건을 확인해 순서 있는 벡터를 만든다."""
    features = model["features"]
    if not 1 <= len(features) <= MAX_PLAYGROUND_FEATURES or set(values) != set(features):
        raise ValueError("Playground input must exactly match model features")
    ordered = []
    regression = model["runtime"].get("regression")
    ranges = regression["input_ranges"] if regression else {}
    expected_dtypes = model["runtime"].get("feature_dtypes")
    if not isinstance(expected_dtypes, list) or len(expected_dtypes) != len(features):
        raise ValueError("Playground Model Feature dtypes are missing")
    for index, name in enumerate(features):
        value = values[name]
        dtype = expected_dtypes[index]
        if dtype == "String":
            from .ml_url import URL_PREPROCESSING_MODES, model_url
            if model["runtime"].get("preprocessing_mode") not in URL_PREPROCESSING_MODES:
                raise ValueError("Unsupported string input preprocessing")
            ordered.append(model_url(value))
            continue
        if dtype not in NUMERIC_DTYPE_NAMES:
            raise ValueError("Unsupported Playground Feature dtype")
        if name in ranges and type(value) in (float, int) and not ranges[name][0] <= value <= ranges[name][1]:
            raise ValueError("Playground Feature is outside its defined values")
        if value is None and regression:
            raise ValueError("Regression input must be complete")
        if value is None:
            # 결측은 판본의 학습 중앙값 전처리가 채운다.
            ordered.append(float("nan"))
        elif isinstance(value, bool) or not isinstance(value, (float, int)):
            raise ValueError("Playground Features must be numeric or explicit missing")
        elif (isinstance(value, int) or dtype.startswith(("Int", "UInt"))) and abs(value) > MAX_EXACT_FLOAT64_INTEGER:
            raise ValueError("Playground integer exceeds exact float64 range")
        elif not math.isfinite(value):
            raise ValueError("Non-finite Playground value")
        elif dtype.startswith(("Int", "UInt")) and not float(value).is_integer():
            raise ValueError("Integer Playground Feature must be an integer")
        elif dtype.startswith(("Int", "UInt")):
            bits = int(dtype[4:] if dtype.startswith("UInt") else dtype[3:])
            minimum = 0 if dtype.startswith("UInt") else -(2 ** (bits - 1))
            maximum = 2**bits - 1 if dtype.startswith("UInt") else 2 ** (bits - 1) - 1
            if not minimum <= value <= maximum:
                raise ValueError("Integer Playground Feature is outside its dtype range")
            ordered.append(float(value))
        elif dtype == "Float32" and abs(value) > FLOAT32_MAX:
            raise ValueError("Float32 Playground Feature is outside its dtype range")
        else:
            ordered.append(float(value))
    return ordered
