"""PhreshPhish 판본에서 URL 연구용 열만 스트리밍해 로컬 Parquet으로 준비한다."""
import argparse
import hashlib
import io
import json
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.request import Request, urlopen

import polars as pl
import pyarrow.parquet as pq

REPOSITORY = "phreshphish/phreshphish"
REVISION = "eca603e0ecd4f698f8d4d226c088659e72681239"
COLUMNS = ("sha256", "url", "label", "date")
SOURCE = f"https://huggingface.co/datasets/{REPOSITORY}"


class RemoteParquet(io.RawIOBase):
    """공급자의 Parquet byte range만 읽는다. HTML 열은 가져오지 않는다."""

    def __init__(self, url: str):
        self.url = url
        self.position = 0
        data, header = self._range("bytes=-8")
        self.size = int(header.split("/")[-1])
        self.transferred = len(data)

    def _range(self, value: str) -> tuple[bytes, str]:
        req = Request(self.url, headers={"Range": value, "User-Agent": "SOS-research/1.0"})
        for attempt in range(3):
            try:
                with urlopen(req, timeout=60) as response:
                    if response.status != 206:
                        raise OSError("Source did not return a byte range")
                    return response.read(), response.headers["Content-Range"]
            except OSError:
                if attempt == 2:
                    raise
                time.sleep(attempt + 1)
        raise OSError("Source range unavailable")

    def readable(self) -> bool:
        return True

    def seekable(self) -> bool:
        return True

    def tell(self) -> int:
        return self.position

    def seek(self, offset: int, whence: int = 0) -> int:
        self.position = offset if whence == 0 else (
            self.position + offset if whence == 1 else self.size + offset
        )
        return self.position

    def read(self, size: int = -1) -> bytes:
        size = self.size - self.position if size < 0 else min(size, self.size - self.position)
        if size <= 0:
            return b""
        end = self.position + size - 1
        data, header = self._range(f"bytes={self.position}-{end}")
        if header != f"bytes {self.position}-{end}/{self.size}" or len(data) != size:
            raise OSError("Incorrect source byte range")
        self.position += size
        self.transferred += size
        return data

    def readinto(self, buffer) -> int:
        data = self.read(len(buffer))
        buffer[:len(data)] = data
        return len(data)


def prepare(output: Path, *, workers: int = 4) -> dict:
    output.mkdir(parents=True, exist_ok=True)
    with urlopen(f"https://huggingface.co/api/datasets/{REPOSITORY}/revision/{REVISION}",
                 timeout=60) as response:
        info = json.load(response)
    if info["sha"] != REVISION:
        raise ValueError("Source revision differs")
    paths = sorted(item["rfilename"] for item in info["siblings"]
                   if item["rfilename"].startswith("data/") and item["rfilename"].endswith(".parquet"))

    def extract(path: str) -> dict:
        destination = stage / Path(path).name
        url = f"{SOURCE}/resolve/{REVISION}/{path}"
        with RemoteParquet(url) as remote:
            table = pq.ParquetFile(remote, pre_buffer=True).read(columns=list(COLUMNS), use_threads=False)
            transferred = remote.transferred
        temporary = destination.with_suffix(".tmp")
        pq.write_table(table, temporary, compression="zstd")
        temporary.replace(destination)
        return {"source": path, "file": destination.name, "rows": table.num_rows,
                "transferred_bytes": transferred}

    with TemporaryDirectory(prefix="projection-", dir=output) as temporary:
        stage = Path(temporary)
        with ThreadPoolExecutor(max_workers=workers) as executor:
            parts = list(executor.map(extract, paths))
        for split in ("train", "test"):
            files = [stage / part["file"] for part in parts if part["file"].startswith(split + "-")]
            pl.scan_parquet(files).sink_parquet(output / f"phreshphish-{split}.parquet")
    for part in parts:
        part.pop("file")
    from sos_platform.ml_url_training import analysis_dataset

    analysis = analysis_dataset(output / "phreshphish-train.parquet", output / "phreshphish-test.parquet")
    analysis.write_parquet(output / "phreshphish-analysis.parquet")
    prepared = []
    for name in ("train", "test", "analysis"):
        file = output / f"phreshphish-{name}.parquet"
        with file.open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        prepared.append({"file": file.name, "sha256": digest, "rows": pq.read_metadata(file).num_rows})
    manifest = {"source": SOURCE, "revision": REVISION,
                "terms": "CC BY 4.0; anti-phishing research",
                "columns": list(COLUMNS), "parts": parts, "prepared": prepared,
                "column_metadata": {
                    "url": {"label": "URL"},
                    "date": {"label": "수집 날짜"},
                    "hostname": {"label": "호스트", "description": "정규화한 URL의 호스트 이름"},
                    "hostname_seen_in_prior_data": {"label": "이전 데이터의 호스트 관측",
                        "description": "이전 수집 데이터에 같은 호스트가 있었는지 여부"},
                    "label": {"label": "관측 레이블"},
                },
                "scoring_example": {"observation_id_column": "sos_observation_id",
                    "observation_time_column": "date", "observation_group_column": "hostname",
                    "label_column": "label"},
                "analysis": {"file": "phreshphish-analysis.parquet", "rows": analysis.height,
                             "label": {"0": "정상", "1": "피싱"}}}
    (output / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return manifest


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--workers", type=int, default=4, choices=range(1, 9))
    args = parser.parse_args()
    result = prepare(args.output, workers=args.workers)
    print(f"Prepared {sum(part['rows'] for part in result['parts']):,} observations")
