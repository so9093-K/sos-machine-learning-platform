"""동일 원본 관측만 연결하며 점수·행 위치가 다른 결과의 선택 집합을 비교한다."""
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace
from uuid import UUID

import pyarrow as pa
import pyarrow.parquet as pq
import pytest

from sos_platform import discovery
from sos_platform.errors import InvalidRequestError
from sos_platform.scoring_comparison import compare_observations
from sos_platform.store_models import ModelStoreMixin


@pytest.mark.parametrize("classification", [False, True])
def test_compare_original_observation_ids_and_paging(tmp_path, monkeypatch, classification):
    ids = [str(UUID(int=i+1, version=4)) for i in range(4)]
    field = "positive_score" if classification else "anomaly_score"
    direction = "higher_is_more_positive" if classification else "higher_is_more_anomalous"
    results = []
    for result_id, values in (
        ("left", [(0, .9), (1, .8), (2, .8), (3, .1)]),
        ("right", [(1, .7), (3, .2), (0, .1), (2, .95)]),
    ):
        path = tmp_path / f"{result_id}.parquet"
        rows = []
        for row_index, (i, value) in enumerate(values):
            row = {"row_index": row_index, "observation_id": ids[i], field: value, "features": {"x": float(i)}, "observation_group": "A"}
            if not classification:
                row["label"] = i % 2
            if classification:
                row["predicted_class"] = int(value >= .85)
            rows.append(row)
        pq.write_table(pa.Table.from_pylist(rows), path)
        summary = {"observation_identity": {"kind": "opaque_uuid4", "source_column": "id",
                    "dataset_id": "d", "dataset_version": "v", "validated_rows": 4}}
        if classification:
            summary["threshold"] = .85
        results.append({"id": result_id, "model_revision_id": result_id, "dataset_id": "d", "dataset_version": "v",
            "row_count": 4, "score_direction": direction, "score_summary": summary, "label_column": None if classification else "label",
            "location": str(path), "sha256": "a" * 64})
    monkeypatch.setattr(discovery, "cached_dataset_file", lambda _store, item: nullcontext(Path(item["location"])))
    monkeypatch.setattr(discovery, "reserve_execution_memory", lambda *_: nullcontext())
    monkeypatch.setattr(discovery, "discovery_slot", lambda *_: nullcontext())
    store = SimpleNamespace(home=tmp_path, get_model_revision=lambda _: {"runtime": {"classification": {"labels": ["0", "1"]}}})
    def compare(**kwargs):
        return compare_observations(store, *results, **{
            "top_count": None if classification else 2, "selection": "different", "limit": 1, "cursor": None, **kwargs,
        })
    first = compare()
    assert first["matched_count"] == 4
    assert first["unmatched_left"] == first["unmatched_right"] == 0
    assert first["left_only"] == first["right_only"] == 1
    assert first["both"] == (0 if classification else 1)
    assert first["items"][0]["observation_id"] == ids[0]
    assert first["items"][0]["right_row_index"] == 2
    assert first["items"][0]["left_input"] == first["items"][0]["right_input"]
    assert first["items"][0]["left_input"]["features"] == {"x": 0.0}
    assert first["items"][0]["left_input"]["observation_group"] == "A"
    second = compare(cursor=first["next_cursor"])
    assert second["items"][0]["observation_id"] == ids[2]
    assert second["next_cursor"] is None
    if classification:
        assert first["left_threshold"] == .85
        assert first["items"][0]["label"] is None
    else:
        assert first["left_boundary"] == {"score": .8, "split_tie": True}
    results[1]["score_summary"]["observation_identity"]["source_column"] = "other"
    with pytest.raises(InvalidRequestError):
        compare()


def test_comparison_candidate_cursor_keeps_target_excluded():
    """다음 페이지의 위치가 제외할 분석의 ID를 덮어쓰면 자기 자신이 후보로 나온다."""
    bound = {}

    class Connection:
        def execute(self, statement, params):
            assert set(statement.compile().params) <= set(params)
            bound.update(params)
            return SimpleNamespace(mappings=lambda: SimpleNamespace(all=list))

    target = {"id": "target", "dataset_id": "d", "dataset_version": "v", "row_count": 4, "label_column": None,
              "model_revision_id": "m", "score_direction": "higher_is_more_anomalous", "score_summary": {}}
    ModelStoreMixin.list_scoring_comparisons(
        SimpleNamespace(connection=lambda: nullcontext(Connection())), target, owner_actor="alice", limit=1,
        before={"created_at": "2026-01-01T00:00:00Z", "id": "cursor"})
    assert bound["id"] == "target"
    assert bound["before_id"] == "cursor"
