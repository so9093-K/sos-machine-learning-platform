"""공개 데이터 가져오기: 준비한 Dataset의 의미와 원본 확인(고정 해시·캐시·이용 조건 판본)."""

import hashlib
import io
import math
import zipfile
from dataclasses import replace
from pathlib import Path

import polars as pl
import pytest

from sos_platform import public_datasets
from sos_platform.cic_host_minutes import HOST_MINUTE_FEATURES, prepare_host_minutes
from sos_platform.cic_ids2017 import CIC_FLOW_FEATURES, prepare_cic_part
from sos_platform.errors import PlatformError
from sos_platform.public_datasets import SOURCES, fetch_archive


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


@pytest.mark.parametrize("served", [b"different-bytes", b"x" * 10_000_000])
def test_download_with_another_hash_or_size_is_rejected_without_leaving_files(tmp_path, monkeypatch, served):
    _, source = _archive(tmp_path)
    monkeypatch.setattr(public_datasets.urllib.request, "urlopen", lambda url, timeout: _Response(served))
    cache = tmp_path / "cache"
    with pytest.raises(PlatformError) as caught:
        fetch_archive(source, cache)
    assert caught.value.code == "SOS-PUBLIC-DATA-MISMATCH"
    assert list(cache.iterdir()) == []
