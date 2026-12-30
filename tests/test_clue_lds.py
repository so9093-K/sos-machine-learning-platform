"""CLUE-LDS 계정-일의 실제 집계와 고정 학습 입력의 경계를 확인한다."""

import hashlib
import json
import zipfile
from datetime import date

import polars as pl
import pytest

from sos_platform import clue_lds


def test_activity_days_keep_account_context_and_frozen_features(tmp_path, monkeypatch):
    # JSONL 준비 경로의 작은 입력 Fixture다. 공개 원본 또는 생산 모델로 사용하지 않는다.
    events = [
        ("alice", "name", "login_successful", "2021-12-31T23:59:00Z"),
        ("alice", "name", "file_accessed", "2022-01-01T00:59:00+01:00"),
        ("anonymous", "ipaddress", "file_accessed", "2021-12-31T23:59:00Z"),
        ("alice", "name", "login_successful", "2022-01-01T00:00:00Z"),
        ("bob", "name", "new_type", "2022-04-02T00:00:00Z"),
        ("bob", "name", "file_accessed", "2022-04-02T00:00:01Z"),
        ("bob", "name", "file_accessed", "2022-04-02T00:00:02Z"),
    ]
    source = tmp_path / "fixture.zip"
    records = [json.dumps({"id": i, "uid": uid, "uidType": kind, "type": action, "time": ts})
               for i, (uid, kind, action, ts) in enumerate(events, 1)]
    with zipfile.ZipFile(source, "w") as archive:
        archive.writestr(clue_lds.SOURCE_MEMBER, "\n".join(records))
    monkeypatch.setattr(clue_lds, "SOURCE_MD5", hashlib.md5(source.read_bytes()).hexdigest())
    output = tmp_path / "output"
    manifest = clue_lds.prepare_archive(source, output)
    rows = pl.read_parquet(output / clue_lds.DATASET_FILE)
    later = pl.read_parquet(output / clue_lds.ANALYSIS_FILE)
    assert rows.height == 3
    assert rows["uid"].to_list() == ["alice", "alice", "bob"]
    assert rows["ts"].dt.date().to_list() == [date(2021, 12, 31), date(2022, 1, 1), date(2022, 4, 2)]
    assert rows["activity_date"].to_list() == rows["ts"].dt.date().to_list()
    assert manifest["scoring_example"]["observation_time_column"] == "activity_date"
    assert rows["event_count"].to_list() == [2, 1, 3]
    assert rows["events__file_accessed"].to_list() == [1, 0, 2]
    assert later["sos_observation_id"].to_list() == rows["sos_observation_id"][-1:].to_list()
    assert rows["sos_observation_id"].n_unique() == 3
    assert manifest["summary"]["included_events"] == 6
    assert manifest["summary"]["event_types_absent_in_training"] == ["new_type"]
    assert "events__new_type" in rows.columns
    assert manifest["column_metadata"]["events__file_accessed"]["label"] == "파일 접근"
    assert manifest["column_metadata"]["events__new_type"]["label"] == "new_type"
    assert "events__new_type" not in manifest["production_example"]["features"]
    assert "uid" not in manifest["production_example"]["features"]
    assert manifest["observation"]["label_column"] is None
    assert manifest["source"]["sha256"] == hashlib.sha256(source.read_bytes()).hexdigest()
    assert json.loads((output / "dagster-run.json").read_text())["ops"]["train_and_evaluate"]["config"] == manifest["production_example"]


def test_published_archive_checksum_is_not_optional(tmp_path):
    original = tmp_path / "different.zip"
    original.write_bytes(b"not CLUE-LDS")
    with pytest.raises(ValueError, match="MD5"):
        clue_lds.prepare_archive(original, tmp_path / "output")
    assert not (tmp_path / "output" / "manifest.json").exists()
