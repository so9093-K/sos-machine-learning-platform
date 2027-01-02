"""표준화한 PCA 재구성 오차 모델. 모델 패키지와 실제 실행의 복원 경계."""

import math
import platform
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import sklearn
from sklearn.decomposition import PCA
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler

from .errors import PlatformError
from .ml_if_preprocessing import FittedIFMedianImputer
from .ml_if_preprocessing import PREPROCESSING_MODE
from .ml_input import NUMERIC_DTYPE_NAMES
from .ml_outputs import PCA_ALGORITHM, PCA_RECONSTRUCTION_OUTPUT, revision_output_contract
from .model_artifacts import SAFE_LOADING, SKOPS

PCA_SKOPS_SCHEMA = "pca_standardized_estimator_skops_v1"


def variance_fraction(value: object) -> float:
    """학습 데이터에서 유지할 분산 비율. 후속 데이터로 선정하지 않는다."""
    if type(value) not in (float, int) or not math.isfinite(value) or not 0 < value < 1:
        raise ValueError("PCA explained variance fraction must be between 0 and 1")
    return float(value)


@dataclass(frozen=True)
class TrainedPCA:
    estimator: Pipeline
    preprocessing: FittedIFMedianImputer

    def score_anomalies(self, features: object) -> tuple[float, ...]:
        """표준화된 입력과 그 재구성의 특성별 제곱 오차 평균."""
        matrix = self.preprocessing.transform(features, feature_names=self.preprocessing.feature_names)
        scaler, pca = self.estimator.named_steps["scaler"], self.estimator.named_steps["pca"]
        scaled = scaler.transform(matrix)
        reconstructed = pca.inverse_transform(pca.transform(scaled))
        scores = np.mean(np.square(scaled - reconstructed), axis=1)
        if not np.isfinite(scores).all():
            raise ValueError("PCA reconstruction score is not finite")
        return tuple(scores.tolist())


def fit_pca(matrix: np.ndarray, preprocessing: FittedIFMedianImputer, fraction: float) -> TrainedPCA:
    """결측을 처리한 학습 행렬에서만 스케일과 주성분을 적합한다."""
    fraction = variance_fraction(fraction)
    if matrix.shape[0] < 2 or matrix.shape[1] < 2:
        raise ValueError("PCA requires at least two observations and two features")
    estimator = Pipeline([
        ("scaler", StandardScaler()),
        ("pca", PCA(n_components=fraction, svd_solver="full", whiten=False)),
    ]).fit(matrix)
    if estimator.named_steps["pca"].n_components_ >= matrix.shape[1]:
        raise ValueError("PCA variance fraction retains all features; choose a lower fraction")
    _check_estimator(estimator, matrix.shape[1], fraction)
    return TrainedPCA(estimator, preprocessing)


def _check_estimator(estimator, n_features: int, fraction: float | None = None) -> None:
    if type(estimator) is not Pipeline or list(estimator.named_steps) != ["scaler", "pca"]:
        raise ValueError("Unsupported PCA pipeline")
    scaler, pca = estimator.named_steps["scaler"], estimator.named_steps["pca"]
    if (type(scaler) is not StandardScaler or type(pca) is not PCA
            or not scaler.with_mean or not scaler.with_std or pca.whiten
            or pca.svd_solver != "full" or scaler.n_features_in_ != n_features
            or pca.n_features_in_ != n_features or not 1 <= pca.n_components_ < n_features
            or not np.isfinite(scaler.mean_).all() or not np.isfinite(scaler.scale_).all()
            or np.any(scaler.scale_ <= 0) or not np.isfinite(pca.components_).all()
            or not np.isfinite(pca.mean_).all() or not np.isfinite(pca.explained_variance_ratio_).all()
            or (fraction is not None and pca.n_components != fraction)):
        raise ValueError("PCA estimator does not match its recorded preprocessing or signature")


def assert_runtime_compatible(revision: dict) -> None:
    runtime = revision["runtime"]
    features = revision["features"]
    dtypes = runtime.get("feature_dtypes")
    medians = runtime.get("feature_reference_medians")
    if (revision["algorithm"] != PCA_ALGORITHM
            or revision_output_contract(revision) != PCA_RECONSTRUCTION_OUTPUT
            or runtime.get("model_format") != SKOPS or runtime.get("loading") != SAFE_LOADING
            or runtime.get("artifact_schema") != PCA_SKOPS_SCHEMA
            or runtime.get("preprocessing_mode") != PREPROCESSING_MODE
            or not isinstance(dtypes, list) or len(dtypes) != len(features)
            or any(dtype not in NUMERIC_DTYPE_NAMES for dtype in dtypes)
            or not isinstance(medians, list)):
        raise ValueError("Unsupported PCA runtime")
    FittedIFMedianImputer(tuple(features), tuple(medians))
    if (runtime.get("python", "").split(".")[:2] != list(platform.python_version_tuple()[:2])
            or runtime.get("numpy") != np.__version__
            or runtime.get("scikit_learn") != sklearn.__version__):
        raise PlatformError("SOS-ML-MODEL-RUNTIME-INCOMPATIBLE")


def restore_estimator(path: Path, features: list[str], medians: list[float], params: dict) -> TrainedPCA:
    import skops.io as sio

    # 두 표준 sklearn 객체 외 외부 타입을 받아 실행하지 않는다.
    if sio.get_untrusted_types(file=path):
        raise ValueError("PCA artifact contains unsupported types")
    estimator = sio.load(path, trusted=[])
    fraction = variance_fraction(params.get("variance_fraction"))
    try:
        _check_estimator(estimator, len(features), fraction)
    except (AttributeError, KeyError, TypeError) as exc:
        raise ValueError("PCA artifact is not a fitted compatible estimator") from exc
    return TrainedPCA(estimator, FittedIFMedianImputer(tuple(features), tuple(medians)))


def restore_model(revision: dict, path: Path) -> TrainedPCA:
    return restore_estimator(path, revision["features"],
                             revision["runtime"]["feature_reference_medians"], revision["params"])
