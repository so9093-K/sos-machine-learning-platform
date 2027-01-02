"""CNS2022 정정판 CIC-IDS2017 흐름을 내부 호스트의 1분 단위로 집계하는 준비 판본.

무차별 대입·스캔·서비스 거부는 흐름 하나만 보면 평범하고 같은 시간에 쌓인 양과 대상에서 드러난다.
한 행은 내부 호스트 하나의 UTC 1분이며, 들어온 연결과 나간 연결을 나누어 센다.
"""

from collections.abc import Sequence
from datetime import UTC, datetime
from pathlib import Path

import polars as pl

from .cic_ids2017 import NOT_ATTEMPTED
from .ml_observation_identity import OBSERVATION_ID_COLUMN
from .observation_preparation import materialize_observation_ids

HOST_MINUTE_SOURCE_ID = "cic-ids2017-host-minutes"
HOST_MINUTE_RECIPE_VERSION = "1"
HOST_COLUMN = "host"
# 제공처가 공개한 내부망 대역. 브로드캐스트 주소는 호스트가 아니다.
_INTERNAL_PREFIX = "192.168.10."
_BROADCAST = "192.168.10.255"
_BENIGN = "BENIGN"
_FORWARD_BYTES, _BACKWARD_BYTES = "Total Length of Fwd Packet", "Total Length of Bwd Packet"
_FORWARD_PACKETS, _BACKWARD_PACKETS = "Total Fwd Packet", "Total Bwd packets"
# 집계에 쓰는 컬럼만 정해진 자료형으로 읽는다. 전체 파일을 훑어 자료형을 추정하지 않는다.
_COLUMNS = {
    "Timestamp": pl.String, "Src IP": pl.String, "Dst IP": pl.String, "Dst Port": pl.Int64,
    _FORWARD_BYTES: pl.Float64, _BACKWARD_BYTES: pl.Float64, _FORWARD_PACKETS: pl.Float64, _BACKWARD_PACKETS: pl.Float64,
    "Label": pl.String, "Attempted Category": pl.Int64,
}


def _inputs(side: str, group: str, sent: str, received: str) -> dict[str, dict[str, str]]:
    def item(label: str, unit: str, description: str) -> dict[str, str]:
        # 묶음 제목이 보이지 않는 화면에서도 구별되도록 이름에 연결 방향을 넣는다.
        return {"label": f"{group}{label}", "unit": unit, "display_group": group,
                "description": f"1분 동안 {description}. {group}이 없으면 0."}

    return {
        f"{side}_flow_count": item(" 수", "건", f"{group}의 수"),
        f"{side}_peer_count": item("의 상대 수", "대", "연결한 서로 다른 상대의 수"),
        f"{side}_port_count": item("의 포트 수", "개", "연결 대상이 된 서로 다른 포트의 수"),
        f"{side}_repeat_count": item("의 최대 반복", "건", "한 상대와 한 포트에 몰린 연결의 최대 수"),
        f"{side}_no_reply_percent": item("의 무응답 비율", "%", "받은 쪽이 데이터를 돌려주지 않은 연결의 비율"),
        f"{side}_packet_median": item("당 패킷 수", "개", "연결 하나가 주고받은 패킷 수의 중앙값"),
        f"{side}_sent_bytes": item("로 보낸 데이터", "B", sent),
        f"{side}_received_bytes": item("로 받은 데이터", "B", received),
    }


_INPUTS = {
    **_inputs("in", "들어온 연결", "이 호스트가 돌려준 데이터의 크기", "상대가 이 호스트에 보낸 데이터의 크기"),
    **_inputs("out", "나간 연결", "이 호스트가 상대에 보낸 데이터의 크기", "상대가 이 호스트에 돌려준 데이터의 크기"),
}
HOST_MINUTE_FEATURES = tuple(_INPUTS)
_COLUMN_METADATA = {
    "ts": {"label": "1분 구간 시작", "description": "흐름 시작 시각(UTC)을 분 단위로 내린 시각", "temporal_semantics": "instant"},
    HOST_COLUMN: {"label": "호스트", "description": "내부망 호스트의 IP 주소"},
    **_INPUTS,
}


def _at(day: int, hour: int, minute: int) -> datetime:
    return datetime(2017, 7, day, hour, minute, tzinfo=UTC)


# 정정판 레이블이 기록된 첫 분과 마지막 분의 끝(UTC). 대상과 순서는 제공처가 공개한 공격 시간표와 대조했다.
# 여러 호스트가 참여한 공격은 레이블이 가장 많이 기록된 호스트 하나를 대상으로 적는다.
# https://www.unb.ca/cic/datasets/ids-2017.html
CIC_ATTACKS = (
    ("FTP 무차별 대입", "FTP 로그인을 짧은 간격으로 반복", "192.168.10.50", _at(4, 12, 19), _at(4, 13, 21)),
    ("SSH 무차별 대입", "SSH 로그인을 짧은 간격으로 반복", "192.168.10.50", _at(4, 17, 9), _at(4, 18, 12)),
    ("DoS Slowloris", "웹 연결을 많이 열어 놓고 요청을 끝내지 않음", "192.168.10.50", _at(5, 12, 48), _at(5, 13, 11)),
    ("DoS Slowhttptest", "웹 요청을 아주 느리게 보내 연결을 붙잡음", "192.168.10.50", _at(5, 13, 15), _at(5, 13, 36)),
    ("DoS Hulk", "웹 서버에 매번 다른 요청을 대량으로 보냄", "192.168.10.50", _at(5, 13, 43), _at(5, 14, 2)),
    ("DoS GoldenEye", "웹 연결을 계속 유지하며 요청을 반복", "192.168.10.50", _at(5, 14, 10), _at(5, 14, 20)),
    ("Heartbleed", "OpenSSL 취약점으로 서버 메모리의 내용을 읽음", "192.168.10.51", _at(5, 18, 12), _at(5, 18, 33)),
    ("웹 로그인 무차별 대입", "웹 로그인 화면에 비밀번호를 반복 입력", "192.168.10.50", _at(6, 12, 19), _at(6, 13, 0)),
    ("웹 스크립트 삽입(XSS)", "웹 입력란에 스크립트를 넣는 요청을 반복", "192.168.10.50", _at(6, 13, 16), _at(6, 13, 35)),
    ("SQL 삽입", "웹 입력란에 데이터베이스 명령을 넣음", "192.168.10.50", _at(6, 13, 35), _at(6, 13, 43)),
    ("내부 침투", "내려받은 악성 파일로 내부 PC를 외부에서 조종", "192.168.10.8", _at(6, 17, 19), _at(6, 18, 5)),
    ("내부망 스캔", "침투한 PC가 내부망의 다른 기기와 포트를 훑음", "192.168.10.8", _at(6, 18, 5), _at(6, 18, 47)),
    ("봇넷", "감염된 PC가 외부 명령 서버에 주기적으로 접속", "192.168.10.15", _at(7, 13, 6), _at(7, 14, 2)),
    ("포트 스캔", "열려 있는 포트를 찾으려고 여러 포트에 접속", "192.168.10.50", _at(7, 16, 55), _at(7, 18, 24)),
    ("DDoS", "외부 PC 여러 대가 웹 서버에 동시에 요청을 쏟아냄", "192.168.10.50", _at(7, 18, 56), _at(7, 19, 17)),
)


def _flows(path: Path) -> pl.LazyFrame:
    """집계에 필요한 원본 컬럼만 읽는다. 관측 시각은 문서상 UTC이며 시간대 표기가 없어 UTC로 명시한다."""
    frame = pl.scan_csv(path, schema_overrides=_COLUMNS)
    schema = frame.collect_schema()
    missing = [name for name in _COLUMNS if name not in schema]
    if missing:
        raise ValueError(f"{path.name}: 필수 컬럼 없음 · {', '.join(missing)}")
    return frame.select(
        pl.col("Timestamp").str.to_datetime("%Y-%m-%d %H:%M:%S%.f", time_zone="UTC", strict=True)
        .dt.truncate("1m").alias("ts"),
        pl.col("Src IP").alias("source"), pl.col("Dst IP").alias("target"), pl.col("Dst Port").alias("port"),
        pl.col(_FORWARD_BYTES).alias("forward"), pl.col(_BACKWARD_BYTES).alias("backward"),
        (pl.col(_FORWARD_PACKETS) + pl.col(_BACKWARD_PACKETS)).alias("packets"),
        pl.col("Label").alias("attack"),
        (pl.col("Attempted Category") != NOT_ATTEMPTED).alias("attempted"),
    )


def _side(flows: pl.LazyFrame, side: str, host: str, peer: str, sent: str, received: str) -> pl.LazyFrame:
    """한 방향의 연결을 호스트·분 단위로 센다."""
    return (
        flows.filter(pl.col(host).str.starts_with(_INTERNAL_PREFIX) & (pl.col(host) != _BROADCAST))
        .group_by("ts", pl.col(host).alias(HOST_COLUMN), pl.col(peer).alias("peer"), "port")
        .agg(pl.len().alias("flows"), (pl.col("backward") == 0).sum().alias("no_reply"),
             pl.col("packets"), pl.col(sent).sum().alias("sent"), pl.col(received).sum().alias("received"))
        .group_by("ts", HOST_COLUMN)
        .agg(
            pl.col("flows").sum().cast(pl.Int64).alias(f"{side}_flow_count"),
            pl.col("peer").n_unique().cast(pl.Int64).alias(f"{side}_peer_count"),
            pl.col("port").n_unique().cast(pl.Int64).alias(f"{side}_port_count"),
            pl.col("flows").max().cast(pl.Int64).alias(f"{side}_repeat_count"),
            (100 * pl.col("no_reply").sum() / pl.col("flows").sum()).alias(f"{side}_no_reply_percent"),
            pl.col("packets").explode(empty_as_null=False).median().alias(f"{side}_packet_median"),
            pl.col("sent").sum().alias(f"{side}_sent_bytes"),
            pl.col("received").sum().alias(f"{side}_received_bytes"),
        )
    )


def _labels(flows: pl.LazyFrame) -> pl.LazyFrame:
    """호스트·분마다 가장 많이 기록된 공격 레이블과 효과 없이 끝난 시도의 유무."""
    ends = pl.concat([flows.select("ts", pl.col(name).alias(HOST_COLUMN), "attack", "attempted")
                      for name in ("source", "target")])
    attacked = (
        ends.filter((pl.col("attack") != _BENIGN) & ~pl.col("attempted"))
        .group_by("ts", HOST_COLUMN, "attack").len()
        .sort(["len", "attack"], descending=[True, False])
        .group_by("ts", HOST_COLUMN, maintain_order=True).agg(pl.col("attack").first())
    )
    attempted = (ends.filter(pl.col("attempted")).select("ts", HOST_COLUMN).unique()
                 .with_columns(pl.lit(True).alias("attempted")))
    return attacked.join(attempted, on=["ts", HOST_COLUMN], how="full", coalesce=True)


def _host_minutes(path: Path) -> pl.DataFrame:
    """원본 파일 하나의 호스트·분별 입력값과 레이블."""
    # 필요한 컬럼만 먼저 읽어 둔다. 방향·레이블 집계마다 큰 CSV를 다시 훑지 않는다.
    flows = _flows(path).collect(engine="streaming").lazy()
    incoming = _side(flows, "in", "target", "source", "backward", "forward")
    outgoing = _side(flows, "out", "source", "target", "forward", "backward")
    return (
        incoming.join(outgoing, on=["ts", HOST_COLUMN], how="full", coalesce=True)
        .with_columns(pl.col(HOST_MINUTE_FEATURES).fill_null(0))
        .join(_labels(flows), on=["ts", HOST_COLUMN], how="left")
        .collect(engine="streaming")
    )


def prepare_host_minutes(sources: Sequence[Path], role: str, output: Path) -> dict:
    """원본 흐름 CSV를 내부 호스트의 1분 단위 불변 Dataset으로 집계한다.

    - 연결이 하나도 없는 호스트의 분은 행을 만들지 않는다. 한 방향의 연결만 없으면 그 방향의 값은 0이다.
    - `train`은 정상만 허용한다. `evaluation`은 공격 흐름에 참여한 호스트의 분을 `label` 1로 두고
      가장 많이 기록된 원본 레이블을 `attack`에 남긴다.
    - 효과 없이 끝난 공격 시도만 있는 분은 정상·공격 어느 쪽으로도 단정할 수 없어 뺀다.

    Returns:
        행 수·공격 유형별 분 수·제외한 분 수와 컬럼 의미. Job 결과와 manifest에 남긴다.

    Raises:
        ValueError: 필수 컬럼이 없거나, 학습 입력에 정상이 아닌 흐름이 있거나, 한 호스트의 1분이 여러 파일에 나뉘어 있다.
    """
    # 원본은 하루가 파일 하나다. 한 번에 하루씩 읽어 메모리 사용이 날짜 수에 따라 늘지 않게 한다.
    minutes = pl.concat([_host_minutes(path) for path in sources]).sort("ts", HOST_COLUMN)
    if minutes.select("ts", HOST_COLUMN).is_duplicated().any():
        raise ValueError("같은 호스트의 1분이 여러 원본 파일에 나뉘어 있습니다.")
    if role == "train" and (minutes["attack"].count() or minutes["attempted"].any()):
        raise ValueError("학습 입력에 정상(BENIGN)이 아닌 흐름이 있습니다.")
    kept = minutes.filter(pl.col("attack").is_not_null() | pl.col("attempted").is_null())
    labels = [] if role == "train" else [
        pl.col("attack").is_not_null().cast(pl.Int8).alias("label"), pl.col("attack").fill_null(_BENIGN),
    ]
    prepared = kept.select("ts", HOST_COLUMN, *labels, *HOST_MINUTE_FEATURES)
    identity = materialize_observation_ids(prepared.lazy(), output, column=OBSERVATION_ID_COLUMN)
    return {
        "rows": prepared.height,
        "column_metadata": {name: dict(item) for name, item in _COLUMN_METADATA.items()},
        "observation_context_columns": ["ts", HOST_COLUMN],
        **identity,
        "attacks": dict(kept.group_by(pl.col("attack").fill_null(_BENIGN)).len().sort("attack").iter_rows()),
        "excluded_attempted": {"minutes": minutes.height - kept.height},
    }
