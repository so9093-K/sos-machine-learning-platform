"""불변 Dataset의 전체 또는 UTC 시간 구간을 신뢰된 Model Revision으로 점수화한다.

입력은 임시 Parquet에 Streaming Stage하고 일정 크기의 RecordBatch로 추론한다.
Scoring Result의 row_index는 결과 파일의 행 번호이지 원본 Dataset의 ID가 아니다.
"""

import math
from datetime import UTC
from pathlib import Path

import numpy as np
import polars as pl
import pyarrow.parquet as pq

from .datasets import pinned_scan_dataset
from .duckdb_spill import SpillBudget
from .feature_metadata import dataset_column_metadata
from .ml_if_preprocessing import MEDIAN_PREPROCESSING_MODES
from .ml_inference import predict_observations
from .ml_input import dataset_model_input_report, input_report_issues
from .ml_numeric_matrix import feature_matrix
from .ml_observation_identity import validate_observation_identity
from .ml_outputs import (
    ANOMALY_SCORE_V1,
    BINARY_CLASSIFICATION_V1,
    VALUE_PREDICTION_V1,
    revision_output_contract,
    score_column,
)
from .ml_runtime import load_model_revision
from .ml_score_statistics import score_statistics
from .ml_temporal_split import select_temporal_partition, utc_observation_time
from .result_staging import result_parts_dir, result_stage, result_stage_bytes
from .schemas import MLScoringTemporalScope
from .score_files import (
    ranking_metrics_file,
    score_histogram_file,
    summarize_scores,
    value_errors,
)
from .scoring_index import build_observation_index

SCORING_BATCH_ROWS = 10_000


def _scoring_scope(source: pl.LazyFrame, dataset: dict, model: dict, raw_scope: dict):
    """모델 학습과 같은 불변 데이터 판본·분할 정의만 선택한다."""
    scope = MLScoringTemporalScope.model_validate(raw_scope)
    if dataset["id"] != model["dataset_id"] or dataset["version"] != model["dataset_version"]:
        raise ValueError("Temporal Scoring requires the original training Dataset revision")
    training = model["runtime"].get("training_selection", {}).get("temporal_split")
    if not isinstance(training, dict):
        raise ValueError("Model Revision has no pinned temporal training split")
    expected = (
        training["timestamp_column"],
        training["train_end"],
        training["calibration_end"],
    )
    # 같은 순간의 서로 다른 UTC 오프셋도 호환된다.
    requested = (
        scope.timestamp_column,
        scope.train_end.astimezone(UTC).isoformat(),
        scope.calibration_end.astimezone(UTC).isoformat(),
    )
    if requested != expected:
        raise ValueError("Temporal Scoring must use Model Revision training boundaries")
    frame, evidence = select_temporal_partition(
        source,
        timestamp_column=scope.timestamp_column,
        train_end=scope.train_end,
        calibration_end=scope.calibration_end,
        partition=scope.partition,
    )
    return frame, evidence


def run_dataset_scoring(store, dataset: dict, spec: dict, pending: Path) -> dict:
    """신뢰된 모델로 대상 전체/보정·평가 구간을 분할 점수화해 Parquet에 게시한다.

    Args:
        store: 고정 Dataset·Model Revision을 조회하는 저장소.
        dataset: Job에 고정된 Dataset 판본.
        spec: 모델 판본과 선택적 UTC 기간, 레이블 컬럼.
        pending: Attempt가 전용으로 소유하는 미게시 결과 경로.

    Returns:
        dict: Scoring Result 영속 계약에 맞춘 점수 방향·행 수·근거.
    """
    if dataset["version"] != spec["dataset_version"]:
        raise ValueError("Scoring Dataset revision changed")
    model = store.get_model_revision(spec["model_revision_id"])
    if model is None or model["id"] != spec["model_revision_id"]:
        raise ValueError("Model Revision is unavailable")
    if model["owner_actor"] != spec["model_owner_actor"]:
        raise ValueError("Model ownership changed")
    contract = revision_output_contract(model)
    classification = contract.output_type == BINARY_CLASSIFICATION_V1
    regression = contract.output_type == VALUE_PREDICTION_V1
    if contract.output_type not in {ANOMALY_SCORE_V1, BINARY_CLASSIFICATION_V1, VALUE_PREDICTION_V1}:
        raise ValueError("Unsupported scoring output")
    score_field = score_column(contract.score_direction)
    features = model["features"]
    label = spec.get("label_column")
    identity_column = spec.get("observation_id_column")
    if label is not None and label in features:
        raise ValueError("Label column must not be a training feature")
    if identity_column is not None and (
        not isinstance(identity_column, str)
        or not identity_column
        or identity_column in features
        or identity_column == label
    ):
        raise ValueError("Observation identity column must be separate from ML features and label")
    temporal = spec.get("temporal_scope")
    selected_time = spec.get("observation_time_column")
    timestamp_column = temporal["timestamp_column"] if temporal else selected_time
    group_column = spec.get("observation_group_column")
    if group_column is not None and (not isinstance(group_column, str) or not group_column
            or group_column in (label, timestamp_column, identity_column)):
        raise ValueError("Observation group must be separate from label, time and identity")
    time_kind = None
    column_metadata = dataset_column_metadata(dataset)
    if selected_time is not None and (
        not isinstance(selected_time, str)
        or not selected_time
        or selected_time in features
        or selected_time == label
        or selected_time == identity_column
        or (temporal is not None and selected_time != temporal["timestamp_column"])
    ):
        raise ValueError("Observation time must be separate from ML inputs and match temporal scope")
    fields = [
        *features,
        *([label] if label else []),
        *([identity_column] if identity_column else []),
        *([timestamp_column] if timestamp_column and timestamp_column not in features else []),
        *([group_column] if group_column and group_column not in features else []),
    ]
    scope_evidence = None
    pending.parent.mkdir(parents=True, exist_ok=True)
    # 중간 파일의 수명은 Job Attempt에 한정한다. 데이터 전체는 메모리에 올리지 않는다.
    with result_stage(pending) as directory:
        staged = directory / "selected.parquet"
        with pinned_scan_dataset(store, dataset) as source:
            if spec.get("temporal_scope") is not None:
                source, scope_evidence = _scoring_scope(
                    source, dataset, model, spec["temporal_scope"]
                )
            elif selected_time is not None:
                # 시간 범위를 자르지 않고, 관측 시각만 검증·UTC 정규화해 보존한다.
                # 날짜에는 시간대를 추가하지 않는다. 시간 기반 학습 분할은 기존 엄격한 계약을 유지한다.
                if source.collect_schema().get(selected_time) != pl.Date:
                    source = source.with_columns(
                        utc_observation_time(source, selected_time).alias(selected_time)
                    )
                invalid = source.select(pl.col(selected_time).is_null().sum()).collect().item()
                if invalid:
                    raise ValueError("Observation time contains missing, unzoned or malformed timestamps")
            schema = source.collect_schema()
            if timestamp_column:
                time_kind = ("calendar_date" if schema.get(timestamp_column) == pl.Date else
                    "source_clock" if column_metadata.get(timestamp_column, {}).get("temporal_semantics") == "source_clock" else "instant" if column_metadata.get(timestamp_column, {}).get("temporal_semantics") == "instant" else None)
            if group_column:
                dtype = schema.get(group_column)
                if dtype is None or not (dtype in (pl.String, pl.Boolean) or dtype.is_integer()):
                    raise ValueError("Observation group must be a string, boolean or integer column")
            issues = input_report_issues(dataset_model_input_report(
                dataset, model, {name: str(dtype) for name, dtype in schema.items()},
            ))
            if issues:
                raise ValueError(" · ".join(issues))
            if any(name not in schema for name in fields):
                raise ValueError("Scoring label, identity or time column is missing")
            source.select(fields).sink_parquet(staged)

        identity_evidence = (
            validate_observation_identity(
                pl.scan_parquet(staged), column=identity_column,
            )
            if identity_column is not None else None
        )
        model_adapter = load_model_revision(model, store.home / "cache")
        supports_missing = model["runtime"].get("preprocessing_mode") in MEDIAN_PREPROCESSING_MODES
        count = 0
        positives = 0
        score_sums: list[float] = []
        low = math.inf
        high = -math.inf
        writer = None
        try:
            with pq.ParquetFile(staged) as reader:
                for batch in reader.iter_batches(batch_size=SCORING_BATCH_ROWS):
                    frame = pl.from_arrow(batch)
                    if frame.height == 0:
                        continue
                    if classification:
                        records = predict_observations(model_adapter, contract, frame.select(features).rows())
                        scores = [row["positive_score"] for row in records]
                        predicted = [row["predicted_class"] for row in records]
                    elif regression:
                        scores = model_adapter.predict_values(
                            feature_matrix(frame, features, missing_policy="reject")).tolist()
                    else:
                        matrix = feature_matrix(frame, features,
                                                missing_policy="train_median" if supports_missing else "reject")
                        scores = model_adapter.score_anomalies(matrix)
                    if not all(math.isfinite(s) for s in scores):
                        raise ValueError("Non-finite model scores")
                    n = frame.height
                    low = min(low, min(scores))
                    high = max(high, max(scores))
                    score_sums.append(math.fsum(scores))
                    result = pl.DataFrame({
                        "row_index": np.arange(count, count + n, dtype=np.int64),
                        score_field: scores,
                    }).with_columns(frame.select(features).to_struct("features"))
                    if classification:
                        result = result.with_columns(pl.Series("predicted_class", predicted, dtype=pl.Int8))
                    if identity_column is not None:
                        result = result.with_columns(
                            frame[identity_column].alias("observation_id")
                        )
                    if timestamp_column is not None:
                        # 검증된 원본 관측 시각을 Scoring 결과의 동일 행·배치에 고정한다.
                        timestamp = frame[timestamp_column]
                        if isinstance(schema[timestamp_column], pl.Datetime):
                            timestamp = timestamp.dt.strftime("%+")
                        elif schema[timestamp_column] == pl.Date:
                            timestamp = timestamp.dt.strftime("%Y-%m-%d")
                        result = result.with_columns(timestamp.alias("observed_at"))
                    if group_column is not None:
                        result = result.with_columns(frame[group_column].cast(pl.String).alias("observation_group"))
                    if label is not None and regression:
                        actual = frame[label]
                        if not actual.dtype.is_numeric() or not actual.cast(pl.Float64).is_finite().fill_null(False).all():
                            raise ValueError("Actual values must be complete finite numbers")
                        result = result.with_columns(actual.cast(pl.Float64).alias("actual_value"))
                    elif label is not None:
                        if frame[label].null_count():
                            raise ValueError("Labeled scoring requires complete binary labels")
                        labels = frame[label].to_list()
                        if any(
                            type(value) not in (int, float) or value not in (0, 1)
                            for value in labels
                        ):
                            raise ValueError("Scoring labels must be binary 0/1")
                        labels = [int(x) for x in labels]
                        positives += sum(labels)
                        result = result.with_columns(
                            pl.Series(name="label", values=labels, dtype=pl.Int8)
                        )
                    arrow = result.to_arrow()
                    if writer is None:
                        writer = pq.ParquetWriter(pending, arrow.schema)
                    writer.write_table(arrow)
                    count += n
        finally:
            if writer is not None:
                writer.close()
        if count == 0:
            raise ValueError("Scoring requires at least one row")
        if scope_evidence is not None and count != scope_evidence[f"{scope_evidence['partition']}_rows"]:
            raise ValueError("Scoring partition row count differs from pinned temporal evidence")
        score_summary = score_statistics(
            count=count, score_min=float(low), score_max=float(high),
            score_mean=math.fsum(score_sums) / count, direction=contract.score_direction,
        )
        score_summary["histogram"] = score_histogram_file(
            pending, low=low, high=high, expected_rows=count, score_field=score_field,
        )
        if classification:
            threshold = model["runtime"]["classification"]["threshold"]
            score_summary.update(summarize_scores(pending, threshold=threshold, labeled=label is not None,
                                                 score_field=score_field, direction=contract.score_direction))
            score_summary["predicted_negative"] = count - score_summary["predicted_positive"]
        if regression and label is not None:
            score_summary.update(value_errors(pending))
        score_summary["scope"] = "scoring_dataset"
        if timestamp_column:
            score_summary["observation_time_column"] = timestamp_column
            if time_kind is not None:
                score_summary["observation_time_kind"] = time_kind
            time_description = column_metadata.get(timestamp_column, {}).get("description")
            if time_description:
                score_summary["observation_time_description"] = time_description
        if group_column:
            score_summary["observation_group_column"] = group_column
            score_summary["observation_group_label"] = column_metadata.get(group_column, {}).get("label", group_column)
        score_summary["score_scale"] = contract.score_scale
        same_input_revision = (
            model.get("dataset_id") == dataset.get("id")
            and model.get("dataset_version") == dataset["version"]
        )
        score_summary["training_data_reused"] = (
            same_input_revision and scope_evidence is None
        )
        if scope_evidence is not None:
            score_summary["temporal_scope"] = {
                **scope_evidence,
                "dataset_id": dataset["id"],
                "dataset_version": dataset["version"],
                "model_revision_id": model["id"],
            }
        if identity_evidence is not None:
            score_summary["observation_identity"] = {
                **identity_evidence,
                "dataset_id": dataset["id"],
                "dataset_version": dataset["version"],
            }

        budget = SpillBudget.for_worker(
            directory, stage_error="SOS-ML-SCORE-STAGE-LIMIT",
            capacity_error="SOS-ML-SCORE-CAPACITY",
            used_bytes=lambda: result_stage_bytes(pending),
        )
        # 점수순 관측값 탐색이 페이지마다 결과 전체를 다시 정렬하지 않도록 색인을 한 번 만든다.
        build_observation_index(pending, result_parts_dir(pending), budget, score_field=score_field)
        ranked_metrics = None
        if label is not None and not regression:
            # 순위 지표는 게시할 결과 파일을 외부 정렬해 계산한다. 점수·레이블을 메모리에 모으지 않는다.
            average_precision, roc_auc = ranking_metrics_file(
                pending, budget, positives=positives, negatives=count - positives, score_field=score_field,
            )
            ranked_metrics = {
                "scope": "fully_labeled_scoring_dataset",
                "label_column": label,
                "positive_count": positives,
                "negative_count": count - positives,
                "average_precision": average_precision,
                "roc_auc": roc_auc,
            }
        return {
            "model_revision_id": model["id"],
            "dataset_version": dataset["version"],
            "feature_names": features,
            "row_count": count,
            "score_direction": contract.score_direction,
            "score_summary": score_summary,
            "ranking_metrics": ranked_metrics,
            "label_column": label,
        }
