"""분석 주제별 모델 생산 Pipeline. Dagster가 학습·평가·MLflow 등록을 직접 실행한다.

SOS DB·저장소·Job에 접근하지 않는다. 생산한 모델은 MLflow 모델 버전으로 등록하고, 연결 설정이
있으면 SOS API에 그 고정 버전의 연결을 요청한다. 전처리·학습·학습 근거 계산과 모델 패키지는 SOS와
같은 라이브러리 함수를 쓰므로, SOS에서 같은 의미로 표시되고 같은 점수를 낸다. Run의 입력 Feature는
직접 지정하거나 주제별 기본 생산 예시를 선택한다. 주제 카탈로그는 분석 목적의 정본이다.
"""

import hashlib
import json
import math
import os
import time
from datetime import UTC, date, datetime, timedelta
from datetime import time as clock
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

import polars as pl
from pydantic import Field

from dagster import (
    AssetMaterialization,
    Config,
    Definitions,
    Failure,
    MetadataValue,
    OpExecutionContext,
    ScheduleDefinition,
    in_process_executor,
    job,
    op,
)
from sos_platform.analysis_topics import topic as analysis_topic
from sos_platform.duckdb_spill import SpillBudget, order_statistics
from sos_platform.ml_demand_inputs import (
    DEMAND_TIMEZONE,
    DEMAND_TOPIC,
    RECENT_DEMAND_SOURCE,
    WEATHER_FORECAST_API,
    WEATHER_FORECAST_SOURCE,
    calendar_days,
    demand_inputs,
    recent_demand,
    weather_hours,
)
from sos_platform.ml_demand_training import DEMAND_PARAMS, demand_regression_record, train_demand
from sos_platform.ml_if_config import (
    DEFAULT_IF_CONFIG,
    IF_MAX_ESTIMATORS,
    IF_MAX_RANDOM_STATE,
    IsolationForestConfig,
)
from sos_platform.ml_if_training import fit_if_training
from sos_platform.ml_inference import AnomalyScorer
from sos_platform.ml_input import NUMERIC
from sos_platform.ml_model_package import (
    ESTIMATOR_FILE,
    MANIFEST_FILE,
    MAX_ESTIMATOR_BYTES,
    MAX_MANIFEST_BYTES,
    package_demand_model,
    package_numeric_anomaly_model,
    package_url_classifier,
    read_manifest,
)
from sos_platform.ml_numeric_matrix import feature_matrix
from sos_platform.ml_outputs import ANOMALY_SCORE_V1, PCA_ALGORITHM, REGRESSION_ALGORITHM
from sos_platform.ml_pca_runtime import fit_pca
from sos_platform.ml_staged_matrix import (
    fit_staged_medians,
    staged_model_input,
    write_feature_matrix,
)
from sos_platform.ml_temporal_split import select_temporal_partition, utc_observation_time
from sos_platform.ml_training_evidence import feature_training_profile, training_score_summary
from sos_platform.ml_url_training import ALGORITHMS, compare
from sos_platform.mlflow_client import MLflowClient
from sos_platform.mlflow_config import MLflowSettings
from sos_platform.mlflow_errors import MLflowDeliveryError
from sos_platform.mlflow_registry import REGISTRY_PREFIXES
from sos_platform.production_presets import default_production
from sos_platform.score_files import ScoreWriter, quantile_threshold_file, summarize_scores

TIMESTAMP = "ts"


class ProductionConfig(Config):
    topic: str = Field(description="생산할 모델의 SOS 분석 주제 ID")
    algorithm: str = Field(default="isolation_forest", description="isolation_forest 또는 pca_reconstruction")
    pca_variance_fraction: float = Field(default=0.9, gt=0, lt=1, description="PCA 학습 분산 유지 비율")
    features: list[str] | None = Field(default=None, description="모델 입력 특성. 생략하면 주제의 기본 생산 예시")
    feature_metadata: dict[str, dict[str, str]] | None = Field(default=None, description="생산 입력의 명시적 의미·단위·표시 정의")
    data_path: str = Field(description="CSV·Parquet 경로. ts(UTC 오프셋 포함)와 선택한 입력 특성이 필요하다.")
    registered_model: str | None = Field(
        default=None, description="등록할 MLflow 모델 이름. 생략하면 주제와 알고리즘으로 이름을 정합니다",
    )
    train_fraction: float = Field(default=0.6, gt=0, lt=1, description="시간순 Train 구간 비율")
    calibration_fraction: float = Field(default=0.2, gt=0, lt=1, description="Train 다음 Calibration 구간 비율")
    train_end: str | None = Field(default=None, description="명시적 학습 종료 경계(UTC 오프셋 포함). calibration_end와 함께 사용")
    calibration_end: str | None = Field(default=None, description="명시적 기준 설정 종료 경계(UTC 오프셋 포함)")
    alert_fraction: float = Field(default=0.005, gt=0, lt=1, description="Calibration 점수로 정하는 판정 비율")
    n_estimators: int = Field(default=DEFAULT_IF_CONFIG.n_estimators, ge=1, le=IF_MAX_ESTIMATORS)
    max_samples: int | None = Field(default=None, ge=2, description="트리마다 뽑는 학습 행 수. 생략하면 scikit-learn의 auto(최대 256)")
    random_state: int = Field(default=DEFAULT_IF_CONFIG.random_state, ge=0, le=IF_MAX_RANDOM_STATE)
    log_scale: bool = Field(
        default=False,
        description="Isolation Forest 입력을 부호를 유지한 log1p로 바꿔 학습한다. 입력 데이터와 학습 분포는 원래 단위를 유지한다",
    )
    memory_mib: int = Field(
        default=2048, ge=256,
        description="외부 정렬·집계의 메모리 예산(MiB). 이 중 일부만 DuckDB에 주고 넘치면 디스크로 Spill한다",
    )
    stage_mib: int = Field(
        default=51200, ge=64,
        description="Run 임시 디렉터리에서 외부 정렬이 쓸 수 있는 디스크 크기(MiB)",
    )
    connect_to_sos: bool = Field(default=True, description="MLflow 등록 후 SOS에 고정 버전을 연결한다. 공급 CLI로 연결할 예정이면 false로 지정한다")
    registry_key: str = Field(default="default", description="연결한 판본을 관리할 SOS 모델 그룹")


def _production_topic(topic_id: str) -> dict:
    """분석 목적을 확인하고 이 생산 Pipeline의 기록 이름을 정한다."""
    found = analysis_topic(topic_id)
    if found is None:
        raise Failure(f"알 수 없는 분석 주제입니다: {topic_id}")
    slug = topic_id.replace("_", "-")
    return {
        **found,
        "producer": f"dagster:{topic_id}_production",
        "experiment": f"{slug}-production",
        "default_model": f"{slug}-if",
        "slug": slug,
    }


def _pin_input(path: str, stage: Path) -> tuple[Path, str]:
    """입력 파일을 Run 임시 디렉터리로 복사하며 해시한다. Run은 이 사본만 읽는다.

    원본 경로의 파일이 Run 도중 바뀌어도 학습·평가는 고정한 사본을 쓰고, 기록하는 SHA-256은 그 사본의
    값이다. 읽기 전용 마운트는 호스트 쪽 변경까지 막지 않는다.
    """
    source = Path(path)
    suffix = source.suffix.lower()
    if suffix not in (".csv", ".parquet"):
        raise Failure("data_path는 .csv 또는 .parquet이어야 합니다.")
    if not source.is_file():
        raise Failure("data_path는 Run 환경에서 읽을 수 있는 파일이어야 합니다.")
    pinned = stage / f"source{suffix}"
    digest = hashlib.sha256()
    with source.open("rb") as reader, pinned.open("wb") as writer:
        for chunk in iter(lambda: reader.read(1_048_576), b""):
            digest.update(chunk)
            writer.write(chunk)
    return pinned, digest.hexdigest()


def _scan(path: Path) -> pl.LazyFrame:
    return pl.scan_parquet(path) if path.suffix == ".parquet" else pl.scan_csv(path)


def _nearest_rank(count: int, fraction: float) -> int:
    """오름차순 순위 중 분위 위치에 가장 가까운 순위(반올림)."""
    return math.floor((count - 1) * fraction + 0.5)


def _score_partition(model: AnomalyScorer, scan: pl.LazyFrame, path: Path,
                     features: list[str]) -> int:
    """구간을 배치로 읽어 이상 점수를 파일에 쓴다. 결측은 학습 중앙값으로 대체하고 무한값은 거부한다."""
    with ScoreWriter(path) as writer:
        for frame in scan.select(features).collect_batches(
            chunk_size=8192, maintain_order=True,
        ):
            try:
                values = feature_matrix(frame, features, missing_policy="train_median")
            except ValueError as exc:
                raise Failure(f"입력 Feature: {exc}") from exc
            writer.write(model.score_anomalies(values))
    return writer.count


@op(description="시간순 Train·Calibration·Test로 나누어 선택한 이상 탐지 모델을 학습하고, Calibration 점수로 판정 기준을 정해 Test 구간을 평가합니다. 결과를 SOS 모델 패키지로 만듭니다.")
def train_and_evaluate(context: OpExecutionContext, config: ProductionConfig) -> dict:
    """입력 크기와 관계없이 같은 경로로 생산한다.

    입력 파일은 Run 임시 디렉터리에 복사·해시해 고정하고 그 사본만 배치로 읽는다. 시간 경계는 외부 정렬로 정하고, 학습 행렬은
    디스크 Memmap에 기록하며, Calibration·Test 점수는 배치로 계산해 파일에서 임계값·평가를 구한다.
    모델 적합(fit)이 요구하는 메모리만 알고리즘의 실행 조건으로 남는다.
    """
    if config.algorithm not in {"isolation_forest", PCA_ALGORITHM}:
        raise Failure("지원하지 않는 이상 탐지 알고리즘입니다.")
    if config.algorithm != "isolation_forest" and (config.log_scale or config.max_samples is not None):
        raise Failure("log_scale·max_samples는 isolation_forest에만 적용됩니다.")
    if (config.train_end is None) != (config.calibration_end is None):
        raise Failure("시간 경계는 train_end와 calibration_end를 함께 지정하세요.")
    explicit = config.train_end is not None
    if not explicit and config.train_fraction + config.calibration_fraction >= 1:
        raise Failure("train_fraction + calibration_fraction은 1보다 작아야 합니다.")
    production = _production_topic(config.topic)
    if config.features is None:
        preset = default_production(config.topic)
        if preset is None or preset.output_type != ANOMALY_SCORE_V1:
            raise Failure("이 생산 Pipeline의 기본 입력 예시가 없습니다. features를 직접 지정하세요.")
        features = list(preset.features)
    else:
        features = list(config.features)
    if not features or len(set(features)) != len(features) or any(not name.strip() for name in features):
        raise Failure("입력 특성은 비어 있지 않고 서로 달라야 합니다.")
    stage_root = os.getenv("SOS_PIPELINE_STAGE_DIR")
    if stage_root:
        Path(stage_root).mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix=f"{production['slug']}-production-", dir=stage_root) as directory:
        stage = Path(directory)
        pinned, data_sha256 = _pin_input(config.data_path, stage)
        source = _scan(pinned)
        schema = source.collect_schema()
        missing = [name for name in (TIMESTAMP, *features) if name not in schema]
        if missing:
            raise Failure("필수 컬럼 없음: " + ", ".join(missing[:12]))
        if any(schema[name] not in NUMERIC for name in features):
            raise Failure("이상 탐지 입력 Feature는 숫자형이어야 합니다.")
        budget = SpillBudget(
            stage=stage, memory_mib=config.memory_mib, max_stage_bytes=config.stage_mib * 1024 * 1024,
            stage_error="SOS-ML-TRAIN-STAGE-LIMIT", capacity_error="SOS-ML-TRAIN-CAPACITY",
        )
        staged_path = stage / "input.parquet"
        source.select(TIMESTAMP, *features).sink_parquet(staged_path)
        staged = pl.scan_parquet(staged_path)
        events_path = stage / "events.parquet"
        if explicit:
            try:
                bounds = {
                    "timestamp_column": TIMESTAMP,
                    "train_end": datetime.fromisoformat(config.train_end),
                    "calibration_end": datetime.fromisoformat(config.calibration_end),
                }
            except ValueError as exc:
                raise Failure("시간 경계를 ISO 8601 시각으로 지정하세요.") from exc
        else:
            staged.select(
                utc_observation_time(staged, TIMESTAMP).dt.epoch("ms").alias("event_ms")
            ).sink_parquet(events_path)
            count, invalid = pl.scan_parquet(events_path).select(
                pl.len(), pl.col("event_ms").null_count(),
            ).collect(engine="streaming").row(0)
            if invalid or count < 3:
                raise Failure("ts의 UTC 오프셋·유효값·행 수를 확인하세요.")
            train_ms, calibration_ms = order_statistics(
                events_path, "event_ms",
                [_nearest_rank(count, config.train_fraction),
                 _nearest_rank(count, config.train_fraction + config.calibration_fraction)],
                budget,
            )
            # 경계 시각의 행은 앞 구간에 둔다(경계는 다음 구간의 시작 시각).
            bounds = {
                "timestamp_column": TIMESTAMP,
                "train_end": datetime.fromtimestamp(train_ms / 1000, tz=UTC) + timedelta(milliseconds=1),
                "calibration_end": datetime.fromtimestamp(calibration_ms / 1000, tz=UTC)
                + timedelta(milliseconds=1),
            }
        try:
            train_scan, split = select_temporal_partition(staged, partition="train", **bounds)
            calibration_scan, _ = select_temporal_partition(staged, partition="calibration", **bounds)
            test_scan, _ = select_temporal_partition(staged, partition="test", **bounds)
            train = write_feature_matrix(
                train_scan, features, stage / "train.float64", missing_policy="train_median",
            )
        except ValueError as exc:
            raise Failure(f"시간 분할 실패: {exc}") from exc

        if config.algorithm == PCA_ALGORITHM:
            preprocessing = fit_staged_medians(train, features)
            transformed = staged_model_input(train, preprocessing, stage=stage)
            model = fit_pca(transformed, preprocessing, config.pca_variance_fraction)
            summary, _ = training_score_summary(model, transformed, budget)
            profile = feature_training_profile(transformed, features)
            del transformed
        else:
            config_params = IsolationForestConfig(
                n_estimators=config.n_estimators, random_state=config.random_state,
                max_samples=DEFAULT_IF_CONFIG.max_samples if config.max_samples is None else config.max_samples,
            )
            try:
                fitted = fit_if_training(train, features, config_params, budget, staged=True,
                                         log_scale=config.log_scale)
            except ValueError as exc:
                raise Failure(f"모델 학습: {exc}") from exc
            model, summary, profile = fitted.model, fitted.score_summary, fitted.feature_profile
        _score_partition(model, calibration_scan, stage / "calibration-scores.parquet", features)
        threshold = quantile_threshold_file(
            stage / "calibration-scores.parquet", config.alert_fraction, budget,
        )
        _score_partition(model, test_scan, stage / "test-scores.parquet", features)
        test_evaluation = summarize_scores(stage / "test-scores.parquet", threshold=threshold)
        del train
    rows = {key: split[f"{key}_rows"] for key in ("train", "calibration", "test")}
    files = package_numeric_anomaly_model(
        model,
        feature_dtypes=[str(schema[name]) for name in features],
        feature_metadata=config.feature_metadata,
        training_score_summary=summary,
        feature_training_profile=profile,
        training={
            "producer": production["producer"],
            "data_reference": config.data_path,
            "data_sha256": data_sha256,
            "rows": rows,
            "evaluation": {
                "temporal_split": {
                    "timestamp_column": TIMESTAMP,
                    "train_end": split["train_end"],
                    "calibration_end": split["calibration_end"],
                },
                "alert_fraction": config.alert_fraction,
                "calibration_threshold": threshold,
                "test": test_evaluation,
            },
        },
    )
    context.log.info(
        "학습 %d행 · Calibration %d행 · Test %d행 · Test 판정 비율 %.4f",
        rows["train"], rows["calibration"], rows["test"], test_evaluation["alert_rate"],
    )
    return {
        "topic": config.topic,
        "registered_model": config.registered_model or (production["slug"] + "-pca" if config.algorithm == PCA_ALGORITHM else production["default_model"]),
        "algorithm": config.algorithm,
        "connect_to_sos": config.connect_to_sos,
        "registry_key": config.registry_key,
        "files": files,
        "params": {
            "algorithm": config.algorithm,
            **({"variance_fraction": config.pca_variance_fraction} if config.algorithm == PCA_ALGORITHM
               else {"n_estimators": config.n_estimators, "random_state": config.random_state,
                     "max_samples": config.max_samples or DEFAULT_IF_CONFIG.max_samples,
                     "log_scale": config.log_scale}),
            **({"train_end": split["train_end"], "calibration_end": split["calibration_end"]}
               if explicit else {"train_fraction": config.train_fraction,
                                 "calibration_fraction": config.calibration_fraction}),
            "alert_fraction": config.alert_fraction,
        },
        "metrics": {
            "training_score_mean": summary["score_mean"],
            "calibration_threshold": threshold,
            "test_alert_rate": test_evaluation["alert_rate"],
            "test_predicted_anomalies": test_evaluation["predicted_anomalies"],
        },
        "rows": rows,
    }


def _mlflow() -> MLflowClient:
    settings = MLflowSettings.from_env()
    if settings is None:
        raise Failure("SOS_MLFLOW_TRACKING_URI가 필요합니다.")
    return MLflowClient(settings)


def _experiment(client: MLflowClient, name: str) -> str:
    try:
        found = client.get("experiments/get-by-name", {"experiment_name": name})
        return found["experiment"]["experiment_id"]
    except MLflowDeliveryError as exc:
        if not str(exc).startswith("SOS-MLFLOW-HTTP-404"):
            raise
    return client.post("experiments/create", {"name": name})["experiment_id"]


def _ensure_registered_model(client: MLflowClient, name: str) -> None:
    try:
        client.get("registered-models/get", {"name": name})
    except MLflowDeliveryError as exc:
        if not str(exc).startswith("SOS-MLFLOW-HTTP-404"):
            raise
        client.post("registered-models/create", {"name": name})


@op(description="학습·평가 기록과 모델 패키지를 MLflow Run에 남기고, 그 패키지를 MLflow 모델 버전으로 등록합니다.")
def register_in_mlflow(context: OpExecutionContext, produced: dict) -> dict:
    production = _production_topic(produced["topic"])
    if produced["registered_model"].startswith(tuple(REGISTRY_PREFIXES.values())):
        raise Failure("SOS가 소유한 모델 그룹 이름은 생산·공급 Registry 이름으로 사용할 수 없습니다.")
    client = _mlflow()
    started = int(time.time() * 1000)
    run = client.post("runs/create", {
        "experiment_id": _experiment(client, production["experiment"]),
        "run_name": f"{production['slug']}-{context.run_id[:8]}",
        "start_time": started,
        "tags": [
            {"key": "sos.producer", "value": produced.get("producer", production["producer"])},
            {"key": "sos.topic", "value": produced["topic"]},
            {"key": "sos.algorithm", "value": produced.get("algorithm", "isolation_forest")},
            {"key": "dagster.run_id", "value": context.run_id},
        ],
    })["run"]["info"]
    run_id, artifact_uri = run["run_id"], run["artifact_uri"]
    prefix = "mlflow-artifacts:/"
    if not artifact_uri.startswith(prefix):
        raise Failure("MLflow 서버가 아티팩트를 프록시하도록(--artifacts-destination) 설정해야 합니다.")
    client.post("runs/log-batch", {
        "run_id": run_id,
        "params": [{"key": key, "value": str(value)} for key, value in produced["params"].items()],
        "metrics": [
            {"key": key, "value": float(value), "timestamp": started, "step": 0}
            for key, value in produced["metrics"].items()
        ],
    })
    for name in (MANIFEST_FILE, ESTIMATOR_FILE):
        client.put_artifact(f"{artifact_uri[len(prefix):]}/sos_model/{name}", produced["files"][name])
    client.post("runs/update", {"run_id": run_id, "status": "FINISHED",
                                "end_time": int(time.time() * 1000)})
    name = produced["registered_model"]
    _ensure_registered_model(client, name)
    version = client.post("model-versions/create", {
        "name": name, "source": artifact_uri + "/sos_model", "run_id": run_id,
        "description": f"{production['name']} {produced.get('algorithm', 'isolation_forest')}. SOS 모델 패키지.",
    })["model_version"]["version"]
    for _ in range(60):
        entry = client.get("model-versions/get", {"name": name, "version": version})["model_version"]
        if entry.get("status") == "READY":
            break
        time.sleep(1)
    else:
        raise Failure("MLflow 모델 버전이 READY 상태가 되지 않았습니다.")
    context.log_event(AssetMaterialization(
        asset_key=f"{produced['topic']}_model",
        metadata={
            "registered_model": name,
            "version": version,
            "run_id": run_id,
            **{key: MetadataValue.float(float(value)) for key, value in produced["metrics"].items()},
        },
    ))
    return {
        "registered_model": name, "version": version, "run_id": run_id,
        "connect_to_sos": produced["connect_to_sos"], "registry_key": produced["registry_key"],
        "topic": produced["topic"], "algorithm": produced.get("algorithm", "isolation_forest"),
    }


def _sos(method: str, path: str, token: str, body: dict | None = None,
         key: str | None = None) -> dict:
    headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
    if key:
        headers["Idempotency-Key"] = key
    request = Request(
        os.environ["SOS_API_URL"].rstrip("/") + path, method=method, headers=headers,
        data=json.dumps(body).encode() if body is not None else None,
    )
    try:
        with urlopen(request, timeout=30) as response:
            return json.loads(response.read())
    except HTTPError as exc:
        raise Failure(f"SOS API {path} 실패: HTTP {exc.code} {exc.read()[:300].decode(errors='replace')}") from exc


def _finished(item: dict, token: str, label: str) -> dict:
    """SOS Job이 끝날 때까지 기다린다. Dagster Run을 종료하면 대기 중인 Job도 취소를 요청하며 실제 중단은 SOS가 확정한다."""
    try:
        while item["status"] in ("Queued", "Running"):
            time.sleep(2)
            item = _sos("GET", f"/api/jobs/{item['id']}", token)
    finally:
        if item["status"] in ("Queued", "Running"):
            _sos("POST", f"/api/jobs/{item['id']}/cancel", token)
    if item["status"] != "Succeeded":
        raise Failure(f"{label} {item['status']}: {item.get('error_code')} {item.get('error')}")
    return item


@op(description="등록한 MLflow 모델 버전을 SOS에 연결하도록 요청하고, SOS가 패키지를 검증해 Model Revision을 게시할 때까지 기다립니다.")
def connect_to_sos(context: OpExecutionContext, registered: dict) -> None:
    label = f"{registered['registered_model']} v{registered['version']}"
    if not registered["connect_to_sos"]:
        context.log.info("SOS 연결을 요청하지 않았습니다. MLflow 모델 버전 %s", label)
        return
    token = os.getenv("SOS_SUPPLY_TOKEN")
    if not os.getenv("SOS_API_URL") or not token:
        raise Failure(
            "SOS 연결에는 SOS_API_URL과 SOS_SUPPLY_TOKEN(automation 서비스 계정)이 필요합니다. "
            f"MLflow 등록은 완료됐습니다: {label}"
        )
    item = _finished(_sos("POST", "/api/ml/models/imports", token, {
        "mlflow_model": registered["registered_model"],
        "mlflow_version": registered["version"],
        "registry_key": registered["registry_key"],
        "topic_id": registered["topic"],
        "algorithm": registered.get("algorithm", "isolation_forest"),
    }, key=f"dagster-{registered['run_id']}"), token, "SOS 모델 연결")
    context.log_event(AssetMaterialization(
        asset_key="sos_model_revision",
        metadata={"model_revision_id": item["result"]["model_revision_id"],
                  "import_job_id": item["id"], "mlflow_version": registered["version"]},
    ))


@job(
    executor_def=in_process_executor,
    description=(
        "이상 탐지 주제의 모델 생산. 설정의 topic이 정한 입력 Feature로 학습·평가하고 MLflow 모델 버전으로 "
        "등록한 뒤 SOS에 연결한다. Run마다 새 MLflow Run·모델 버전을 만든다."
    ),
)
def anomaly_production():
    connect_to_sos(register_in_mlflow(train_and_evaluate()))


class URLProductionConfig(Config):
    train_path: str
    test_path: str
    calibration_start: str
    false_positive_rate: float = Field(default=0.001, gt=0, lt=1)
    algorithms: list[str] = Field(default_factory=lambda: list(ALGORITHMS))
    registered_model: str = "phishing-url-classifier"
    registry_key: str = "phishing-url"
    connect_to_sos: bool = False


@op(description="URL 모델의 시간순 학습과 설정·신규 URL 평가를 수행한다.")
def train_url_classifier(context: OpExecutionContext, config: URLProductionConfig) -> dict:
    if not config.algorithms or any(a not in ALGORITHMS for a in config.algorithms):
        raise Failure("지원하는 URL 분류 알고리즘을 지정하세요.")
    with TemporaryDirectory() as directory:
        stage = Path(directory)
        (stage / "train").mkdir()
        (stage / "test").mkdir()
        train, train_digest = _pin_input(config.train_path, stage / "train")
        test, test_digest = _pin_input(config.test_path, stage / "test")
        estimator, report, _ = compare(
            train, test, calibration_start=date.fromisoformat(config.calibration_start),
            false_positive_rate=config.false_positive_rate, algorithms=tuple(config.algorithms),
        )
    algorithm = report["selected_algorithm"]
    result = report["algorithms"][algorithm]
    files = package_url_classifier(
        estimator, algorithm, feature="url", labels=["정상", "피싱"],
        threshold=result["threshold"],
        training={"producer": "dagster:url_classification", "data_sha256": train_digest,
                  "data_reference": config.train_path,
                  "evaluation": {**report, "test_data_sha256": test_digest}},
    )
    return {
        "topic": "phishing_url_detection", "algorithm": algorithm, "files": files,
        "params": {"algorithm": algorithm, "threshold": result["threshold"]},
        "metrics": {f"test_{key}": value for key, value in result["test"].items()},
        "registered_model": config.registered_model, "connect_to_sos": config.connect_to_sos,
        "registry_key": config.registry_key,
    }


@job(executor_def=in_process_executor, description="피싱 URL 분류 모델 생산·MLflow 등록·선택적 SOS 연결")
def url_classification_production():
    connect_to_sos(register_in_mlflow(train_url_classifier()))


class DemandProductionConfig(Config):
    data_paths: list[str] = Field(description="준비한 전국 전력수요 Parquet 경로. 학습 기간과 평가 기간을 함께 지정한다")
    regions_path: str = Field(description="준비한 지역별 전력 사용량 Parquet 경로")
    evaluation_start: str = Field(description="평가 기간의 첫 날짜(YYYY-MM-DD). 이전 기록으로만 학습한다")
    refit: bool = Field(default=False, description="평가를 마친 뒤 평가 기간까지 넣어 다시 학습한다. 앞으로의 수요를 전망하는 모델에 쓴다")
    registered_model: str = "power-demand-regression"
    registry_key: str = "power-demand"
    connect_to_sos: bool = False


@op(description="전력수요 모델을 평가 시작일 이전 기록으로 학습하고 이후 기록으로 평가합니다.")
def train_power_demand(context: OpExecutionContext, config: DemandProductionConfig) -> dict:
    with TemporaryDirectory() as directory:
        pinned = []
        for index, path in enumerate([*config.data_paths, config.regions_path]):
            stage = Path(directory) / str(index)
            stage.mkdir()
            pinned.append(_pin_input(path, stage))
        try:
            *national, regions = [pl.read_parquet(path) for path, _ in pinned]
            estimator, report = train_demand(pl.concat(national).sort(TIMESTAMP), regions, evaluation_start=date.fromisoformat(config.evaluation_start),
                                            refit=config.refit)
        except (ValueError, pl.exceptions.PolarsError) as exc:
            raise Failure(f"전력수요 학습: {exc}") from exc
    shares = report["region_shares"]
    context.log.info("평가 %d시간 · 평균 절대 백분율 오차 %.4f · %d년 지역 비중 오차 %.4f", report["test"]["rows"],
                     report["test"]["mean_absolute_percentage_error"], shares["year"], shares["mean_absolute_percentage_error"])
    return {
        "topic": DEMAND_TOPIC, "algorithm": REGRESSION_ALGORITHM,
        "files": package_demand_model(
            estimator, params=DEMAND_PARAMS, regression=demand_regression_record(),
            training={"producer": "dagster:power_demand_production", "rows": report["rows"],
                      "data_reference": ", ".join([*config.data_paths, config.regions_path]),
                      "data_sha256": ", ".join(digest for _, digest in pinned), "evaluation": report}),
        "params": {"algorithm": REGRESSION_ALGORITHM, "evaluation_start": config.evaluation_start,
                   "refit": config.refit, **DEMAND_PARAMS},
        "metrics": {**{f"test_{key}": value for key, value in report["test"].items()},
                    "region_share_mean_absolute_percentage_error": shares["mean_absolute_percentage_error"]},
        "registered_model": config.registered_model, "connect_to_sos": config.connect_to_sos,
        "registry_key": config.registry_key,
    }


@job(executor_def=in_process_executor, description="전력수요 예측 모델 생산·MLflow 등록·선택적 SOS 연결")
def power_demand_production():
    connect_to_sos(register_in_mlflow(train_power_demand()))


class DemandOutlookConfig(Config):
    days: int = Field(default=7, ge=1, le=14, description="오늘 다음에 전망할 날짜 수")
    recent_days: int = Field(default=7, ge=1, le=14, description="전망 앞에 이을 지난 날짜 수")


@op(description="일기예보로 오늘부터의 모델 입력을 만들고 최근 실제 수요를 이어 제공 모델의 전망을 교체합니다.")
def publish_power_demand_outlook(context: OpExecutionContext, config: DemandOutlookConfig) -> None:
    token = os.getenv("SOS_SUPPLY_TOKEN")
    if not os.getenv("SOS_API_URL") or not token:
        raise Failure("전망에는 SOS_API_URL과 SOS_SUPPLY_TOKEN(automation 서비스 계정)이 필요합니다.")
    offered = [item["model"]["id"] for item in _sos("GET", f"/api/ml/offered-models?topic_id={DEMAND_TOPIC}", token)["items"]]
    # 전망은 모델을 소유한 계정만 등록한다.
    owned = [model for model in offered if _sos("GET", f"/api/ml/models/{model}/offering", token)["owned"]]
    if not owned:
        raise Failure(f"이 자동화 계정이 제공 중인 모델이 없습니다: {DEMAND_TOPIC}")
    zone = ZoneInfo(DEMAND_TIMEZONE)
    start = datetime.now(zone).date()
    end = start + timedelta(days=config.days)
    try:
        frame = demand_inputs(calendar_days(start, end), weather_hours(WEATHER_FORECAST_API, start, end))
    except (OSError, ValueError) as exc:
        raise Failure(f"일기예보 입력: {exc}") from exc
    # 입력 표의 시각은 한국 표준시를 +00:00으로 적은 값이다. 전망에는 실제 시간대를 붙인다.
    inputs = [{"at": row.pop(TIMESTAMP).replace(tzinfo=zone).isoformat(), "features": row}
              for row in frame.to_dicts()]
    outlook = {"source": WEATHER_FORECAST_SOURCE, "inputs": inputs, "recent": []}
    try:
        recent = recent_demand(start - timedelta(days=config.recent_days), start)
        outlook["recent"] = [{"at": datetime.combine(day, clock(hour), zone).isoformat(), "value": value}
                             for day, hour, value in recent.select("day", "hour", "demand").iter_rows()]
        outlook["source"] = f"{RECENT_DEMAND_SOURCE} · {WEATHER_FORECAST_SOURCE}"
    except (OSError, ValueError) as exc:
        # 지난 수요를 받지 못해도 전망은 그대로 계산할 수 있다.
        context.log.warning("최근 수요 조회 실패: %s", exc)
    for model in owned:
        _sos("PUT", f"/api/ml/models/{model}/offering/outlook", token, outlook)
    context.log_event(AssetMaterialization(
        asset_key="power_demand_outlook",
        metadata={"model_revision_ids": ", ".join(owned), "first_day": str(start), "last_day": str(end), "hours": len(inputs),
                  "recent_hours": len(outlook["recent"])},
    ))


@job(executor_def=in_process_executor, description="일기예보로 계산하는 전력수요 전망")
def power_demand_outlook():
    publish_power_demand_outlook()


# 모델을 제공한 설치에서 켠다. 처음에는 꺼져 있다.
power_demand_outlook_schedule = ScheduleDefinition(
    name="power_demand_outlook_schedule", job=power_demand_outlook,
    # 오늘의 실제 수요가 전망과 이어지도록 세 시간마다 교체한다.
    cron_schedule="10 */3 * * *", execution_timezone=DEMAND_TIMEZONE,
)


class PreparedPackageConfig(Config):
    topic: str = Field(description="연결할 모델의 분석 주제")
    package_dir: str = Field(description="이미 생산한 sos_model.json 및 estimator.skops의 디렉터리")
    registered_model: str = Field(description="아직 등록하지 않은 패키지의 MLflow 모델 이름")
    registry_key: str = Field(description="SOS 모델 그룹")
    connect_to_sos: bool = True


@op(description="이미 생산한 모델 패키지를 재학습 없이 등록할 수 있도록 읽습니다.")
def read_prepared_model_package(context: OpExecutionContext, config: PreparedPackageConfig) -> dict:
    _production_topic(config.topic)
    source = Path(config.package_dir)
    files = {}
    for name, limit in ((MANIFEST_FILE, MAX_MANIFEST_BYTES), (ESTIMATOR_FILE, MAX_ESTIMATOR_BYTES)):
        with (source / name).open("rb") as handle:
            files[name] = handle.read(limit + 1)
        if not files[name] or len(files[name]) > limit:
            raise Failure(f"모델 패키지 파일 크기를 확인하세요: {name}")
    manifest = read_manifest(files[MANIFEST_FILE])
    # 원래 모델의 생산·평가 기록과 바이너리는 변경하지 않는다. 연결 시 SOS가 실제 복원 조건을 판단한다.
    context.log.info("기존 %s 모델 패키지 등록 요청", manifest["algorithm"])
    return {"topic": config.topic, "algorithm": manifest["algorithm"],
            "registered_model": config.registered_model, "registry_key": config.registry_key,
            "connect_to_sos": config.connect_to_sos, "files": files,
            "params": {"algorithm": manifest["algorithm"], **manifest["params"]},
            "metrics": {}, "producer": "dagster:prepared_model_supply"}


@job(executor_def=in_process_executor, description="기존 모델 패키지의 MLflow 등록과 선택적 SOS 연결")
def prepared_model_supply():
    connect_to_sos(register_in_mlflow(read_prepared_model_package()))


defs = Definitions(jobs=[
    anomaly_production, url_classification_production, power_demand_production, power_demand_outlook,
    prepared_model_supply,
], schedules=[power_demand_outlook_schedule])
