"""카탈로그의 공개 원본을 SOS와 같은 규칙으로 외부 생산용 파일로 준비한다."""

import argparse
import json
import sys
import zipfile
from pathlib import Path
from tempfile import TemporaryDirectory

import polars as pl

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from sos_platform.production_presets import default_production  # noqa: E402
from sos_platform.public_datasets import (  # noqa: E402
    SOURCES,
    archive_sha256,
    prepare_archive_part,
    prepared_dataset_name,
)


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-id", choices=SOURCES, required=True)
    parser.add_argument("--source", type=Path, required=True, help="카탈로그 원본 zip")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args(argv)
    source = SOURCES[args.source_id]
    if archive_sha256(args.source) != source.sha256:
        raise SystemExit(f"{source.title}: 원본 SHA-256이 카탈로그 판본과 다릅니다.")
    args.output.mkdir(parents=True, exist_ok=True)
    parts = {}
    with TemporaryDirectory() as directory, zipfile.ZipFile(args.source) as archive:
        for part in source.parts:
            name = prepared_dataset_name(source, part)
            record = prepare_archive_part(source, part, archive, Path(directory), args.output / name)
            # 원본 출처는 manifest 상단의 단일 기록을 공유한다.
            record.pop("public_source")
            parts[part.id] = {"role": part.role, **record}
            print(f"{part.title}: {record['rows']:,}행 → {name}", flush=True)

    manifest = {"source": source.provenance(), "parts": parts}
    example = source.production_example
    preset = default_production(source.topic)
    features = example and (example.features or (preset.features if preset else None))
    if example is not None and features:
        # 실제 준비 컬럼 의미만 생산 설정에 전달한다. 기본 예시가 바뀌거나 사라져도
        # 준비 파일은 그대로 있고 해당 입력을 사용자가 직접 선택할 수 있다.
        record = parts[example.part_id]
        names = pl.scan_parquet(args.output / record["dataset_name"]).collect_schema().names()
        if set(features).issubset(names):
            manifest["production_example"] = {
                "topic": source.topic, "data_file": record["dataset_name"],
                "features": list(features),
                "feature_metadata": {name: record["column_metadata"][name] for name in features
                                     if name in record.get("column_metadata", {})},
                **({"train_end": example.train_end, "calibration_end": example.calibration_end}
                   if example.train_end is not None else {}),
                **example.options,
            }
    (args.output / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
    )


if __name__ == "__main__":
    main()
