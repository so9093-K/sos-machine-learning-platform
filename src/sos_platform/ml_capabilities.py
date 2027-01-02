"""모델 판본의 인터랙티브 실행·설명 지원 조건. 계산 라이브러리나 저장소에 의존하지 않는다."""

import math
from collections.abc import Mapping
from enum import StrEnum
from typing import Literal

from .ml_input import MAX_PLAYGROUND_FEATURES, NUMERIC_DTYPE_NAMES
from .ml_outputs import (
    ANOMALY_SCORE_V1,
    BINARY_CLASSIFICATION_V1,
    VALUE_PREDICTION_V1,
    revision_output_contract,
)
from .ml_url import URL_PREPROCESSING_MODES


class ExplanationMethod(StrEnum):
    """새 설명 작업에서 명시적으로 선택할 계산 방법."""

    SHAP = "permutation_shap_median_v1"
    MEDIAN_REPLACEMENT = "median_reference_feature_replacement"


# 직접 입력의 지원 범위와 동일한 SHAP 입력 수를 지원한다. 실제 비용은 Worker 실행 예산으로 제어한다.
MAX_SHAP_FEATURES = MAX_PLAYGROUND_FEATURES


def playground_input_kind(model: Mapping) -> Literal["numeric", "url"] | None:
    """판본의 실제 입력 서명·전처리에서 직접 입력 표현을 결정한다."""
    features = model.get("features") or []
    runtime = model.get("runtime") or {}
    dtypes = runtime.get("feature_dtypes")
    if (len(features) == 1 and dtypes == ["String"]
            and runtime.get("preprocessing_mode") in URL_PREPROCESSING_MODES):
        return "url"
    if (1 <= len(features) <= MAX_PLAYGROUND_FEATURES and isinstance(dtypes, list)
            and len(dtypes) == len(features) and all(dtype in NUMERIC_DTYPE_NAMES for dtype in dtypes)):
        return "numeric"
    return None


def playground_supported(model: Mapping) -> bool:
    """현재 단일 입력 계산과 화면이 지원하는 실제 입출력 조합."""
    try:
        output_type = revision_output_contract(model).output_type
    except ValueError:
        return False
    return (playground_input_kind(model), output_type) in {
        ("numeric", ANOMALY_SCORE_V1), ("url", BINARY_CLASSIFICATION_V1), ("numeric", VALUE_PREDICTION_V1),
    }


def explanation_methods(model: Mapping) -> list[str]:
    """판본이 기록한 기준값과 출력 계약에서 계산 가능한 설명 방법."""
    names = model.get("features") or []
    reference = (model.get("runtime") or {}).get("feature_reference_medians")
    try:
        output_type = revision_output_contract(model).output_type
    except ValueError:
        return []
    if (output_type != ANOMALY_SCORE_V1 or not names
            or not isinstance(reference, list) or len(reference) != len(names)
            or not all(type(x) in (int, float) and math.isfinite(x) for x in reference)):
        return []
    # SHAP은 가법 기여도, 치환 민감도는 한 특성의 실제 점수 변화다.
    # 직접 입력 한도를 넘는 기존 Scoring 모델도 치환 설명을 요청할 수 있다.
    methods = [ExplanationMethod.SHAP.value] if len(names) <= MAX_SHAP_FEATURES else []
    return [*methods, ExplanationMethod.MEDIAN_REPLACEMENT.value]
