"""실제 Isolation Forest 전처리·적합·학습 근거 및 내부 모델 번들 작성."""

import os
import platform
from dataclasses import asdict
from pathlib import Path
from tempfile import TemporaryDirectory

import joblib
import numpy as np
import polars as pl
import sklearn

from .duckdb_spill import SpillBudget, directory_bytes
from .ml_if_config import IsolationForestConfig
from .ml_if_preprocessing import fit_if_median_imputer
from .ml_if_runtime import IF_BUNDLE_SCHEMA, PREPROCESSING_MODE
from .ml_isolation_forest import train_isolation_forest
from .ml_outputs import ISOLATION_FOREST_OUTPUT
from .ml_staged_matrix import fit_staged_medians, staged_model_input
from .ml_training_evidence import feature_training_profile, training_score_summary
from .model_artifacts import JOBLIB, TRUSTED_LOADING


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
        if all_rows:
            preprocessing = fit_staged_medians(matrix, features)
            transformed = staged_model_input(matrix, preprocessing, stage=stage)
        else:
            preprocessing = fit_if_median_imputer(matrix, feature_names=features)
            transformed = preprocessing.transform(matrix, feature_names=features)
        model = train_isolation_forest(transformed, config)
        summary, count = training_score_summary(model, transformed, evidence_budget)
        profile = feature_training_profile(transformed, features)
    joblib.dump(
        {"schema": IF_BUNDLE_SCHEMA, "estimator": model.estimator, "preprocessing": preprocessing},
        pending,
    )
    return {
        "params": asdict(config),
        "training_rows": count,
        "training_score_summary": summary,
        "runtime": {
            "model_format": JOBLIB,
            "artifact_schema": IF_BUNDLE_SCHEMA,
            "loading": TRUSTED_LOADING,
            "output": ISOLATION_FOREST_OUTPUT.record(),
            "feature_reference_medians": list(preprocessing.medians),
            "feature_training_profile": profile,
            "preprocessing_mode": PREPROCESSING_MODE,
            "python": platform.python_version(),
            "numpy": np.__version__,
            "scikit_learn": sklearn.__version__,
            "polars": pl.__version__,
        },
    }
