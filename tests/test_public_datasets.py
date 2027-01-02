"""공개 데이터 가져오기: 준비한 Dataset의 의미와 원본 확인(고정 해시·캐시·이용 조건 판본)."""

import hashlib
import io
import math
import urllib.error
import zipfile
from dataclasses import replace
from pathlib import Path

import polars as pl
import pytest
from fastapi.testclient import TestClient

from sos_platform import production_presets, public_datasets
from sos_platform.api import create_app
from sos_platform.cic_host_minutes import HOST_MINUTE_FEATURES, prepare_host_minutes
from sos_platform.cic_ids2017 import CIC_FLOW_FEATURES, prepare_cic_part
from sos_platform.errors import PlatformError
from sos_platform.public_datasets import SOURCES, fetch_archive, import_part
from sos_platform.security import IdentitySettings


def _csv(path: Path, rows: list[tuple[str, str, int, float]]) -> Path:
    """(Timestamp, Label, Attempted Category, Flow Bytes/s) 행으로 원본 형식의 CSV를 만든다."""
    pl.DataFrame({
        "Timestamp": [row[0] for row in rows],
        "Src IP": ["192.0.2.1"] * len(rows),
        "Dst IP": ["192.0.2.2"] * len(rows),
        "Src Port": [1234] * len(rows),
        "Dst Port": [443] * len(rows),
        "Protocol": [6] * len(rows),
        **{name: [1.0] * len(rows) for name in CIC_FLOW_FEATURES},
        "Label": [row[1] for row in rows],
        "Attempted Category": [row[2] for row in rows],
    }).with_columns(pl.Series("Flow Bytes/s", [row[3] for row in rows])).write_csv(path)
    return path


def test_training_part_keeps_benign_flows_with_utc_time_and_missing_for_infinity(tmp_path):
    source = _csv(tmp_path / "monday.csv", [
        ("2017-07-03 11:56:34.157427", "BENIGN", -1, 10.0),
        ("2017-07-03 11:56:35", "BENIGN", -1, math.inf),
    ])
    record = prepare_cic_part(source, "train", tmp_path / "train.parquet")
    train = pl.read_parquet(tmp_path / "train.parquet")
    assert train.columns == ["ts", *CIC_FLOW_FEATURES, "Src IP", "Src Port",
                             "Dst IP", "Dst Port", "Protocol", "sos_observation_id"]
    assert train["Src IP"].to_list() == ["192.0.2.1", "192.0.2.1"]
    assert train["sos_observation_id"].n_unique() == 2
    assert record["observation_identity"]["source_column"] == "sos_observation_id"
    assert str(train.schema["ts"]) == "Datetime(time_unit='us', time_zone='UTC')"
    assert train["Flow Bytes/s"].to_list() == [10.0, None]
    assert record["nonfinite_to_missing"] == {"Flow Bytes/s": 1}


def test_training_part_with_attack_flows_is_rejected(tmp_path):
    source = _csv(tmp_path / "monday.csv", [("2017-07-03 11:56:34", "DDoS", -1, 1.0)])
    with pytest.raises(ValueError, match="정상"):
        prepare_cic_part(source, "train", tmp_path / "train.parquet")


def test_evaluation_part_excludes_attempted_flows_and_binarizes_labels(tmp_path):
    source = _csv(tmp_path / "friday.csv", [
        ("2017-07-07 10:00:00", "BENIGN", -1, 1.0),
        ("2017-07-07 10:00:01", "DDoS", -1, 2.0),
        ("2017-07-07 10:00:02", "Botnet - Attempted", 6, 3.0),
    ])
    record = prepare_cic_part(source, "evaluation", tmp_path / "evaluation.parquet")
    evaluation = pl.read_parquet(tmp_path / "evaluation.parquet")
    assert evaluation.columns[:3] == ["ts", "label", "attack"]
    assert evaluation["label"].to_list() == [0, 1]
    assert record["excluded_attempted"] == {"Botnet - Attempted": 1}
    assert record["rows"] == 2


def test_source_without_required_columns_is_rejected(tmp_path):
    path = tmp_path / "tuesday.csv"
    pl.DataFrame({"Timestamp": ["2017-07-04 10:00:00"], "Label": ["BENIGN"],
                  "Attempted Category": [-1]}).write_csv(path)
    with pytest.raises(ValueError, match="필수 컬럼 없음"):
        prepare_cic_part(path, "evaluation", tmp_path / "out.parquet")


SERVER, CLIENT, OUTSIDE = "192.168.10.50", "192.168.10.9", "172.16.0.1"


def _connections(path: Path, rows: list[tuple]) -> Path:
    """(시각, 출발, 도착, 도착 포트, 보낸 바이트, 받은 바이트, 패킷 수, 레이블, 시도 분류) 행의 원본 형식 CSV."""
    columns = ("Timestamp", "Src IP", "Dst IP", "Dst Port", "Total Length of Fwd Packet",
               "Total Length of Bwd Packet", "Total Fwd Packet", "Label", "Attempted Category")
    pl.DataFrame(rows, schema=columns, orient="row").with_columns(pl.lit(1).alias("Total Bwd packets")).write_csv(path)
    return path


def test_host_minutes_count_each_direction_of_internal_hosts(tmp_path):
    source = _connections(tmp_path / "tuesday.csv", [
        ("2017-07-04 17:10:05.5", OUTSIDE, SERVER, 22, 10, 30, 1, "SSH-Patator", -1),
        ("2017-07-04 17:10:20", OUTSIDE, SERVER, 22, 10, 0, 3, "SSH-Patator", -1),
        ("2017-07-04 17:10:59.9", CLIENT, SERVER, 80, 5, 100, 9, "BENIGN", -1),
        ("2017-07-04 17:11:00", CLIENT, "192.168.10.255", 137, 7, 0, 1, "BENIGN", -1),
    ])
    record = prepare_host_minutes([source], "evaluation", tmp_path / "out.parquet")
    rows = {(row["ts"].strftime("%H:%M"), row["host"]): row for row in pl.read_parquet(tmp_path / "out.parquet").to_dicts()}
    # 브로드캐스트와 외부 주소는 호스트로 세지 않는다.
    assert set(rows) == {("17:10", SERVER), ("17:10", CLIENT), ("17:11", CLIENT)}
    server = rows["17:10", SERVER]
    assert {name.removeprefix("in_"): server[name] for name in HOST_MINUTE_FEATURES if name.startswith("in_")} == {
        "flow_count": 3, "peer_count": 2, "port_count": 2, "repeat_count": 2, "no_reply_percent": pytest.approx(100 / 3),
        "packet_median": 4.0, "sent_bytes": 130.0, "received_bytes": 25.0}
    assert all(server[name] == 0 for name in HOST_MINUTE_FEATURES if name.startswith("out_"))
    assert (server["label"], server["attack"]) == (1, "SSH-Patator")
    client = rows["17:10", CLIENT]
    assert (client["label"], client["attack"]) == (0, "BENIGN")
    assert (client["out_sent_bytes"], client["out_received_bytes"], client["in_flow_count"]) == (5.0, 100.0, 0)
    assert record["attacks"] == {"BENIGN": 2, "SSH-Patator": 1}
    assert set(record["column_metadata"]) >= set(HOST_MINUTE_FEATURES)


def test_host_minutes_leave_out_minutes_known_only_from_attempted_attacks(tmp_path):
    rows = [("2017-07-07 13:10:00", OUTSIDE, SERVER, 80, 1, 1, 1, "Botnet - Attempted", 6),
            ("2017-07-07 13:11:00", OUTSIDE, SERVER, 80, 1, 1, 1, "Botnet - Attempted", 6),
            ("2017-07-07 13:11:30", OUTSIDE, SERVER, 80, 1, 1, 1, "Botnet", -1)]
    source = _connections(tmp_path / "friday.csv", rows)
    record = prepare_host_minutes([source], "evaluation", tmp_path / "out.parquet")
    prepared = pl.read_parquet(tmp_path / "out.parquet")
    # 공격이 확인된 분은 같은 분의 시도까지 포함한 실제 연결 수를 유지한다.
    assert prepared.select("attack", "in_flow_count").rows() == [("Botnet", 2)]
    assert record["excluded_attempted"] == {"minutes": 1}
    with pytest.raises(ValueError, match="정상"):
        prepare_host_minutes([source], "train", tmp_path / "train.parquet")


def test_recorded_attacks_name_the_host_and_stay_within_the_analyzed_days():
    from datetime import datetime

    source = next(item for item in public_datasets.catalog() if item["id"] == "cic-ids2017-host-minutes")
    bounds = [(datetime.fromisoformat(event["start"]), datetime.fromisoformat(event["end"])) for event in source["events"]]
    assert bounds == sorted(bounds) and all(start < end and start.date() == end.date() for start, end in bounds)
    assert {start.day for start, _ in bounds} == {4, 5, 6, 7}
    assert all(event["group"].startswith("192.168.10.") for event in source["events"])


def _archive(tmp_path: Path) -> tuple[bytes, object]:
    """월요일·수요일 CSV를 담은 zip과, 그 zip을 고정 해시로 가리키는 카탈로그 원본."""
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as bundle:
        for member, rows in [
            ("monday.csv", [("2017-07-03 10:00:00", "BENIGN", -1, 1.0)]),
            ("wednesday.csv", [("2017-07-05 10:00:00", "BENIGN", -1, 1.0),
                               ("2017-07-05 10:00:01", "DoS Hulk", -1, 2.0)]),
        ]:
            bundle.write(_csv(tmp_path / member, rows), member)
    data = buffer.getvalue()
    source = replace(SOURCES["cic-ids2017-cns2022"], sha256=hashlib.sha256(data).hexdigest(),
                     size_bytes=len(data))
    return data, source


class _Response(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.close()


def test_download_is_verified_then_reused_from_cache_without_network(tmp_path, monkeypatch):
    data, source = _archive(tmp_path)
    calls = []
    monkeypatch.setattr(public_datasets.urllib.request, "urlopen",
                        lambda url, timeout: calls.append(url) or _Response(data))
    cache = tmp_path / "cache"
    assert fetch_archive(source, cache).read_bytes() == data
    monkeypatch.setattr(public_datasets.urllib.request, "urlopen",
                        lambda url, timeout: pytest.fail("검증된 캐시가 있으면 다시 받지 않는다"))
    assert fetch_archive(source, cache).read_bytes() == data
    assert calls == [source.url]


@pytest.mark.parametrize("served", [b"different-bytes", b"x" * 10_000_000])
def test_download_with_another_hash_or_size_is_rejected_without_leaving_files(tmp_path, monkeypatch, served):
    _, source = _archive(tmp_path)
    monkeypatch.setattr(public_datasets.urllib.request, "urlopen", lambda url, timeout: _Response(served))
    cache = tmp_path / "cache"
    with pytest.raises(PlatformError) as caught:
        fetch_archive(source, cache)
    assert caught.value.code == "SOS-PUBLIC-DATA-MISMATCH"
    assert list(cache.iterdir()) == []


def test_unreachable_source_is_reported_as_unavailable(tmp_path, monkeypatch):
    _, source = _archive(tmp_path)

    def refuse(url, timeout):
        raise urllib.error.URLError("offline")

    monkeypatch.setattr(public_datasets.urllib.request, "urlopen", refuse)
    with pytest.raises(PlatformError) as caught:
        fetch_archive(source, tmp_path / "cache")
    assert caught.value.code == "SOS-PUBLIC-DATA-UNAVAILABLE"


def _spec(source, part="evaluation-wednesday", **override):
    return {"source_id": source.id, "part": part, "sha256": source.sha256,
            "terms_version": source.terms_version, "recipe_version": source.recipe_version, **override}


def test_import_prepares_the_requested_part_independently_of_default_production(tmp_path, monkeypatch):
    # 기본 학습 입력을 좁혀도 원본 준비 판본은 동일한 컬럼을 유지한다.
    preset = production_presets.default_production("network_flow_anomaly")
    monkeypatch.setitem(production_presets._DEFAULTS, "network_flow_anomaly",
                        replace(preset, features=("Flow Duration",)))
    # 기본 생산 설정을 제거하더라도 분석 주제는 계속 탐색할 수 있다.
    monkeypatch.delitem(production_presets._DEFAULTS, "activity_anomaly")
    client = TestClient(create_app(tmp_path / "api", identity=IdentitySettings("development", {})))
    response = client.get("/api/topics")
    assert response.status_code == 200
    topics = {topic["id"]: topic for topic in response.json()}
    assert topics["network_flow_anomaly"]["starter_features"] == ["Flow Duration"]
    assert topics["activity_anomaly"]["starter_features"] == []
    assert topics["activity_anomaly"]["starter_output_type"] is None
    data, source = _archive(tmp_path)
    monkeypatch.setitem(SOURCES, source.id, source)
    cache = tmp_path / "cache"
    cache.mkdir()
    (cache / f"{source.sha256}.zip").write_bytes(data)
    result = import_part(cache, _spec(source), tmp_path / "out.parquet")
    assert result["dataset_name"] == "cic-ids2017-cns2022-evaluation-wednesday.parquet"
    assert result["public_source"]["sha256"] == source.sha256
    assert result["attacks"] == {"BENIGN": 1, "DoS Hulk": 1}
    prepared = pl.read_parquet(tmp_path / "out.parquet")
    assert prepared["label"].to_list() == [0, 1]
    assert prepared.columns[3:3 + len(CIC_FLOW_FEATURES)] == list(CIC_FLOW_FEATURES)


@pytest.mark.parametrize("override", [{"terms_version": "old"}, {"recipe_version": "0"}, {"part": "unknown"}])
def test_import_accepted_under_other_terms_or_recipe_is_not_run(tmp_path, monkeypatch, override):
    _, source = _archive(tmp_path)
    monkeypatch.setattr(public_datasets.urllib.request, "urlopen",
                        lambda url, timeout: pytest.fail("확인하지 않은 조건으로 원본을 받지 않는다"))
    with pytest.raises(PlatformError) as caught:
        import_part(tmp_path / "cache", _spec(SOURCES[source.id], **override), tmp_path / "out.parquet")
    assert caught.value.code == "SOS-PUBLIC-DATA-MISMATCH"


def test_recorded_events_point_to_observed_columns_within_the_analysis_period():
    from datetime import datetime

    from sos_platform.metropt3 import METROPT3_CALIBRATION_END, METROPT3_FEATURES

    events = next(item for item in public_datasets.catalog() if item["id"] == "metropt3")["events"]
    bounds = [(datetime.fromisoformat(event["start"]), datetime.fromisoformat(event["end"])) for event in events]
    assert len(events) == 4 and bounds == sorted(bounds)
    assert all(METROPT3_CALIBRATION_END <= start < end for start, end in bounds)
    assert all(set(event["features"]) <= set(METROPT3_FEATURES) for event in events)


def test_metropt3_preserves_unlabeled_observations_and_later_period(tmp_path):
    from sos_platform.metropt3 import METROPT3_ANALOG_FEATURES, METROPT3_STATE_FEATURES

    source = tmp_path / "metropt.csv"
    pl.DataFrame({
        "": [0, 10, 20],
        "timestamp": ["2020-02-01 00:00:00", "2020-03-31 23:59:50", "2020-04-01 00:00:00"],
        **{name: [1.5, 2.0, 3.5] for name in METROPT3_ANALOG_FEATURES},
        **{name: [1.0, 0.0, 1.0] for name in METROPT3_STATE_FEATURES},
    }).write_csv(source)
    metro = SOURCES["metropt3"]
    whole, later = tmp_path / "all.parquet", tmp_path / "later.parquet"
    metro.prepare([source], "observations", whole)
    record = metro.prepare([source], "analysis", later)
    observed = pl.read_parquet(whole)
    analysis = pl.read_parquet(later)
    assert observed.height == 3 and analysis.height == 1
    assert analysis["source_timestamp"].to_list() == ["2020-04-01 00:00:00"]
    assert analysis["Oil_temperature"].to_list() == [3.5]
    assert analysis["COMP"].dtype == pl.Int8 and analysis["COMP"].to_list() == [1]
    assert "label" not in analysis.columns
    assert record["column_metadata"]["Oil_temperature"]["unit"] == "°C"
    assert record["column_metadata"]["COMP"]["value_kind"] == "binary"
    assert record["observation_identity"]["source_column"] == "sos_observation_id"
