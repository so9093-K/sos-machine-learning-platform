"""MetroPT-3 생산 입력과 후속 분석 파일을 원본 zip에서 준비한다."""

import argparse
import json
import sys
import zipfile
from pathlib import Path
from tempfile import TemporaryDirectory

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from sos_platform.metropt3 import (  # noqa: E402
    METROPT3_CALIBRATION_END,
    METROPT3_SOURCE_ID,
    METROPT3_TRAIN_END,
    metropt3_feature_metadata,
)
from sos_platform.production_presets import default_production  # noqa: E402
from sos_platform.public_datasets import SOURCES, _sha256  # noqa: E402

SOURCE = SOURCES[METROPT3_SOURCE_ID]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True, help=SOURCE.url)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    digest = _sha256(args.source)
    if digest != SOURCE.sha256:
        raise SystemExit("MetroPT-3 원본 SHA-256이 카탈로그 판본과 다릅니다.")
    args.output.mkdir(parents=True, exist_ok=True)
    parts = {}
    with TemporaryDirectory() as directory, zipfile.ZipFile(args.source) as archive:
        path = Path(archive.extract(SOURCE.parts[0].member, directory))
        for part in SOURCE.parts:
            name = f"{SOURCE.id}-{part.id}.parquet"
            record = SOURCE.prepare(path, part.role, args.output / name)
            parts[part.id] = {"file": name, **record}
            print(f"{part.title}: {record['rows']:,}행 → {name}", flush=True)
    preset = default_production(SOURCE.topic)
    features = list(preset.features)
    manifest = {
        "source": {"id": SOURCE.id, "url": SOURCE.url, "sha256": digest,
                   "citations": list(SOURCE.citations), "terms": SOURCE.terms,
                   "terms_version": SOURCE.terms_version, "recipe_version": SOURCE.recipe_version},
        "topic": SOURCE.topic,
        "features": features,
        "feature_metadata": metropt3_feature_metadata(features),
        "train_end": METROPT3_TRAIN_END.isoformat(),
        "calibration_end": METROPT3_CALIBRATION_END.isoformat(),
        "parts": parts,
    }
    (args.output / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
    )


if __name__ == "__main__":
    main()
