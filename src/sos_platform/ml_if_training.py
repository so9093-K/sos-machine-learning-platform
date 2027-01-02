"""실제 Isolation Forest 전처리·적합·학습 근거 및 내부 모델 번들 작성."""

import os
import platform
from dataclasses import asdict, dataclass, replace
from pathlib import Path
from tempfile import TemporaryDirectory

import joblib
import numpy as np
import polars as pl
import sklearn

from .duckdb_spill import SpillBudget, directory_bytes
from .ml_if_config import IsolationForestConfig
from .ml_if_preprocessing import PREPROCESSING_MODE, fit_if_median_imputer
from .ml_if_runtime import IF_BUNDLE_SCHEMA
from .ml_isolation_forest import TrainedIsolationForest, train_isolation_forest
from .ml_outputs import ISOLATION_FOREST_OUTPUT
from .ml_staged_matrix import fit_staged_medians, staged_model_input
from .ml_training_evidence import feature_training_profile, training_score_summary
from .model_artifacts import JOBLIB, TRUSTED_LOADING


@dataclass(frozen=True)
class FittedIFTraining:
    model: TrainedIsolationForest
    score_summary: dict
    row_count: int
    feature_profile: dict


def fit_if_training(matrix: np.ndarray, features: list[str], config: IsolationForestConfig,
                    budget: SpillBudget, *, staged: bool, log_scale: bool = False) -> FittedIFTraining:
    """SOS와 외부 생산에서 같은 전처리·적합·학습 기준을 계산한다. 학습 분포는 로그 변환과 관계없이 원래 단위다."""
    if staged:
        preprocessing = fit_staged_medians(matrix, features)
        transformed = staged_model_input(matrix, preprocessing, stage=budget.stage)
    else:
        preprocessing = fit_if_median_imputer(matrix, feature_names=features)
        transformed = preprocessing.transform(matrix, feature_names=features)
    fitted = train_isolation_forest(transformed, config, log_scale=log_scale)
    summary, count = training_score_summary(fitted, transformed, budget)
    profile = feature_training_profile(transformed, features)
    model = replace(fitted, preprocessing=preprocessing)
    return FittedIFTraining(model, summary, count, profile)


def fit_isolation_forest_bundle(matrix: np.ndarray, features: list[str], config: IsolationForestConfig,
                                pending: Path, *, all_rows: bool) -> dict:
    """선택한 입력 행렬을 학습하고 IF 판본에 해당하는 계산 및 복원 계약을 만든다."""
    # Parent Training Stage가 지정돼 있으면 같은 Attempt 아래에 생성한다.
    scratch_root = os.environ.get("POLARS_TEMP_DIR")
    with TemporaryDirectory(prefix="training-prepared-", dir=scratch_root) as directory:
        stage = Path(directory)
        evidence_budget = SpillBudget.for_worker(
            stage, stage_error="SOS-ML-TRAIN-STAGE-LIMIT",
            capacity_error="SOS-ML-TRAIN-CAPACITY",
            used_bytes=(lambda: directory_bytes(Path(scratch_root))) if scratch_root else None,
        )
        fitted = fit_if_training(matrix, features, config, evidence_budget, staged=all_rows)
    model = fitted.model
    preprocessing = model.preprocessing
    joblib.dump(
        {"schema": IF_BUNDLE_SCHEMA, "estimator": model.estimator, "preprocessing": preprocessing},
        pending,
    )
    return {
        "params": asdict(config),
        "training_rows": fitted.row_count,
        "training_score_summary": fitted.score_summary,
        "runtime": {
            "model_format": JOBLIB,
            "artifact_schema": IF_BUNDLE_SCHEMA,
            "loading": TRUSTED_LOADING,
            "output": ISOLATION_FOREST_OUTPUT.record(),
            "feature_reference_medians": list(preprocessing.medians),
            "feature_training_profile": fitted.feature_profile,
            "preprocessing_mode": PREPROCESSING_MODE,
            "python": platform.python_version(),
            "numpy": np.__version__,
            "scikit_learn": sklearn.__version__,
            "polars": pl.__version__,
        },
    }
