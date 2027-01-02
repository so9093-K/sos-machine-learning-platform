"""SOS가 연결하는 생산 모델 패키지 계약. 생산 Pipeline과 SOS 연결이 같은 규칙을 쓴다.

모델 생산(학습·평가·MLflow 등록)은 SOS 밖의 Pipeline이 맡는다. 생산 측은 MLflow 모델 버전의
아티팩트 위치(`source`)에 다음 두 파일을 둔다.

- `estimator.skops`: 허용한 타입만 복원되는 scikit-learn 모델.
- `sos_model.json`: 입력 서명, 전처리, 매개변수, 출력 및 생산 Runtime. 학습 통계와 기록은 선택 정보.

SOS는 패키지의 코드를 실행하지 않는다. 허용 타입의 모델과 실제 실행에 필요한 계약으로 복원한다.
"""

import io
import json
import math
from dataclasses import asdict, fields
from pathlib import Path

from pydantic import TypeAdapter

from .feature_metadata import feature_metadata as normalize_feature_metadata
from .ml_classifier_runtime import (
    CLASSIFIER_MODES,
    CLASSIFIER_SCHEMA,
    BinaryClassifier,
    classification_config,
    load_estimator,
)
from .ml_demand import DEMAND_DTYPES, DEMAND_FEATURES, DEMAND_INPUTS, DEMAND_PREPROCESSING
from .ml_if_config import IsolationForestConfig
from .ml_if_preprocessing import (
    LOG_PREPROCESSING_MODE,
    MEDIAN_PREPROCESSING_MODES,
    PREPROCESSING_MODE,
    FittedIFMedianImputer,
)
from .ml_if_runtime import load_skops_estimator
from .ml_input import MAX_EXACT_FLOAT64_INTEGER, NUMERIC_DTYPE_NAMES
from .ml_isolation_forest import TrainedIsolationForest
from .ml_library_versions import library_versions
from .ml_outputs import (
    BINARY_CLASSIFICATION_OUTPUT,
    ISOLATION_FOREST_OUTPUT,
    PCA_ALGORITHM,
    PCA_RECONSTRUCTION_OUTPUT,
    REGRESSION_ALGORITHM,
    VALUE_PREDICTION_OUTPUT,
    OutputContract,
)
from .ml_pca_runtime import (
    PCA_SKOPS_SCHEMA,
    TrainedPCA,
    restore_estimator,
    variance_fraction,
)
from .ml_regression_runtime import REGRESSION_SCHEMA, ValuePredictor, regression_config
from .ml_regression_runtime import load_estimator as load_regression_estimator
from .schemas import ScoreSummaryOut, TrainingFeatureProfileOut

MANIFEST_FILE = "sos_model.json"
ESTIMATOR_FILE = "estimator.skops"
MANIFEST_SCHEMA = "sos_model_v2"
MAX_MANIFEST_BYTES = 1_048_576
MAX_ESTIMATOR_BYTES = 256 * 1024 * 1024
MAX_FEATURES = 256
_REQUIRED_FIELDS = {
    "schema", "algorithm", "features", "feature_dtypes", "preprocessing", "params",
    "runtime", "output",
}
_OPTIONAL_FIELDS = {"feature_metadata", "training_score_summary", "feature_training_profile", "training", "classification", "regression"}


def _number(value: object) -> bool:
    # JSON 정수는 크기 제한이 없으므로 float 변환 전에 범위를 본다.
    if type(value) is int:
        return abs(value) <= MAX_EXACT_FLOAT64_INTEGER
    return type(value) is float and math.isfinite(value)


def _count(value: object, *, minimum: int = 0) -> bool:
    return type(value) is int and minimum <= value <= MAX_EXACT_FLOAT64_INTEGER


def _validate_features(manifest: dict) -> list[str]:
    features = manifest.get("features")
    if (
        not isinstance(features, list) or not 1 <= len(features) <= MAX_FEATURES
        or any(not isinstance(name, str) or not name or len(name) > 256 for name in features)
        or len(set(features)) != len(features)
    ):
        raise ValueError("Model package features are invalid")
    dtypes = manifest.get("feature_dtypes")
    if (
        not isinstance(dtypes, list) or len(dtypes) != len(features)
        or any(dtype not in NUMERIC_DTYPE_NAMES | {"String"} for dtype in dtypes)
    ):
        raise ValueError("Model package feature dtypes are invalid")
    return features


def _training_record(training: object) -> dict:
    """생산자가 명시한 선택 기록의 표시용 자료형만 확인한다."""
    if not isinstance(training, dict):
        raise ValueError("Model package training record is invalid")
    for name in ("producer", "data_reference", "data_sha256"):
        if name in training and training[name] is not None and not isinstance(training[name], str):
            raise ValueError("Model package training record is invalid")
    rows = training.get("rows")
    if rows is not None and (not isinstance(rows, dict) or any(not _count(value) for value in rows.values())):
        raise ValueError("Model package row counts are invalid")
    evaluation = training.get("evaluation")
    if evaluation is not None and not isinstance(evaluation, dict):
        raise ValueError("Model package evaluation record is invalid")
    return training


def manifest_output_contract(manifest: dict) -> OutputContract:
    """생산 시점에 명시적으로 확정한 출력 의미."""
    if manifest.get("schema") != MANIFEST_SCHEMA:
        raise ValueError("Unsupported model package")
    recorded = manifest.get("output")
    if not isinstance(recorded, dict) or set(recorded) != {"output_type", "score_direction", "score_scale"}:
        raise ValueError("Model package output contract is invalid")
    if not all(isinstance(value, str) for value in recorded.values()):
        raise ValueError("Model package output contract is invalid")
    return OutputContract(**recorded)


def read_manifest(raw: bytes) -> dict:
    """`sos_model.json`을 읽고 SOS가 게시할 수 있는 구조인지 확인한다.

    Raises:
        ValueError: 크기·JSON·필드 구조·값 범위가 계약과 다르다.
    """
    if len(raw) > MAX_MANIFEST_BYTES:
        raise ValueError("Model package manifest is too large")

    def reject_constant(name: str) -> None:
        raise ValueError(f"Model package manifest contains {name}")

    def finite_float(value: str) -> float:
        number = float(value)
        if not math.isfinite(number):
            raise ValueError("Model package contains non-finite numbers")
        return number

    try:
        manifest = json.loads(raw, parse_constant=reject_constant, parse_float=finite_float)
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ValueError("Model package manifest is not valid JSON") from exc
    if not isinstance(manifest, dict) or not _REQUIRED_FIELDS <= manifest.keys():
        raise ValueError("Model package manifest fields are invalid")
    # 확장 정보가 실행을 제한하지 않는다. 소비하는 필드만 읽는다.
    manifest = {key: value for key, value in manifest.items()
                if key in _REQUIRED_FIELDS or (key in _OPTIONAL_FIELDS and value is not None)}
    algorithm = manifest["algorithm"]
    if manifest["schema"] != MANIFEST_SCHEMA or not isinstance(algorithm, str):
        raise ValueError("Unsupported model package")
    features = _validate_features(manifest)
    if "feature_metadata" in manifest:
        normalize_feature_metadata(manifest["feature_metadata"], features)
    preprocessing = manifest["preprocessing"]
    params = manifest["params"]
    if algorithm in {"isolation_forest", PCA_ALGORITHM}:
        expected_output = ISOLATION_FOREST_OUTPUT if algorithm == "isolation_forest" else PCA_RECONSTRUCTION_OUTPUT
        if (manifest_output_contract(manifest) != expected_output
                or any(dtype not in NUMERIC_DTYPE_NAMES for dtype in manifest["feature_dtypes"])):
            raise ValueError("Model package output or features are not produced by this runtime")
        modes = MEDIAN_PREPROCESSING_MODES if algorithm == "isolation_forest" else {PREPROCESSING_MODE}
        if (
            not isinstance(preprocessing, dict) or set(preprocessing) != {"mode", "medians"}
            or preprocessing["mode"] not in modes
            or not isinstance(preprocessing["medians"], list)
            or len(preprocessing["medians"]) != len(features)
            or any(not _number(value) for value in preprocessing["medians"])
        ):
            raise ValueError("Model package preprocessing is invalid")
        if algorithm == "isolation_forest":
            if not isinstance(params, dict) or set(params) != {item.name for item in fields(IsolationForestConfig)}:
                raise ValueError("Model package parameters are invalid")
            IsolationForestConfig(**params)
        else:
            if not isinstance(params, dict) or set(params) != {"variance_fraction"} or len(features) < 2:
                raise ValueError("PCA package parameters are invalid")
            variance_fraction(params["variance_fraction"])
    elif algorithm == REGRESSION_ALGORITHM:
        if (manifest_output_contract(manifest) != VALUE_PREDICTION_OUTPUT
                or features != list(DEMAND_FEATURES) or manifest["feature_dtypes"] != list(DEMAND_DTYPES)
                or preprocessing != {"mode": DEMAND_PREPROCESSING} or not isinstance(params, dict)):
            raise ValueError("Invalid regression package")
        manifest["regression"] = regression_config(manifest.get("regression") or {}, features)
    elif algorithm in CLASSIFIER_MODES:
        if (manifest_output_contract(manifest) != BINARY_CLASSIFICATION_OUTPUT
                or len(features) != 1 or manifest["feature_dtypes"] != ["String"]
                or preprocessing != {"mode": CLASSIFIER_MODES[algorithm]}
                or not isinstance(params, dict)):
            raise ValueError("Invalid binary classification package")
        manifest["classification"] = classification_config(manifest.get("classification") or {})
    else:
        raise ValueError("Unsupported model algorithm")
    runtime = manifest["runtime"]
    if not isinstance(runtime, dict) or set(runtime) != {"python", "numpy", "scikit_learn", "skops"} or any(
        not isinstance(value, str) or not value or len(value) > 64 for value in runtime.values()
    ):
        raise ValueError("Model package runtime is invalid")
    # 선택 통계는 API와 동일한 자료형으로 읽는다. 특정 산정법·평가·생산자 기록은 요구하지 않는다.
    if "training_score_summary" in manifest:
        manifest["training_score_summary"] = TypeAdapter(ScoreSummaryOut).validate_python(
            manifest["training_score_summary"], strict=True
        )
    if "feature_training_profile" in manifest:
        manifest["feature_training_profile"] = TypeAdapter(TrainingFeatureProfileOut).validate_python(
            manifest["feature_training_profile"], strict=True
        )
    if "training" in manifest:
        manifest["training"] = _training_record(manifest["training"])
    return manifest


def package_numeric_anomaly_model(
    model: TrainedIsolationForest | TrainedPCA,
    *,
    feature_dtypes: list[str],
    training_score_summary: dict | None = None,
    feature_training_profile: dict | None = None,
    training: dict | None = None,
    feature_metadata: dict | None = None,
) -> dict[str, bytes]:
    """학습한 모델을 SOS가 연결할 수 있는 패키지 파일로 만든다.

    Args:
        model: 학습 중앙값 전처리를 가진 모델 어댑터.
        feature_dtypes: Feature 순서별 Polars 자료형 이름.
        training_score_summary: `training_score_summary`의 결과.
        feature_training_profile: 전처리 후 학습 입력의 분위수 요약.
        training: 생산 측 학습 근거(producer·data_reference·data_sha256·rows·evaluation).

    Returns:
        파일 이름 → 바이트. MLflow 모델 버전의 아티팩트 위치에 그대로 올린다.

    Raises:
        ValueError: 패키지가 SOS 연결 계약을 만족하지 않는다.
    """
    import skops
    import skops.io as sio

    preprocessing = model.preprocessing
    if preprocessing is None:
        raise ValueError("Model package requires train-median preprocessing")
    features = list(preprocessing.feature_names)
    if isinstance(model, TrainedPCA):
        algorithm, output = PCA_ALGORITHM, PCA_RECONSTRUCTION_OUTPUT
        params = {"variance_fraction": variance_fraction(model.estimator.named_steps["pca"].n_components)}
        mode = PREPROCESSING_MODE
    else:
        algorithm, output = "isolation_forest", ISOLATION_FOREST_OUTPUT
        params = asdict(model.config)
        mode = LOG_PREPROCESSING_MODE if model.log_scale else PREPROCESSING_MODE
    manifest = {
        "schema": MANIFEST_SCHEMA,
        "algorithm": algorithm,
        "output": output.record(),
        "features": features,
        "feature_dtypes": list(feature_dtypes),
        **({"feature_metadata": normalize_feature_metadata(feature_metadata, features)}
           if feature_metadata is not None else {}),
        "preprocessing": {"mode": mode, "medians": list(preprocessing.medians)},
        "params": params,
        "runtime": {**library_versions(), "skops": skops.__version__},
        **({"training_score_summary": training_score_summary} if training_score_summary is not None else {}),
        **({"feature_training_profile": feature_training_profile} if feature_training_profile is not None else {}),
        **({"training": training} if training is not None else {}),
    }
    raw = json.dumps(manifest, allow_nan=False, ensure_ascii=False).encode("utf-8")
    read_manifest(raw)
    buffer = io.BytesIO(sio.dumps(model.estimator))
    if buffer.getbuffer().nbytes > MAX_ESTIMATOR_BYTES:
        raise ValueError("Model package estimator is too large")
    return {MANIFEST_FILE: raw, ESTIMATOR_FILE: buffer.getvalue()}


def package_isolation_forest(
    model: TrainedIsolationForest, *, feature_dtypes: list[str],
    training_score_summary: dict | None = None, feature_training_profile: dict | None = None,
    training: dict | None = None, feature_metadata: dict | None = None,
) -> dict[str, bytes]:
    """외부 Isolation Forest 생산 코드의 명시적 진입점."""
    return package_numeric_anomaly_model(
        model, feature_dtypes=feature_dtypes, training_score_summary=training_score_summary,
        feature_training_profile=feature_training_profile, training=training,
        feature_metadata=feature_metadata,
    )


def restore_package(manifest: dict, estimator_path: Path):
    """허용 타입만 복원하고 실행에 사용하는 서명·매개변수를 맞춘다.

    Args:
        manifest: `read_manifest`로 확인한 패키지 기록.
        estimator_path: 내려받은 `estimator.skops`.

    Returns:
        SOS Runtime에서 복원한 모델 어댑터.

    Raises:
        ValueError: 허용하지 않은 타입, 서명·매개변수 불일치.
    """
    if estimator_path.stat().st_size > MAX_ESTIMATOR_BYTES:
        raise ValueError("Model package estimator is too large")
    if manifest["algorithm"] in CLASSIFIER_MODES:
        return BinaryClassifier(load_estimator(estimator_path, manifest["algorithm"]),
                                manifest["preprocessing"]["mode"], manifest["classification"])
    if manifest["algorithm"] == REGRESSION_ALGORITHM:
        return ValuePredictor(load_regression_estimator(estimator_path), manifest["regression"])
    if manifest["algorithm"] == PCA_ALGORITHM:
        return restore_estimator(estimator_path, manifest["features"],
                                 manifest["preprocessing"]["medians"], manifest["params"])
    estimator = load_skops_estimator(estimator_path)
    features = manifest["features"]
    config = IsolationForestConfig(**manifest["params"])
    if getattr(estimator, "n_features_in_", None) != len(features):
        raise ValueError("Model package estimator does not match its feature signature")
    restored = estimator.get_params()
    if any(restored[key] != value for key, value in asdict(config).items()):
        raise ValueError("Model package estimator does not match its parameters")
    preprocessing = FittedIFMedianImputer(
        tuple(features), tuple(manifest["preprocessing"]["medians"])
    )
    return TrainedIsolationForest(estimator, config, len(features), preprocessing=preprocessing,
                                  log_scale=manifest["preprocessing"]["mode"] == LOG_PREPROCESSING_MODE)


def package_url_classifier(estimator, algorithm: str, *, feature: str, labels: list[str],
                           threshold: float, training: dict | None = None) -> dict[str, bytes]:
    """외부 생산한 URL 이진 분류기의 실행 계약과 안전한 모델 파일."""
    import skops
    import skops.io as sio

    manifest = {
        "schema": MANIFEST_SCHEMA, "algorithm": algorithm,
        "features": [feature], "feature_dtypes": ["String"],
        "feature_metadata": {feature: {"label": "URL"}},
        "preprocessing": {"mode": CLASSIFIER_MODES[algorithm]},
        "classification": {"labels": labels, "threshold": float(threshold)},
        "output": BINARY_CLASSIFICATION_OUTPUT.record(), "params": {},
        "runtime": {**library_versions(), "skops": skops.__version__},
        **({"training": training} if training else {}),
    }
    raw = json.dumps(manifest, allow_nan=False, ensure_ascii=False).encode("utf-8")
    read_manifest(raw)
    blob = sio.dumps(estimator)
    if len(blob) > MAX_ESTIMATOR_BYTES:
        raise ValueError("Model package estimator is too large")
    return {MANIFEST_FILE: raw, ESTIMATOR_FILE: blob}


def package_demand_model(estimator: dict, *, params: dict, regression: dict,
                         training: dict | None = None) -> dict[str, bytes]:
    """외부 생산한 전력수요 모델의 실행 계약과 안전한 모델 파일."""
    import skops
    import skops.io as sio

    manifest = {
        "schema": MANIFEST_SCHEMA, "algorithm": REGRESSION_ALGORITHM,
        "features": list(DEMAND_FEATURES), "feature_dtypes": list(DEMAND_DTYPES),
        "feature_metadata": DEMAND_INPUTS, "preprocessing": {"mode": DEMAND_PREPROCESSING},
        "regression": regression, "output": VALUE_PREDICTION_OUTPUT.record(), "params": params,
        "runtime": {**library_versions(), "skops": skops.__version__},
        **({"training": training} if training else {}),
    }
    raw = json.dumps(manifest, allow_nan=False, ensure_ascii=False).encode("utf-8")
    read_manifest(raw)
    blob = sio.dumps(estimator)
    if len(blob) > MAX_ESTIMATOR_BYTES:
        raise ValueError("Model package estimator is too large")
    return {MANIFEST_FILE: raw, ESTIMATOR_FILE: blob}


def package_runtime_fields(manifest: dict) -> dict:
    """공급 모델의 실제 알고리즘별 복원 계약을 판본에 기록한다."""
    if manifest["algorithm"] == REGRESSION_ALGORITHM:
        return {"artifact_schema": REGRESSION_SCHEMA,
                "preprocessing_mode": manifest["preprocessing"]["mode"],
                "regression": manifest["regression"]}
    if manifest["algorithm"] in CLASSIFIER_MODES:
        return {"artifact_schema": CLASSIFIER_SCHEMA,
                "preprocessing_mode": manifest["preprocessing"]["mode"],
                "classification": manifest["classification"]}
    from .ml_if_runtime import IF_SKOPS_SCHEMA
    return {"artifact_schema": PCA_SKOPS_SCHEMA if manifest["algorithm"] == PCA_ALGORITHM else IF_SKOPS_SCHEMA,
            "preprocessing_mode": manifest["preprocessing"]["mode"],
            "feature_reference_medians": manifest["preprocessing"]["medians"]}
