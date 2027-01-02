"""전국·지역별 시간별 전력수요와 날씨·달력을 모델 입력으로 준비한다.

전국 수요는 한국전력거래소(공공데이터포털 15065266), 지역별 사용량은 한국전력공사(15151157)의 공개 파일(이용허락범위
제한 없음), 날씨는 Open-Meteo의 과거 기상 추정값(CC BY 4.0), 공휴일은 `dagster` 의존성 그룹의 `holidays` 패키지를 쓴다.

    uv run --locked --group dagster python scripts/prepare_power_demand.py --output dagster/inputs/power-demand
"""

import argparse
import hashlib
import io
import json
import zipfile
from datetime import date
from http.cookiejar import CookieJar
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlencode
from urllib.request import HTTPCookieProcessor, build_opener

import polars as pl

from sos_platform.ml_demand import DEMAND_INPUTS, DEMAND_REGIONS
from sos_platform.ml_demand_inputs import (
    CITIES,
    TIME_METADATA,
    WEATHER_HISTORY_API,
    calendar_days,
    demand_inputs,
    read_url,
    weather_hours,
)
from sos_platform.ml_demand_training import DEMAND_TARGET, DEMAND_TARGET_RECORD, DEMAND_TIME
from sos_platform.observation_preparation import materialize_observation_ids

DEMAND_PAGE = "https://www.data.go.kr/data/15065266/fileData.do"
DEMAND_DOWNLOAD = "https://www.data.go.kr/cmm/cmm/fileDownload.do"
# 연도별 원본의 파일 식별자와 SHA-256. 2020년은 2013~2020년을 담은 파일에 있다.
DEMAND_FILES = {
    2020: ("FILE_000000002367495", "bf933e748a536e609c9f44e839137f730d1d02dbb8f6f8feb63a4eca3c186c70"),
    2021: ("FILE_000000002972382", "b03e715c71f246ef9a0940c5afdee131e6612bb4d14880e1f8526a5425c080b3"),
    2022: ("FILE_000000002971661", "b518364f6e4a9c6c64f69a1f42225954ff2ee603e6087ac03fd2f7ccdafe53e8"),
    2023: ("FILE_000000002971616", "ebbe4b2e65837bfd392b91e0ba75426e22ba410e14a53fe03c0ff36b7f2a9a12"),
    2024: ("FILE_000000003092319", "3106d02f8fb7fd4779ca01a30f8b84352f74c166472e11c73abc830478273a0f"),
    2025: ("FILE_000000007776742", "1806c6db4d52ed5818716b84538923a2bcef0ca4ae9e0bac5876b1ee0c4ac903"),
}
REGION_PAGE = "https://www.data.go.kr/data/15151157/fileData.do"
# 2022~2024년 한국전력 지역본부별 사용량.
REGION_FILE = ("FILE_000000003516715", "d6ee8b70b1c49f6b4f0bdd198992e81b783a0d070447a4153e3101863ee89df1")
REGION_OFFICES = dict(zip(DEMAND_REGIONS, (
    ("서울본부", "남서울본부"), ("인천본부", "경기본부", "경기북부본부"), ("강원본부",), ("충북본부",), ("대전세종충남본부",),
    ("전북본부",), ("광주전남본부",), ("대구본부", "경북본부"), ("부산울산본부", "경남본부"), ("제주본부",),
), strict=True))
EVALUATION_START = date(2025, 1, 1)


def read_demand(raw: bytes) -> pl.DataFrame:
    """하루 한 행·24시간 열의 원본을 한 시간 한 행으로 바꾼다. 원본의 1시는 0~1시의 사용량이다."""
    if raw[:2] == b"PK":
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            (member,) = [name for name in archive.namelist() if name.lower().endswith(".csv")]
            raw = archive.read(member)
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = raw.decode("cp949")
    rows = [line.replace('"', "").split(",") for line in text.splitlines()[1:] if line.strip()]
    return pl.DataFrame(
        [(row[0].replace("/", "-").replace(".", "-"), hour, float(row[hour + 1])) for row in rows for hour in range(24)],
        schema={"day": pl.String, "hour": pl.Int64, DEMAND_TARGET: pl.Float64}, orient="row",
    ).with_columns(pl.col("day").str.to_date("%Y-%m-%d"))


def read_regions(raw: bytes) -> pl.DataFrame:
    """본부마다 한 행인 원본을 `ts`와 지역별 사용량(MWh)의 한 시간 한 행으로 바꾼다. 원본의 1시는 0~1시다."""
    offices = [office for group in REGION_OFFICES.values() for office in group]
    usage = pl.read_csv(raw, schema_overrides={"기준시": pl.Int64, "전력사용량": pl.Float64}).pivot(
        on="본부명", index=["기준일자", "기준시"], values="전력사용량")
    if set(usage.columns) != {"기준일자", "기준시", *offices} or usage.select(offices).null_count().sum_horizontal().item():
        raise SystemExit("지역별 사용량의 본부 구성이 다르거나 빠진 시간이 있습니다.")
    return usage.select(
        (pl.col("기준일자").str.to_datetime("%Y-%m-%d", time_unit="us", time_zone="UTC")
         + pl.duration(hours=pl.col("기준시") - 1)).alias(DEMAND_TIME),
        *[pl.sum_horizontal(group).alias(region) for region, group in REGION_OFFICES.items()],
    ).sort(DEMAND_TIME)


def download(page: str, file_id: str, digest: str) -> bytes:
    """공공데이터포털의 파일. 고정한 판본과 내용이 다르면 중단한다."""
    opener = build_opener(HTTPCookieProcessor(CookieJar()))
    opener.addheaders = [("User-Agent", "Mozilla/5.0"), ("Referer", page)]
    read_url(opener.open, page)
    raw = read_url(opener.open, DEMAND_DOWNLOAD + "?" + urlencode({"atchFileId": file_id, "fileDetailSn": 1, "insertDataPrcus": "N"}))
    if hashlib.sha256(raw).hexdigest() != digest:
        raise SystemExit(f"{page}: 원본 SHA-256이 고정한 판본과 다릅니다.")
    return raw


def demand_history() -> pl.DataFrame:
    """고정한 원본 판본의 시간별 전국 전력수요."""
    return pl.concat([
        read_demand(download(DEMAND_PAGE, *source)).filter(pl.col("day").dt.year() == year)
        for year, source in DEMAND_FILES.items()
    ]).sort("day", "hour")


def _record(path: Path, frame: pl.DataFrame) -> dict:
    return {"file": path.name, "rows": frame.height, "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
            "observed_start": frame[DEMAND_TIME].min().isoformat(), "observed_end": frame[DEMAND_TIME].max().isoformat()}


def prepare(output: Path) -> dict:
    """학습 기간과 이후 1년, 지역별 사용량을 나누어 저장하고 출처·입력 의미를 manifest에 남긴다."""
    demand, regions = demand_history(), read_regions(download(REGION_PAGE, *REGION_FILE))
    start, end = demand["day"].min(), demand["day"].max()
    inputs = demand_inputs(calendar_days(start, end), weather_hours(WEATHER_HISTORY_API, start, end))
    frame = inputs.join(demand.select(
        (pl.col("day").cast(pl.Datetime("us", "UTC")) + pl.duration(hours=pl.col("hour"))).alias(DEMAND_TIME), DEMAND_TARGET,
    ), on=DEMAND_TIME, how="left").sort(DEMAND_TIME)
    if frame.height != inputs.height or frame[DEMAND_TARGET].null_count():
        raise SystemExit("전력수요 기록에 빠지거나 겹친 시간이 있습니다.")
    output.mkdir(parents=True, exist_ok=True)
    prepared = {}
    with TemporaryDirectory(prefix="prepared-", dir=output) as temporary:
        for role, part in (("train", frame.filter(pl.col(DEMAND_TIME).dt.date() < EVALUATION_START)),
                           ("analysis", frame.filter(pl.col(DEMAND_TIME).dt.date() >= EVALUATION_START))):
            name = f"power-demand-{role}.parquet"
            pending = Path(temporary) / name
            materialize_observation_ids(part.lazy(), pending, column="sos_observation_id")
            prepared[role] = _record(pending, part)
            pending.replace(output / name)
        name = "power-demand-regions.parquet"
        pending = Path(temporary) / name
        regions.write_parquet(pending)
        prepared["regions"] = _record(pending, regions)
        pending.replace(output / name)
    manifest = {
        "sources": [
            {"title": "한국전력거래소 시간별 전국 전력수요량", "url": DEMAND_PAGE, "terms": "이용허락범위 제한 없음",
             "files": {str(year): digest for year, (_, digest) in DEMAND_FILES.items()}},
            {"title": "한국전력공사 시간별 전력사용량", "url": REGION_PAGE, "terms": "이용허락범위 제한 없음",
             "files": {"2022-2024": REGION_FILE[1]}, "offices": REGION_OFFICES},
            {"title": "Open-Meteo Historical Weather API", "url": "https://open-meteo.com/en/docs/historical-weather-api",
             "terms": "CC BY 4.0", "cities": list(CITIES)},
        ],
        "prepared": prepared,
        "column_metadata": {
            **DEMAND_INPUTS,
            DEMAND_TIME: TIME_METADATA,
            DEMAND_TARGET: {**DEMAND_TARGET_RECORD, "description": "한 시간 동안의 전국 전력 사용량"},
        },
        "scoring_example": {"observation_id_column": "sos_observation_id", "observation_time_column": DEMAND_TIME,
                            "label_column": DEMAND_TARGET},
    }
    (output / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    return manifest


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--output", required=True, type=Path)
    for role, record in prepare(parser.parse_args().output)["prepared"].items():
        print(f"{role}: {record['rows']:,}시간 · {record['observed_start'][:10]}~{record['observed_end'][:10]}")
