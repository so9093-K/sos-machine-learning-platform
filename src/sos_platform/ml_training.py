"""모델 학습의 명시적 데이터 판본·입력 선택과 알고리즘 계산 연결."""

import hashlib
import os
from contextlib import contextmanager, nullcontext
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np

from .datasets import pinned_scan_dataset
from .errors import PlatformError
from .execution_budget import ExecutionBudget
from .feature_metadata import dataset_feature_metadata, merge_feature_metadata
from .ml_if_config import IsolationForestConfig
from .ml_if_training import fit_isolation_forest_bundle
from .ml_input import INTEGER_DTYPES, NUMERIC, TRAINING_SELECTION
from .ml_sampling import canonical_sorted_batches
from .ml_staged_matrix import write_feature_matrix
from .ml_temporal_split import split_training_source
from .schemas import MLTemporalSplitSpec, MLTrainingInputPolicy


def training_matrix(
    store,
    dataset: dict,
    features: list[str],
    *,
    input_policy: MLTrainingInputPolicy,
    worker_memory_mib: int | None = None,
    missing_policy: str = "reject",
    temporal_split: MLTemporalSplitSpec | None = None,
) -> tuple[np.ndarray, dict]:
    """행 수·Seed가 지정된 부분집합(sample)을 Worker 예산 안에서 결정적으로 선택한다.

    전체 행(all)은 디스크 기반 `staged_all_training_matrix`가 맡는다.

    Args:
        store: 원본 Dataset 저장소.
        dataset: 고정 판본 Dataset 참조.
        features: 순서가 확정된 숫자형 Feature 목록.
        input_policy: 행 수·Seed가 지정된 부분집합 정책.
        worker_memory_mib: Worker RSS 예산. 없으면 실행 환경에서 읽는다.

    Returns:
        정렬된 float64 학습 행렬과 실제 입력 선택 근거.

    Raises:
        ValueError: Dataset 값·행 수나 입력 선택 조건이 올바르지 않을 때.
        PlatformError: 요청한 학습 규모를 Worker 자원에서 수용할 수 없을 때.
    """
    if not features or len(set(features)) != len(features):
        raise ValueError("Training features must be nonempty and distinct")
    if missing_policy not in ("reject", "train_median"):
        raise ValueError("Unsupported training missing policy")
    if temporal_split is not None and temporal_split.timestamp_column in features:
        raise ValueError("Temporal split timestamp cannot be a training feature")
    if input_policy.mode != "sample" or input_policy.rows is None:
        raise ValueError("training_matrix selects an explicit sample")
    budget_mib = (
        ExecutionBudget.from_env().max_rss_mib
        if worker_memory_mib is None
        else worker_memory_mib
    )
    if budget_mib <= 0:
        raise ValueError("Training memory budget must be positive")
    # 행렬·점수·모델·Reader 객체를 함께 고려하므로 원본 행렬에는 일부만 할당.
    matrix_byte_budget = int(budget_mib * 1024 * 1024) // 8
    per_row_budget = len(features) * 8 + 64
    capacity_rows = matrix_byte_budget // per_row_budget
    if capacity_rows < 2:
        raise PlatformError("SOS-ML-TRAIN-CAPACITY")

    target_rows = input_policy.rows
    if target_rows > capacity_rows:
        raise PlatformError("SOS-ML-TRAIN-CAPACITY")
    chunk_rows = max(1, min(8192, (matrix_byte_budget // 4) // (len(features) * 8)))
    capacity = min(target_rows, chunk_rows)
    selected = np.empty((capacity, len(features)), dtype=np.float64)
    selected_priority = np.empty(capacity, dtype=np.uint64)
    selected_rows = 0
    source_rows = 0
    rng = np.random.default_rng(input_policy.seed)

    temporal_evidence = None
    with pinned_scan_dataset(store, dataset) as source:
        if temporal_split is not None:
            source, temporal_evidence = split_training_source(
                source,
                timestamp_column=temporal_split.timestamp_column,
                train_end=temporal_split.train_end,
                calibration_end=temporal_split.calibration_end,
            )
        schema = source.collect_schema()
        if any(name not in schema for name in features):
            raise ValueError("Unknown training feature")
        if any(schema[name] not in NUMERIC for name in features):
            raise ValueError("Only numeric training features are supported")
        scan = source.select(features)
        frames = canonical_sorted_batches(
            scan, features, schema, chunk_rows=chunk_rows, budget_mib=budget_mib
        )
        try:
            for frame in frames:
                source_rows += frame.height
                if missing_policy == "reject" and any(frame.null_count().row(0)):
                    raise ValueError("Training features contain null values")
                for name in features:
                    if schema[name] in INTEGER_DTYPES:
                        values = frame[name]
                        maximum, minimum = values.max(), values.min()
                        # 전부 null인 Batch는 극값이 None이다. Train 전체에는 값이
                        # 있을 수 있으므로 전처리 단계에서 결측 정책을 판단한다.
                        if (
                            (maximum is not None and maximum > 2**53)
                            or (minimum is not None and minimum < -(2**53))
                        ):
                            raise ValueError("Integer feature exceeds the exact float64 range")
                matrix = np.asarray(frame.to_numpy(), dtype=np.float64)
                if missing_policy == "reject" and not np.isfinite(matrix).all():
                    raise ValueError("Training features must be finite numeric values")
                if missing_policy == "train_median" and np.isinf(matrix).any():
                    raise ValueError("Training features contain infinity")
                priority = rng.integers(
                    0, np.iinfo(np.uint64).max, size=frame.height, dtype=np.uint64
                )
                incoming = min(frame.height, target_rows - selected_rows)
                if incoming:
                    needed = selected_rows + incoming
                    if needed > capacity:
                        capacity = min(target_rows, max(needed, capacity * 2))
                        grown = np.empty((capacity, len(features)), dtype=np.float64)
                        grown[:selected_rows] = selected[:selected_rows]
                        selected = grown
                        grown_priority = np.empty(capacity, dtype=np.uint64)
                        grown_priority[:selected_rows] = selected_priority[:selected_rows]
                        selected_priority = grown_priority
                    selected[selected_rows:needed] = matrix[:incoming]
                    selected_priority[selected_rows:needed] = priority[:incoming]
                    selected_rows = needed
                if selected_rows < target_rows or incoming == frame.height:
                    continue
                matrix = matrix[incoming:]
                priority = priority[incoming:]
                candidates = np.flatnonzero(priority < selected_priority[:selected_rows].max())
                if not candidates.size:
                    continue
                combined_priority = np.concatenate((
                    selected_priority[:selected_rows], priority[candidates]
                ))
                chosen = np.argpartition(combined_priority, target_rows - 1)[:target_rows]
                keep = np.zeros(target_rows, dtype=bool)
                keep[chosen[chosen < target_rows]] = True
                dropped = np.flatnonzero(~keep)
                replacements = candidates[chosen[chosen >= target_rows] - target_rows]
                selected[dropped] = matrix[replacements]
                selected_priority[dropped] = priority[replacements]
        finally:
            # 선택·검증 오류가 발생해도 DuckDB 연결과 Attempt Spill을 즉시 닫는다.
            close_frames = getattr(frames, "close", None)
            if close_frames is not None:
                close_frames()
    if source_rows < 2:
        raise ValueError("Training requires at least two rows")
    if source_rows < target_rows:
        raise ValueError("Sample rows exceed Dataset row count")

    # 학습 행렬은 Feature 순서로 정렬한다(입력 순서와 무관한 결과).
    order = np.lexsort(selected[:selected_rows].T[::-1])
    selected = np.ascontiguousarray(selected[order])
    selection = {
        "source_rows": source_rows,
        "selected_rows": len(selected),
        "method": TRAINING_SELECTION,
        "algorithm_version": TRAINING_SELECTION,
        "requested_rows": input_policy.rows,
        "seed": input_policy.seed,
        "selection_sha256": hashlib.sha256(selected.tobytes()).hexdigest(),
    }
    if temporal_evidence is not None:
        selection["temporal_split"] = temporal_evidence
    return selected, selection


@contextmanager
def staged_all_training_matrix(
    store,
    dataset: dict,
    features: list[str],
    *,
    missing_policy: str,
    temporal_split: MLTemporalSplitSpec | None,
):
    """모든 Train 행을 선택하되 행렬은 Attempt 전용 디스크에 유지한다.

    모델의 `all`은 일부를 임의로 버리지 않는다. Train 행 수와 실행 예산을
    선택 정책으로 혼동하지 않으며, 실제 RSS/Stage 한도는 Worker가 감시한다.

    Args:
        store: 핀 고정 Dataset을 읽는 Store.
        dataset: 불변 Dataset 참조.
        features: 순서 고정 Numeric Feature.
        missing_policy: reject 또는 train_median.
        temporal_split: 명시적인 Train 시간 경계 또는 None.

    Yields:
        (읽기 전용 정렬된 Memmap 행렬, 선택 근거).

    Raises:
        ValueError: 입력 컬럼, 타입, 결측 또는 행 수 불일치.
    """
    if not features or len(set(features)) != len(features):
        raise ValueError("Training features must be nonempty and distinct")
    if missing_policy not in ("reject", "train_median"):
        raise ValueError("Unsupported training missing policy")
    if temporal_split is not None and temporal_split.timestamp_column in features:
        raise ValueError("Temporal split timestamp cannot be a training feature")
    root = os.environ.get("POLARS_TEMP_DIR")
    if root is not None and (Path(root).is_symlink() or not Path(root).is_dir()):
        raise ValueError("Worker training Stage directory is unavailable")
    with TemporaryDirectory(prefix="all-input-", dir=root) as directory:
        stage = Path(directory)
        with pinned_scan_dataset(store, dataset) as source:
            evidence = None
            if temporal_split is not None:
                source, evidence = split_training_source(
                    source,
                    timestamp_column=temporal_split.timestamp_column,
                    train_end=temporal_split.train_end,
                    calibration_end=temporal_split.calibration_end,
                )
            schema = source.collect_schema()
            if any(name not in schema for name in features):
                raise ValueError("Unknown training feature")
            if any(schema[name] not in NUMERIC for name in features):
                raise ValueError("Only numeric training features are supported")
            raw_path = stage / "input.float64"
            raw = write_feature_matrix(
                source, features, schema, raw_path, missing_policy=missing_policy,
            )
            count = raw.shape[0]
        # all_rows_v1은 전체 행렬을 Feature 순서로 정렬한 뒤 학습한다.
        # NumPy 인덱스만 메모리에 보관하고 결과 행렬은 디스크에서 청크별 재배치한다.
        order = np.lexsort(raw.T[::-1])
        sorted_path = stage / "sorted.float64"
        selected = np.memmap(
            sorted_path, mode="w+", dtype=np.float64, shape=(count, len(features))
        )
        digest = hashlib.sha256()
        for start in range(0, count, 8192):
            end = min(start + 8192, count)
            selected[start:end] = raw[order[start:end]]
            digest.update(selected[start:end].tobytes())
        selected.flush()
        del raw
        raw_path.unlink()
        del order
        selection = {
            "source_rows": count,
            "selected_rows": count,
            "method": "all_rows",
            "algorithm_version": "all_rows_v1",
            "requested_rows": None,
            "seed": None,
            "selection_sha256": digest.hexdigest(),
        }
        if evidence is not None:
            selection["temporal_split"] = evidence
        yield selected, selection


def train_dataset(store, dataset: dict, spec: dict, pending: Path) -> dict:
    """자식 Worker에서 학습 입력을 확정하고 모델과 실행 근거를 기록한다."""
    if dataset["version"] != spec["dataset_version"]:
        raise ValueError("Dataset version mismatch")
    if spec["algorithm"] != "isolation_forest":
        raise ValueError("Unsupported model algorithm")
    features = spec["features"]
    metadata = merge_feature_metadata(dataset_feature_metadata(store, dataset, features),
                                      spec.get("feature_metadata"), features)
    config = IsolationForestConfig(**spec["params"])
    input_policy = MLTrainingInputPolicy.model_validate(spec["training_input"])
    temporal_spec = (
        MLTemporalSplitSpec.model_validate(spec["temporal_split"])
        if spec["temporal_split"] is not None else None
    )
    missing_policy = spec["missing_policy"]
    # Input selection은 모델링 의미이며 물리적인 데이터 적재 방식과 별개다.
    # all은 디스크 기반 전체 입력을, sample은 기존 결정적 선택 계약을 사용한다.
    if input_policy.mode == "all":
        selected_context = staged_all_training_matrix(
            store, dataset, features,
            missing_policy=missing_policy, temporal_split=temporal_spec,
        )
    else:
        selected_context = nullcontext(training_matrix(
            store, dataset, features, input_policy=input_policy,
            missing_policy=missing_policy, temporal_split=temporal_spec,
        ))
    with selected_context as (matrix, selection):
        with pinned_scan_dataset(store, dataset) as source:
            schema = source.collect_schema()
            feature_dtypes = [str(schema[name]) for name in features]
        # 현재 IF 적합은 실제 알고리즘 모듈에서 수행한다.
        fitted = fit_isolation_forest_bundle(matrix, features, config, pending,
                                              all_rows=input_policy.mode == "all")
    return {
        **fitted,
        "algorithm": spec["algorithm"],
        "dataset_version": dataset["version"],
        "features": features,
        "source_rows": selection["source_rows"],
        "training_selection": selection,
        "runtime": {
            **fitted["runtime"],
            "feature_dtypes": feature_dtypes,
            **({"feature_metadata": metadata} if metadata else {}),
            "training_missing_policy": missing_policy,
            "training_selection": selection,
        },
    }
