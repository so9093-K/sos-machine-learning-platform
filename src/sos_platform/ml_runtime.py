"""불변 모델 판본의 공통 복원 경계. 알고리즘별 복원은 각 Runtime 어댑터가 소유한다."""

from pathlib import Path
from tempfile import TemporaryDirectory

from .ml_outputs import PCA_ALGORITHM, REGRESSION_ALGORITHM
from .model_artifacts import revision_artifact_key
from .object_store import ObjectStore


def _runtime(revision: dict):
    """현재 지원하는 모델 실행 어댑터를 명시적으로 선택한다."""
    if revision.get("algorithm") == "isolation_forest":
        from . import ml_if_runtime
        return ml_if_runtime
    if revision.get("algorithm") == PCA_ALGORITHM:
        from . import ml_pca_runtime
        return ml_pca_runtime
    if revision.get("algorithm") == REGRESSION_ALGORITHM:
        from . import ml_regression_runtime
        return ml_regression_runtime
    from .ml_classifier_runtime import CLASSIFIER_MODES
    if revision.get("algorithm") in CLASSIFIER_MODES:
        from . import ml_classifier_runtime
        return ml_classifier_runtime
    raise ValueError("Unsupported model algorithm")


def assert_model_runtime_compatible(revision: dict) -> None:
    """판본의 실제 알고리즘 Runtime에 호환성 판단을 위임한다."""
    _runtime(revision).assert_runtime_compatible(revision)


def load_model_revision(revision: dict, scratch: Path):
    """불변 판본의 저장 위치·해시를 확인하고 해당 Runtime에서 복원한다."""
    if revision.get("lifecycle_state", "Active") != "Active":
        raise ValueError("Deleted or deleting model artifact cannot be loaded")
    adapter = _runtime(revision)
    adapter.assert_runtime_compatible(revision)
    storage = ObjectStore()
    expected_key = revision_artifact_key(revision)
    if revision["location"] != storage.location(expected_key):
        raise ValueError("Model artifact is outside its immutable Attempt location")
    digest = revision["sha256"]
    if not isinstance(digest, str) or len(digest) != 64:
        raise ValueError("Model artifact digest is invalid")
    try:
        int(digest, 16)
    except ValueError as exc:
        raise ValueError("Model artifact digest is invalid") from exc
    with TemporaryDirectory(prefix="ml-model-", dir=scratch) as directory:
        path = Path(directory) / Path(expected_key).name
        storage.get(expected_key, path, expected_sha256=digest)
        return adapter.restore_model(revision, path)
