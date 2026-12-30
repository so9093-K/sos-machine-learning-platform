"""제공처에서 내려받은 CLUE-LDS v1 zip의 계정별 일간 활동을 준비한다."""

import argparse
import sys
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from sos_platform.clue_lds import (  # noqa: E402
    DEFAULT_CALIBRATION_END, DEFAULT_END, DEFAULT_START, DEFAULT_TRAIN_END, prepare_archive,
)


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True, help="Zenodo CLUE-LDS v1 clue.zip")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--start", type=date.fromisoformat, default=DEFAULT_START)
    parser.add_argument("--train-end", type=date.fromisoformat, default=DEFAULT_TRAIN_END)
    parser.add_argument("--calibration-end", type=date.fromisoformat, default=DEFAULT_CALIBRATION_END)
    parser.add_argument("--end", type=date.fromisoformat, default=DEFAULT_END, help="관측 종료일(UTC, 제외)")
    args = parser.parse_args(argv)
    manifest = prepare_archive(
        args.source, args.output, start=args.start, train_end=args.train_end,
        calibration_end=args.calibration_end, end=args.end,
    )
    for part in manifest["parts"].values():
        print(f"{part['file']}: {part['rows']:,}개 활성 계정-일", flush=True)


if __name__ == "__main__":
    main()
