"""수치형 Dataset 배치의 입력 순서·정밀도·결측 처리. 모델 알고리즘과 실행 환경에 독립적이다."""

import numpy as np
import polars as pl

from .ml_input import INTEGER_DTYPES, MAX_EXACT_FLOAT64_INTEGER, NUMERIC


def feature_matrix(frame: pl.DataFrame, features: list[str], *, missing_policy: str) -> np.ndarray:
    """정수의 변환 전 정밀도와 결측 정책을 적용해 순서 있는 Float64 행렬을 만든다."""
    if missing_policy not in ("reject", "train_median"):
        raise ValueError("Unsupported feature missing policy")
    selected = frame.select(features)
    for name, dtype in selected.schema.items():
        if dtype not in NUMERIC:
            raise ValueError("Features must be numeric")
        if dtype in INTEGER_DTYPES:
            values = selected[name]
            maximum, minimum = values.max(), values.min()
            # 혼합형 데이터가 부동소수로 승격되기 전에 실제 정수값을 확인한다.
            if ((maximum is not None and maximum > MAX_EXACT_FLOAT64_INTEGER)
                    or (minimum is not None and minimum < -MAX_EXACT_FLOAT64_INTEGER)):
                raise ValueError("Integer feature exceeds the exact float64 range")
    if missing_policy == "reject" and any(selected.null_count().row(0)):
        raise ValueError("Features contain null values")
    values = np.asarray(selected.to_numpy(), dtype=np.float64)
    if missing_policy == "reject" and not np.isfinite(values).all():
        raise ValueError("Features must be finite numeric values")
    if missing_policy == "train_median" and np.isinf(values).any():
        raise ValueError("Features contain infinity")
    return values
