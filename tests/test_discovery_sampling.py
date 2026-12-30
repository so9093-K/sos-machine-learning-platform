"""빠른 분석이 원본의 저장 순서와 무관하게 전체 행을 대표하는지 실제 파일로 확인한다.

시각 순으로 저장한 공격 데이터처럼 드물지 않은 값이 뒤에만 모여 있으면, 앞부분만 읽은
통계는 두 값이 섞인 컬럼을 상수로 보여 준다.
"""

from contextlib import contextmanager, nullcontext
from types import SimpleNamespace

import pyarrow as pa
import pyarrow.parquet as pq
import pytest

from sos_platform import discovery

ROWS = 40_000


@pytest.fixture
def dataset(tmp_path, monkeypatch):
    """DB 예약과 객체 저장소만 대신하고 DuckDB 연결·파일 읽기는 실제 경로를 사용한다."""

    @contextmanager
    def local(_store, entry):
        yield entry["path"]

    monkeypatch.setattr(discovery, "cached_dataset_file", local)
    monkeypatch.setattr(discovery, "discovery_slot", lambda _store: nullcontext())
    store = SimpleNamespace(home=tmp_path, _execution_memory_reserved=True)

    def build(rows: int):
        path = tmp_path / f"{rows}.parquet"
        # 앞 절반은 모두 0, 뒤 절반은 모두 1이다.
        labels = [int(index >= rows // 2) for index in range(rows)]
        pq.write_table(pa.table({"position": list(range(rows)), "label": labels}), path)
        return store, {
            "id": "dataset", "version": "v1", "kind": "file",
            "path": path, "location": path.name,
        }

    return build


def _column(result: dict, name: str) -> dict:
    return next(column for column in result["columns"] if column["name"] == name)


def test_quick_profile_represents_values_stored_after_the_first_rows(dataset):
    source = dataset(ROWS)
    result = discovery.profile(*source, sample=1000)

    label = _column(result, "label")
    assert (label["unique"], label["min"], label["max"]) == (2, 0, 1)
    # 표본 1,000행의 표준오차는 약 0.016이다.
    assert label["mean"] == pytest.approx(0.5, abs=0.08)
    assert _column(result, "position")["max"] > ROWS * 0.9
    assert result["row_count"] == 1000
    assert (result["sampling_method"], result["sample_limit"], result["sample_seed"]) == (
        "reservoir", 1000, discovery.SAMPLE_SEED,
    )
    # 같은 판본을 다시 열어도 통계가 바뀌지 않는다.
    assert discovery.profile(*source, sample=1000) == result


def test_partial_exploration_represents_groups_stored_after_the_first_rows(dataset):
    source = dataset(ROWS)
    result = discovery.explore(*source, "label", "count", "label")

    counts = {row["category"]: row["value"] for row in result["rows"]}
    assert set(counts) == {0, 1}
    assert sum(counts.values()) == result["sample_limit"] == 10_000
    assert counts[1] == pytest.approx(5000, abs=250)
    assert (result["sampling_method"], result["sample_seed"]) == (
        "reservoir", discovery.SAMPLE_SEED,
    )
    assert discovery.explore(*source, "label", "count", "label") == result


def test_dataset_smaller_than_the_sample_is_analyzed_completely(dataset):
    source = dataset(300)
    sampled = discovery.profile(*source, sample=1000)
    full = discovery.profile(*source, sample=None)

    assert sampled["row_count"] == 300
    assert sampled["columns"] == full["columns"]


def test_full_analysis_reads_every_row_without_sampling(dataset):
    source = dataset(ROWS)
    profile = discovery.profile(*source, sample=None)
    counts = discovery.explore(*source, "label", "count", "label", scope="full")

    assert profile["row_count"] == ROWS
    assert _column(profile, "label")["mean"] == 0.5
    assert {row["category"]: row["value"] for row in counts["rows"]} == {
        0: ROWS // 2, 1: ROWS // 2,
    }
    for result in (profile, counts):
        assert (result["sampling_method"], result["sample_limit"], result["sample_seed"]) == (
            "full_scan", None, None,
        )


def test_query_finds_string_observation_beyond_preview_with_literal_match(dataset):
    from sos_platform.schemas import DatasetQuery

    store, source = dataset(200)
    values = ["ordinary"] * 198 + ["A%sample", "A_other_sample"]
    pq.write_table(pa.table({"position": list(range(200)), "value": values}), source["path"])
    # SQL 와일드카드가 아닌 문자열 자체를 비교하며, 원본 조회 위치를 유지한다.
    result = discovery.query_dataset(store, source, DatasetQuery(
        filters=[{"column": "value", "op": "contains", "value": "a%"}],
        columns=["position", "value"], limit=10,
    ))
    assert result["rows"] == [{"position": 198, "value": "A%sample"}]
