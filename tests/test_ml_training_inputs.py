"""Training 입력 정책·실행 수용 경계와 연구 근거를 확인한다."""

from contextlib import contextmanager

import numpy as np
import polars as pl
import pytest

from sos_platform import ml_training
from sos_platform.errors import PlatformError
from sos_platform.schemas import MLTrainingInputPolicy


def sample(rows: int, seed: int = 42) -> MLTrainingInputPolicy:
    return MLTrainingInputPolicy(mode="sample", rows=rows, seed=seed)


def bind_frame(monkeypatch, frame: pl.DataFrame | pl.LazyFrame) -> None:
    @contextmanager
    def scan(_store, _dataset):
        yield frame.lazy() if isinstance(frame, pl.DataFrame) else frame

    monkeypatch.setattr(ml_training, "pinned_scan_dataset", scan)


def test_requested_sample_exceeding_budget_is_not_shrunk(monkeypatch):
    bind_frame(monkeypatch, pl.DataFrame({"x": np.arange(20_000, dtype=float)}))
    with pytest.raises(PlatformError) as exc:
        ml_training.training_matrix(
            None, {}, ["x"], input_policy=sample(5000), worker_memory_mib=1
        )
    assert exc.value.code == "SOS-ML-TRAIN-CAPACITY"


def test_training_stage_cleanup_does_not_follow_unowned_symlinks(tmp_path):
    from uuid import uuid4

    from sos_platform.ml_training_staging import cleanup_training_stage, training_stage_root

    outside = tmp_path / "outside"
    outside.mkdir()
    marker = outside / "important"
    marker.write_text("keep")
    root = training_stage_root(tmp_path)
    root.mkdir(parents=True)
    (root / f"attempt-{uuid4()}").symlink_to(outside, target_is_directory=True)
    cleanup_training_stage(tmp_path)
    assert marker.read_text() == "keep"


def test_worker_parent_stops_stage_overflow_and_records_error(monkeypatch, tmp_path):
    """정렬 Spill이 초과되면 부모 감시자가 정상 성공으로 확정하지 않는다."""
    from unittest.mock import Mock
    from uuid import uuid4

    from sos_platform import worker
    from sos_platform.execution_budget import ExecutionBudget

    attempt_id = str(uuid4())
    job_id = str(uuid4())
    store = Mock()
    store.home = tmp_path
    store.claim.return_value = {
        "id": job_id,
        "kind": "ml_train",
        "attempts": [{"id": attempt_id}],
    }
    process = Mock()
    process.pid = 1234
    alive = {"value": True}
    process.is_alive.side_effect = lambda: alive["value"]
    process.terminate.side_effect = lambda: alive.update(value=False)
    process.join.return_value = None
    context = Mock()
    context.Process.return_value = process
    monkeypatch.setattr(worker.multiprocessing, "get_context", lambda _method: context)
    monkeypatch.setattr(worker, "process_rss_bytes", lambda _pid: None)
    from sos_platform import job_artifacts
    monkeypatch.setattr(job_artifacts, "training_stage_bytes", lambda _home, _attempt: 2 * 1024 * 1024)
    monkeypatch.setattr(worker, "emit", lambda *_args, **_kwargs: None)
    cgroup = Mock()
    budget = ExecutionBudget(max_stage_mib=1)
    assert worker._run_once_reserved(store, budget, cgroup) is True
    store.finish.assert_called_once()
    args, kwargs = store.finish.call_args
    assert args == (job_id, "Failed")
    assert kwargs["error_code"] == "SOS-ML-TRAIN-STAGE-LIMIT"
    assert kwargs["failure_stage"] == "execution"
    assert kwargs["failure_category"] == "storage"
    process.terminate.assert_called_once()
    cgroup.cleanup.assert_called_once_with(attempt_id)


def test_duckdb_canonical_same_in_reordered_parquet_layouts(monkeypatch, tmp_path):
    # 서로 다른 물리 배치, Float32, 중복 관측, Signed Zero.
    source = pl.DataFrame({
        "f1": np.repeat(np.arange(2000.0), 3).astype(np.float32),
        "f2": np.tile([0.0, -0.0, 1.0], 2000),
        "f3": np.repeat(np.arange(2000, dtype=np.int64), 3),
    })
    paths = [tmp_path / "a.parquet", tmp_path / "b.parquet"]
    source.write_parquet(paths[0])
    source.reverse().write_parquet(paths[1])
    outputs = []
    for path, budget in zip(paths, [4, 256], strict=True):
        bind_frame(monkeypatch, pl.scan_parquet(path))
        outputs.append(ml_training.training_matrix(
            None, {}, ["f1", "f2", "f3"], input_policy=sample(500, 11), worker_memory_mib=budget
        ))
    np.testing.assert_array_equal(outputs[0][0], outputs[1][0])
    assert outputs[0][1] == outputs[1][1]
