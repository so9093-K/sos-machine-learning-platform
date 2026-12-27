"""Job 입력 참조 및 실행 단계에서 지켜야 하는 공통 계약."""

from collections.abc import Mapping
from pathlib import Path

from .model_artifacts import JOBLIB, SKOPS

MODEL_ARTIFACT_JOB_FORMATS = {"ml_train": JOBLIB, "ml_import": SKOPS}


def attempt_payload_path(kind: str, pending: Path) -> Path:
    """실행·게시·정리에서 같은 Attempt의 실제 산출 파일을 선택한다."""
    if kind in MODEL_ARTIFACT_JOB_FORMATS:
        return pending.with_suffix("." + MODEL_ARTIFACT_JOB_FORMATS[kind])
    if kind == "ml_score":
        return pending.with_suffix(".scores.parquet")
    return pending


class IcebergCancellationConflict(Exception):
    """외부 Iceberg 커밋 완료 여부가 불명확할 때 취소를 거부한다."""


class FeatureRetirementCancellationConflict(Exception):
    """진행 중인 Feast Registry 객체 삭제는 부분 커밋을 남길 수 있어 취소할 수 없다."""


def requires_dataset(kind: str, spec: Mapping) -> bool:
    """원본 Dataset 참조 없이 실행하는 독립 작업을 구분한다."""
    return not (kind in ("ml_playground", "ml_import", "public_import")
                or (kind == "ml_explain" and spec.get("playground_job_id")))


def ensure_running_job_cancellable(kind: str) -> None:
    """되돌릴 수 없는 외부 커밋이 있을 수 있는 실행은 취소 요청을 받지 않는다."""
    if kind == "feature_retire":
        raise FeatureRetirementCancellationConflict(
            "진행 중 Feast 정의 폐기는 외부 삭제 커밋이 불확실해 취소할 수 없습니다."
        )
    if kind == "iceberg_import":
        raise IcebergCancellationConflict(
            "실행 중 Iceberg 적재는 커밋 여부를 보장할 수 없어 취소할 수 없습니다. "
            "완료 또는 중단 후 Snapshot을 확인하세요."
        )
