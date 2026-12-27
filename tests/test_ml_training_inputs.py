"""Training 입력 정책·실행 수용 경계와 연구 근거를 확인한다."""

from contextlib import contextmanager
from types import SimpleNamespace

import numpy as np
import polars as pl
import pytest
from pydantic import ValidationError

from sos_platform import ml_training, ml_training_evidence
from sos_platform.errors import PlatformError
from sos_platform.ml_input import TRAINING_SELECTION
from sos_platform.schemas import MLTrainingInputPolicy


def all_rows() -> MLTrainingInputPolicy:
    return MLTrainingInputPolicy(mode="all")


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


def test_sample_larger_than_dataset_fails(monkeypatch):
    bind_frame(monkeypatch, pl.DataFrame({"x": np.arange(50, dtype=float)}))
    with pytest.raises(ValueError, match="Sample rows exceed Dataset"):
        ml_training.training_matrix(
            None, {}, ["x"], input_policy=sample(100), worker_memory_mib=4
        )


@pytest.mark.parametrize(
    "payload",
    [
        {"mode": "sample"},
        {"mode": "sample", "rows": 100},
        {"mode": "sample", "seed": 2},
        {"mode": "all", "rows": 100},
        {"mode": "all", "seed": 2},
        {"mode": "sample", "rows": True, "seed": 2},
        {"mode": "sample", "rows": 1, "seed": 2},
        {"mode": "sample", "rows": 50, "seed": -1},
    ],
)
def test_invalid_input_selection_rejected_by_api_contract(payload):
    with pytest.raises(ValidationError):
        MLTrainingInputPolicy.model_validate(payload)


@pytest.mark.parametrize("invalid, message", [
    (None, "null values"), (float("nan"), "finite numeric"),
    (float("inf"), "finite numeric"), (2**53 + 2, "exact float64"),
])
def test_sample_applies_input_policy_only_to_selected_rows(monkeypatch, invalid, message):
    frame = pl.DataFrame({"x": [0, 1, invalid]}, schema_overrides={
        "x": pl.Int64 if isinstance(invalid, int) else pl.Float64,
    }, strict=False)
    bind_frame(monkeypatch, frame)
    # 동일한 세 관측 중 하나를 선택하지 않으면 실제 학습 입력은 정상이다.
    matrix, selection = ml_training.training_matrix(
        None, {}, ["x"], input_policy=sample(2, 2), worker_memory_mib=4
    )
    np.testing.assert_array_equal(matrix[:, 0], [0, 1])
    assert selection["source_rows"] == 3
    with pytest.raises(ValueError, match=message):
        ml_training.training_matrix(
            None, {}, ["x"], input_policy=sample(2, 0), worker_memory_mib=4
        )


def test_full_dataset_keeps_original_feature_sort(monkeypatch):
    frame = pl.DataFrame({"x": [3., 1., 2., 1.], "y": [5., 2., 4., 1.]})

    def staged(source):
        bind_frame(monkeypatch, source)
        with ml_training.staged_all_training_matrix(
            None, {}, ["x", "y"], missing_policy="reject", temporal_split=None
        ) as (matrix, selection):
            return np.array(matrix), selection

    first, a = staged(frame)
    second, b = staged(frame.reverse())
    np.testing.assert_array_equal(first, frame.sort(["x", "y"]).to_numpy())
    np.testing.assert_array_equal(first, second)
    assert a["selection_sha256"] == b["selection_sha256"]


def test_model_random_state_does_not_change_input_selection(monkeypatch, tmp_path):
    values = np.arange(4000, dtype=np.float64)
    bind_frame(monkeypatch, pl.DataFrame({"x": values}))
    def run(random_state: int):
        return ml_training.train_dataset(
            None, {"version": "v1"},
            {"algorithm": "isolation_forest", "dataset_version": "v1",
             "features": ["x"], "params": {"n_estimators": 8, "random_state": random_state},
             "training_input": sample(400, 9).model_dump(),
             "missing_policy": "reject", "temporal_split": None},
            tmp_path / f"model-{random_state}.joblib",
        )
    first = run(3)
    second = run(17)
    assert first["training_selection"] == second["training_selection"]
    assert first["params"]["random_state"] != second["params"]["random_state"]
    assert first["training_score_summary"]["scope"] == "training_data_only"
    assert first["runtime"]["training_selection"] == first["training_selection"]


def test_http_training_submission_and_fork_preserve_input_policy():
    """API 접수·Fork는 Worker 환경에 따라 입력 정책을 암묵적으로 변경하지 않는다."""
    from unittest.mock import Mock

    from fastapi import FastAPI, Request
    from fastapi.testclient import TestClient

    from sos_platform.api_ml_training import TRAIN_MODEL_DEP, training_router
    from sos_platform.security import Actor

    store = Mock()
    actor = Actor("alice", "service", frozenset({"automation"}))
    source_job = {
        "id": "original",
        "kind": "ml_train",
        "status": "Succeeded",
        "dataset_id": "d1",
        "spec": {
            "dataset_version": "v1",
            "algorithm": "isolation_forest",
            "features": ["x"],
            "params": {"random_state": 5},
            "training_input": sample(600, 99).model_dump(),
            "registry_key": "default",
            "experiment_title": "기본 실험",
            "missing_policy": "reject",
            "temporal_split": None,
        },
    }
    def created_job(**kwargs):
        return {
            "id": "job-new",
            "kind": kwargs["kind"],
            "dataset_id": kwargs["dataset_id"],
            "spec": kwargs["spec"],
            "status": "Queued",
            "cancel_requested": False,
            "result": None,
            "error": None,
            "created_at": "2026-10-20T00:00:00Z",
            "updated_at": "2026-10-20T00:00:00Z",
            "attempts": [],
        }

    store.create_job.side_effect = created_job
    app = FastAPI()
    app.include_router(training_router(store, SimpleNamespace(
        dataset=lambda dataset_id, _actor: {"id": dataset_id, "version": "v1"},
        job=lambda _job_id, _actor: source_job,
        require_submission_key=lambda key: None,
    )))
    app.dependency_overrides[TRAIN_MODEL_DEP.dependency] = lambda: actor

    @app.middleware("http")
    async def assign_request_id(request: Request, call_next):
        request.state.request_id = "test-request"
        return await call_next(request)

    with TestClient(app) as client:
        reply = client.post("/api/ml/train/jobs", json={
            "dataset_id": "d1",
            "features": ["x"],
            "params": {"random_state": 42},
            "training_input": sample(600, 99).model_dump(),
        })
        assert reply.status_code == 202, reply.text
        assert store.create_job.call_args.kwargs["spec"]["training_input"] == sample(600, 99).model_dump()

        invalid = client.post("/api/ml/train/jobs", json={
            "dataset_id": "d1", "features": ["x"],
            "training_input": {"mode": "sample", "rows": 600},
        })
        assert invalid.status_code == 422

        fork = client.post("/api/ml/train/jobs/original/fork", json={})
        assert fork.status_code == 202, fork.text
        assert store.create_job.call_args.kwargs["spec"]["training_input"] == sample(600, 99).model_dump()
        assert store.create_job.call_args.kwargs["spec"]["params"]["random_state"] == 5


def test_canonical_sample_normalizes_signed_zero_and_preserves_duplicates(monkeypatch):
    pos = pl.DataFrame({
        "x": np.array([0.0, -0.0, 0.0, 3.0] * 5000, dtype=np.float32),
        "y": np.array([4, 4, 4, 8] * 5000, dtype=np.int64),
    })
    outputs = []
    for df in (pos, pos.reverse()):
        bind_frame(monkeypatch, df)
        outputs.append(
            ml_training.training_matrix(
                None, {}, ["x", "y"], input_policy=sample(600, 71),
                worker_memory_mib=16,
            )
        )
    np.testing.assert_array_equal(*[item[0] for item in outputs])
    assert outputs[0][1] == outputs[1][1]
    assert not np.signbit(outputs[0][0][:, 0]).any()
    assert 0 < (outputs[0][0][:, 0] == 3.0).sum() < 600


def test_training_sort_scratch_is_attempt_owned_and_cleaned(monkeypatch, tmp_path):
    from uuid import uuid4

    from sos_platform.ml_training_staging import (
        cleanup_training_stage,
        training_stage_bytes,
        training_stage_path,
    )

    original = str(uuid4())
    second = str(uuid4())
    own = training_stage_path(tmp_path, original)
    other = training_stage_path(tmp_path, second)
    own.mkdir(parents=True)
    (own / "sort").mkdir()
    (own / "sort" / "spill").write_bytes(b"x" * 1234)
    other.mkdir()
    (other / "spill").write_bytes(b"another-attempt")
    assert training_stage_bytes(tmp_path, original) == 1234
    assert training_stage_bytes(tmp_path, second) == len(b"another-attempt")

    cleanup_training_stage(tmp_path, original)
    assert not own.exists()
    assert other.exists()
    cleanup_training_stage(tmp_path)
    assert not other.exists()
    with pytest.raises(ValueError):
        training_stage_path(tmp_path, "../untrusted")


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


def test_worker_child_sets_attempt_scoped_sort_directory(monkeypatch, tmp_path):
    """실제 Worker 자식 진입 경로에서 Polars 정렬 공간이 Attempt에 연결된다."""
    import json
    import os
    from unittest.mock import Mock
    from uuid import uuid4

    from sos_platform import worker
    from sos_platform.ml_training_staging import training_stage_path

    attempt_id = str(uuid4())
    job = {
        "id": str(uuid4()),
        "kind": "ml_train",
        "dataset_id": "dataset",
        "attempts": [{"id": attempt_id}],
        "spec": {"algorithm": "isolation_forest"},
    }
    fake_store = Mock()
    fake_store.home = tmp_path
    fake_store.get_dataset.return_value = {"version": "v1"}
    isolation = Mock()
    monkeypatch.setattr(worker, "_guard_child_parent", lambda _pid: None)
    monkeypatch.setattr(worker, "Store", lambda _home, database_url: fake_store)
    monkeypatch.setattr(worker.CgroupIsolation, "from_env", lambda _limit: isolation)
    expected = training_stage_path(tmp_path, attempt_id)

    def fake_train(store, dataset, spec, path):
        assert store is fake_store
        assert os.environ["POLARS_TEMP_DIR"] == str(expected)
        assert expected.is_dir()
        assert spec == job["spec"]
        path.write_bytes(b"model")
        return {"training_rows": 2}

    monkeypatch.setattr(ml_training, "train_dataset", fake_train)
    completed = tmp_path / "finished.json"
    worker._perform(
        tmp_path, "postgresql://unused", job, completed, tmp_path / "pending.parquet",
        os.getpid(),
    )
    assert json.loads(completed.read_text()) == {"result": {"training_rows": 2}}
    isolation.attach_current_child.assert_called_once_with(attempt_id)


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


def test_training_stage_quota_rejects_symlinked_root(tmp_path):
    from uuid import uuid4

    from sos_platform.ml_training_staging import training_stage_bytes, training_stage_root

    outside = tmp_path / "outside"
    outside.mkdir()
    training_stage_root(tmp_path).parent.mkdir(parents=True)
    training_stage_root(tmp_path).symlink_to(outside, target_is_directory=True)
    with pytest.raises(OSError, match="must not be a symlink"):
        training_stage_bytes(tmp_path, str(uuid4()))


def test_duckdb_canonical_sample_keeps_independent_duplicate_observations(monkeypatch):
    # 정렬 구현이 중복 관측의 빈도를 변경하지 않는다.
    values = np.array([0.0] * 9000 + [1.0] * 1000)
    outputs = []
    for frame in (pl.DataFrame({"signal": values}), pl.DataFrame({"signal": values[::-1].copy()})):
        bind_frame(monkeypatch, frame)
        outputs.append(ml_training.training_matrix(
            None, {}, ["signal"], input_policy=sample(1800, 29), worker_memory_mib=8
        ))
    np.testing.assert_array_equal(outputs[0][0], outputs[1][0])
    assert outputs[0][1] == outputs[1][1]
    assert 0.84 < np.mean(outputs[0][0][:, 0] == 0.0) < 0.96


def test_duckdb_canonical_rejects_invalid_values_and_cleans_stage(monkeypatch, tmp_path):
    # 실제 선택된 입력이 잘못되어도 Stage는 정리한다.
    stage = tmp_path / "attempt-stage"
    stage.mkdir()
    monkeypatch.setenv("POLARS_TEMP_DIR", str(stage))
    bind_frame(monkeypatch, pl.DataFrame({"x": [0.0, float("nan"), 2.0]}))
    with pytest.raises(ValueError, match="finite"):
        ml_training.training_matrix(
            None, {}, ["x"], input_policy=sample(3, 7), worker_memory_mib=4
        )
    assert list(stage.iterdir()) == []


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


def test_duckdb_stage_limit_rejects_large_staged_input(monkeypatch, tmp_path):
    from pathlib import Path

    stage = tmp_path / "attempt-stage"
    stage.mkdir()
    monkeypatch.setenv("POLARS_TEMP_DIR", str(stage))
    # 실제로 허용되는 Stage 최소 예산(128 MiB)을 넘는 파일을 만든다.
    # Sparse File로 디스크·메모리 비용 없이 저장 후 한도 검증만 재현한다.
    monkeypatch.setenv("SOS_WORKER_MAX_STAGE_MIB", "128")
    bind_frame(monkeypatch, pl.DataFrame({"value": np.arange(100.0)}))

    def oversized_sink(_scan, path, **_kwargs):
        with Path(path).open("wb") as target:
            target.truncate(129 * 1024 * 1024)

    monkeypatch.setattr(pl.LazyFrame, "sink_parquet", oversized_sink)
    with pytest.raises(PlatformError) as exc:
        ml_training.training_matrix(
            None, {}, ["value"], input_policy=sample(1000, 12),
            worker_memory_mib=256,
        )
    assert exc.value.code == "SOS-ML-TRAIN-STAGE-LIMIT"
    assert list(stage.iterdir()) == []


def test_duckdb_canonical_quotes_feature_names_and_keeps_full_sample(monkeypatch):
    frame = pl.DataFrame({
        'a" b': [3.0, -0.0, 1.0, 2.0],
        "from": [20, 10, 40, 30],
    })
    bind_frame(monkeypatch, frame.reverse())
    matrix, evidence = ml_training.training_matrix(
        None, {}, ['a" b', "from"], input_policy=sample(4, 3), worker_memory_mib=8
    )
    np.testing.assert_array_equal(matrix, np.array([
        [0.0, 10.0], [1.0, 40.0], [2.0, 30.0], [3.0, 20.0],
    ]))
    assert evidence["source_rows"] == 4
    assert evidence["selected_rows"] == 4


def test_canonical_stage_disk_full_is_storage_capacity_and_cleans_stage(monkeypatch, tmp_path):
    import errno
    from pathlib import Path

    stage = tmp_path / "attempt-stage"
    stage.mkdir()
    unrelated = stage / "another-task.txt"
    unrelated.write_text("retain")
    monkeypatch.setenv("POLARS_TEMP_DIR", str(stage))
    bind_frame(monkeypatch, pl.DataFrame({"x": np.arange(100.0)}))

    def fail_sink(_self, path, **_kwargs):
        path = Path(path)
        path.write_bytes(b"partly-written")
        raise OSError(errno.ENOSPC, "No space left on device")

    monkeypatch.setattr(pl.LazyFrame, "sink_parquet", fail_sink)
    with pytest.raises(PlatformError) as exc:
        ml_training.training_matrix(
            None, {}, ["x"], input_policy=sample(10, 17), worker_memory_mib=256
        )
    assert exc.value.code == "SOS-ML-TRAIN-STAGE-LIMIT"
    assert list(stage.iterdir()) == [unrelated]
    assert unrelated.read_text() == "retain"


def test_canonical_duckdb_spill_quota_failure_has_storage_error(monkeypatch, tmp_path):
    import duckdb

    from sos_platform import duckdb_spill

    stage = tmp_path / "attempt-stage"
    stage.mkdir()
    monkeypatch.setenv("POLARS_TEMP_DIR", str(stage))
    bind_frame(monkeypatch, pl.DataFrame({"x": np.arange(100.0)}))

    def no_spill(_args=None, **_kwargs):
        raise duckdb.OutOfMemoryException(
            "Out of Memory Error: failed to offload block: maximum temporary directory size"
        )

    monkeypatch.setattr(duckdb_spill.duckdb, "connect", no_spill)
    with pytest.raises(PlatformError) as exc:
        ml_training.training_matrix(
            None, {}, ["x"], input_policy=sample(10, 17), worker_memory_mib=256
        )
    assert exc.value.code == "SOS-ML-TRAIN-STAGE-LIMIT"
    assert list(stage.iterdir()) == []


@pytest.mark.parametrize(
    ("exception_name", "message", "expected_code"),
    [
        ("IOException", "No space left on device", "SOS-ML-TRAIN-STAGE-LIMIT"),
        ("IOException", "Disk quota exceeded", "SOS-ML-TRAIN-STAGE-LIMIT"),
        ("OutOfMemoryException", "could not allocate block", "SOS-ML-TRAIN-CAPACITY"),
    ],
)
def test_duckdb_sort_execution_failure_classification_and_cleanup(
    monkeypatch, tmp_path, exception_name, message, expected_code,
):
    import duckdb

    from sos_platform import duckdb_spill

    stage = tmp_path / "attempt-stage"
    stage.mkdir()
    monkeypatch.setenv("POLARS_TEMP_DIR", str(stage))
    bind_frame(monkeypatch, pl.DataFrame({"x": np.arange(128.0)}))
    original_connect = duckdb_spill.duckdb.connect

    class FailingConnection:
        def __init__(self, inner):
            self.inner = inner

        def execute(self, sql, *args, **kwargs):
            if sql.startswith("SELECT "):
                raise getattr(duckdb, exception_name)(message)
            return self.inner.execute(sql, *args, **kwargs)

        def close(self):
            self.inner.close()

    monkeypatch.setattr(
        duckdb_spill.duckdb, "connect",
        lambda *args, **kwargs: FailingConnection(original_connect(*args, **kwargs)),
    )
    with pytest.raises(PlatformError) as exc:
        ml_training.training_matrix(
            None, {}, ["x"], input_policy=sample(12, 8), worker_memory_mib=256
        )
    assert exc.value.code == expected_code
    assert list(stage.iterdir()) == []


def test_canonical_sort_handles_escaped_stage_path_and_owns_only_its_files(
    monkeypatch, tmp_path,
):
    # DuckDB 설정 문자열에 들어가는 경로는 SQL 리터럴로 이스케이프해야 한다.
    stage = tmp_path / "worker's [training] stage"
    stage.mkdir()
    preserved = stage / "another-attempt.txt"
    preserved.write_text("keep", encoding="utf-8")
    monkeypatch.setenv("POLARS_TEMP_DIR", str(stage))
    source = pl.DataFrame({"x": [3.0, -0.0, 1.0, 2.0]})
    bind_frame(monkeypatch, source.reverse())
    selected, proof = ml_training.training_matrix(
        None, {}, ["x"], input_policy=sample(4, 19), worker_memory_mib=4096
    )
    np.testing.assert_array_equal(selected[:, 0], [0.0, 1.0, 2.0, 3.0])
    assert proof["source_rows"] == 4
    assert list(stage.iterdir()) == [preserved]
    assert preserved.read_text(encoding="utf-8") == "keep"


def test_worker_training_child_completes_actual_duckdb_sampling_and_model(
    monkeypatch, tmp_path,
):
    import json
    import os
    from contextlib import contextmanager
    from unittest.mock import Mock
    from uuid import uuid4

    from sos_platform import worker
    from sos_platform.ml_training_staging import training_stage_path

    source_path = tmp_path / "source.parquet"
    pl.DataFrame({
        "feature": np.arange(180.0, dtype=np.float64) % 41,
        "context": np.arange(180.0, dtype=np.float64) % 11,
    }).write_parquet(source_path)

    @contextmanager
    def scan(_store, _dataset):
        yield pl.scan_parquet(source_path)

    monkeypatch.setattr(ml_training, "pinned_scan_dataset", scan)
    monkeypatch.setattr(worker, "_guard_child_parent", lambda _pid: None)
    store = Mock()
    store.home = tmp_path
    store.get_dataset.return_value = {"version": "revision-a", "kind": "file"}
    monkeypatch.setattr(worker, "Store", lambda _home, database_url: store)
    cgroup = Mock()
    monkeypatch.setattr(worker.CgroupIsolation, "from_env", lambda _limit: cgroup)
    monkeypatch.setenv("SOS_WORKER_MAX_RSS_MIB", "2048")
    monkeypatch.setenv("SOS_WORKER_MAX_STAGE_MIB", "128")
    # 자식 진입점은 env를 설정하므로 테스트에서는 원래 값을 복원한다.
    monkeypatch.setenv("POLARS_TEMP_DIR", str(tmp_path))
    attempt_id = str(uuid4())
    job = {
        "id": str(uuid4()),
        "kind": "ml_train",
        "dataset_id": "dataset",
        "attempts": [{"id": attempt_id}],
        "spec": {
            "algorithm": "isolation_forest",
            "dataset_version": "revision-a",
            "features": ["feature", "context"],
            "params": {"n_estimators": 8, "random_state": 7},
            "training_input": sample(80, 19).model_dump(),
            "registry_key": "default",
            "missing_policy": "reject",
            "temporal_split": None,
        },
    }
    pending = tmp_path / "result.pending.parquet"
    completed = tmp_path / "completed.json"
    worker._perform(tmp_path, "postgresql://unused", job, completed, pending, os.getpid())
    outcome = json.loads(completed.read_text(encoding="utf-8"))
    assert "error_code" not in outcome, outcome
    result = outcome["result"]
    assert result["training_rows"] == 80
    assert result["training_selection"]["algorithm_version"] == TRAINING_SELECTION
    assert len(result["training_selection"]["selection_sha256"]) == 64
    assert pending.with_suffix(".joblib").stat().st_size > 0
    assert list(training_stage_path(tmp_path, attempt_id).iterdir()) == []
    cgroup.attach_current_child.assert_called_once_with(attempt_id)


def test_canonical_sort_temp_directory_creation_disk_full_is_stage_limit(
    monkeypatch,
):
    import errno

    from sos_platform import ml_sampling

    bind_frame(monkeypatch, pl.DataFrame({"x": np.arange(128.0)}))

    def unavailable_stage(**_kwargs):
        raise OSError(errno.ENOSPC, "No space left on device")

    monkeypatch.setattr(ml_sampling, "TemporaryDirectory", unavailable_stage)
    with pytest.raises(PlatformError) as exc:
        ml_training.training_matrix(
            None, {}, ["x"], input_policy=sample(40, 9), worker_memory_mib=2048
        )
    assert exc.value.code == "SOS-ML-TRAIN-STAGE-LIMIT"


def test_all_model_and_sample_training_have_separate_selection_modes(monkeypatch, tmp_path):
    """Full 모드가 의도치 않게 Sample 입력으로 전환되지 않는지 확인한다."""
    count = 8_141
    bind_frame(monkeypatch, pl.DataFrame({
        "x": np.arange(count, dtype=np.float64),
        "y": [None if i % 11 == 0 else float(i) for i in range(count)],
    }))
    raw_spec = {
        "algorithm": "isolation_forest",
        "dataset_version": "v1",
        "features": ["x", "y"],
        "params": {"n_estimators": 8, "random_state": 7},
        "missing_policy": "train_median",
        "temporal_split": None,
    }
    full = ml_training.train_dataset(
        None, {"version": "v1"}, {
            **raw_spec, "training_input": {"mode": "all"}
        }, tmp_path / "full.joblib"
    )
    sampled = ml_training.train_dataset(
        None, {"version": "v1"}, {
            **raw_spec, "training_input": {"mode": "sample", "rows": 200, "seed": 17},
        }, tmp_path / "sample.joblib"
    )
    assert full["training_rows"] == count
    assert sampled["training_rows"] == 200
    assert full["training_selection"]["method"] == "all_rows"
    assert sampled["training_selection"]["method"] != "all_rows"
    assert full["runtime"]["feature_reference_medians"] != sampled["runtime"]["feature_reference_medians"]
    assert full["runtime"]["feature_training_profile"]["row_count"] == count
    assert sampled["runtime"]["feature_training_profile"]["row_count"] == 200
    assert full["runtime"]["feature_training_profile"]["sample_rows"] <= count
    assert sampled["runtime"]["feature_training_profile"]["sample_rows"] <= 200


def test_feature_profile_reads_only_bounded_rows():
    width = 1024
    """큰 행렬을 읽거나 복제하지 않고 참고 분포의 표본만 요청한다."""
    reads = []

    class LargeMatrix:
        shape = (1_000_000_000, width)

        def __getitem__(self, indices):
            assert len(indices) * width < 1_000_000
            assert len(set(indices)) == len(indices)
            reads.append(indices)
            return np.broadcast_to(np.asarray(indices, dtype=float)[:, None], (len(indices), width))

    names = [f"f{i}" for i in range(width)]
    first = ml_training_evidence.feature_training_profile(LargeMatrix(), names)
    assert first["row_count"] == 1_000_000_000
    assert first["sample_rows"] == len(reads[0])
    assert first["features"]["f0"]["p50"] == np.median(reads[0])
