"""CLUE-LDS v1 원본에서 활성 계정별 UTC 일간 활동 관측을 준비한다.

원본의 실제 로그만 집계하며 레이블을 추가하지 않는다. 사용자 ID와 날짜는
관측 맥락이고, Isolation Forest 입력은 이벤트 횟수 및 유형 수이다.
"""

import hashlib
import json
import zipfile
from collections import Counter, defaultdict
from collections.abc import Iterable
from datetime import UTC, date, datetime
from pathlib import Path, PurePosixPath
from tempfile import TemporaryDirectory
from typing import BinaryIO

import polars as pl

from .ml_observation_identity import OBSERVATION_ID_COLUMN
from .observation_preparation import materialize_observation_ids

SOURCE_ID = "clue-lds"
SOURCE_RECORD = "https://zenodo.org/records/7119953"
SOURCE_URL = "https://zenodo.org/record/7119953/files/clue.zip"
SOURCE_MEMBER = "clue.json"
# 제공자가 공개한 v1 파일 체크섬. 실제 사용 사본의 SHA-256은 준비 기록에 남긴다.
SOURCE_MD5 = "9e318370f96b68077667e9cdc05f26a5"
SOURCE_TERMS = "CC BY 4.0. 원출처·인용을 표시하고 가공 사실을 명시한다."
SOURCE_CITATION = (
    "Landauer, Skopik, Höld, Wurzenberger. A User and Entity Behavior Analytics Log Data Set "
    "for Anomaly Detection in Cloud Computing. IEEE Big Data 2022. "
    "https://doi.org/10.1109/BigData55660.2022.10020672"
)
RECIPE_VERSION = "1"
# 최초 모델 생산 제안 범위이며 데이터셋 전체 수집 기간이 아니다.
DEFAULT_START = date(2021, 1, 1)
DEFAULT_TRAIN_END = date(2022, 1, 1)
DEFAULT_CALIBRATION_END = date(2022, 4, 1)
DEFAULT_END = date(2022, 9, 29)
# 제공처에 명시된 109개 로그 유실 일자는 맥락으로 보존한다.
KNOWN_GAP_DAYS = {date(2021, 4, 22), date(2021, 8, 20), date(2021, 9, 5)}
ACCOUNT_COLUMN = "uid"
TIME_COLUMN = "ts"
ACTIVITY_DATE_COLUMN = "activity_date"
CONTEXT_COLUMNS = [ACCOUNT_COLUMN, ACTIVITY_DATE_COLUMN, TIME_COLUMN, "collection_gap"]
DATASET_FILE = "clue-lds-activity-days.parquet"
ANALYSIS_FILE = "clue-lds-analysis-days.parquet"
COUNT_PREFIX = "events__"
TIME_DESCRIPTION = "실제 기록 시각을 UTC로 변환한 활성 계정별 일간 집계의 시작 시각."

# 실제 CLUE-LDS 이벤트 코드의 표시 의미. 데이터 컬럼 및 모델 입력 키는 원본 코드를 유지한다.
# 미래에 새 코드가 나타나면 원본 명칭을 보존하고 임의 의미를 추정하지 않는다.
EVENT_PRESENTATION = {
    "login_attempt": ("로그인 시도", "인증 활동"),
    "login_failed": ("로그인 실패", "인증 활동"),
    "login_successful": ("로그인 성공", "인증 활동"),
    "logout_occured": ("로그아웃", "인증 활동"),
    "file_accessed": ("파일 접근", "파일 활동"),
    "file_created": ("파일 생성", "파일 활동"),
    "file_deleted": ("파일 삭제", "파일 활동"),
    "file_renamed": ("파일 이름 변경", "파일 활동"),
    "file_updated": ("파일 업데이트", "파일 활동"),
    "file_written": ("파일 쓰기", "파일 활동"),
    "comment_added": ("댓글 추가", "파일 활동"),
    "deleted_from_trashbin": ("휴지통에서 삭제", "파일 활동"),
    "restored_from_trashbin": ("휴지통에서 복원", "파일 활동"),
    "version_deleted": ("파일 버전 삭제", "파일 활동"),
    "public_share_accessed": ("공개 공유 접근", "공유 활동"),
    "public_share_expiration_date_changed": ("공개 공유 만료일 변경", "공유 활동"),
    "public_share_password_changed": ("공개 공유 암호 변경", "공유 활동"),
    "public_share_update_permission": ("공개 공유 권한 변경", "공유 활동"),
    "shared_email": ("이메일 공유", "공유 활동"),
    "shared_group": ("그룹 공유", "공유 활동"),
    "shared_link": ("링크 공유", "공유 활동"),
    "shared_user": ("사용자 공유", "공유 활동"),
    "unshared_email": ("이메일 공유 해제", "공유 활동"),
    "unshared_group": ("그룹 공유 해제", "공유 활동"),
    "unshared_link": ("링크 공유 해제", "공유 활동"),
    "unshared_user": ("사용자 공유 해제", "공유 활동"),
    "email_changed": ("이메일 변경", "계정·관리 활동"),
    "fullname_changed": ("이름 변경", "계정·관리 활동"),
    "password_changed": ("암호 변경", "계정·관리 활동"),
    "user_added_to_group": ("그룹 사용자 추가", "계정·관리 활동"),
    "user_removed_from_group": ("그룹 사용자 제거", "계정·관리 활동"),
    "user_assign": ("사용자 할당", "계정·관리 활동"),
    "user_created": ("사용자 생성", "계정·관리 활동"),
    "user_deleted": ("사용자 삭제", "계정·관리 활동"),
    "user_data_viewed": ("사용자 데이터 조회", "계정·관리 활동"),
    "admin_settings_changed": ("관리자 설정 변경", "계정·관리 활동"),
    "app_disabled": ("앱 비활성화", "계정·관리 활동"),
    "app_enabled": ("앱 활성화", "계정·관리 활동"),
    "command_executed": ("명령 실행", "계정·관리 활동"),
    "quota_changed": ("용량 할당량 변경", "계정·관리 활동"),
}


def _source_digest(stream: BinaryIO) -> dict:
    """공개 원본 체크섬을 확인하고 실제 입력 바이트의 SHA-256·크기를 계산한다."""
    md5 = hashlib.md5(usedforsecurity=False)
    sha256 = hashlib.sha256()
    size = 0
    for chunk in iter(lambda: stream.read(1_048_576), b""):
        md5.update(chunk)
        sha256.update(chunk)
        size += len(chunk)
    if md5.hexdigest() != SOURCE_MD5:
        raise ValueError("CLUE-LDS v1 원본 MD5가 제공처의 값과 다릅니다.")
    return {"md5": md5.hexdigest(), "sha256": sha256.hexdigest(), "size_bytes": size}


def aggregate_active_days(
    records: Iterable[bytes], *, start: date, train_end: date, calibration_end: date, end: date,
) -> tuple[pl.DataFrame, list[str], dict]:
    """JSONL을 순회하여 관측과 고정 학습 입력을 구성한다.

    Args:
        records: 원본 JSONL의 바이트 줄 Iterator.
        start: 포함 시작일(UTC).
        train_end: 학습 종료일 및 Calibration 시작일(UTC).
        calibration_end: Calibration 종료일 및 후속 분석 시작일(UTC).
        end: 관측의 제외 종료일(UTC).

    Returns:
        (관측 DataFrame, 학습 이벤트 유형 기반 입력 컬럼 목록, 원본 집계 기록).
        한 행은 실제 활동을 기록한 이름 기반 계정의 UTC 하루이다.
        향후 구간에서 최초로 나타나는 이벤트 유형의 횟수도 Dataset에 보존하되
        해당 유형 컬럼을 모델 입력에 추가하지 않는다.
    """
    if not start < train_end < calibration_end < end:
        raise ValueError("CLUE-LDS의 시간 분할은 시작일 < 학습 종료일 < 기준 설정 종료일 < 관측 종료일 순서여야 합니다.")
    by_account_day: dict[tuple[date, str], Counter[str]] = defaultdict(Counter)
    by_identity: Counter[str] = Counter()
    by_event: Counter[str] = Counter()
    train_types: set[str] = set()
    total = outside = included = 0
    for total, raw in enumerate(records, start=1):
        try:
            event = json.loads(raw)
            uid_type, uid, action = event["uidType"], event["uid"], event["type"]
            if not all(isinstance(value, str) and value for value in (uid_type, uid, action)):
                raise ValueError("빈 원본 이벤트 필드")
            instant = datetime.fromisoformat(event["time"])
            if instant.tzinfo is None:
                raise ValueError("시간대가 없는 기록 시각")
            day = instant.astimezone(UTC).date()
        except (ValueError, KeyError, TypeError) as exc:
            raise ValueError(f"CLUE-LDS 원본 이벤트 {total}행의 구조 또는 시각이 잘못되었습니다.") from exc
        by_identity[uid_type] += 1
        if uid_type != "name":
            # IP로 식별한 비로그인 활동은 개별 계정의 행동으로 간주하지 않는다.
            continue
        if not start <= day < end:
            outside += 1
            continue
        included += 1
        by_event[action] += 1
        by_account_day[(day, uid)][action] += 1
        if day < train_end:
            train_types.add(action)

    if not by_account_day:
        raise ValueError("지정한 기간의 이름 기반 계정 활동이 없습니다.")
    ordered_types = sorted(by_event)
    model_inputs = ["event_count", "event_type_count",
                    *[COUNT_PREFIX + action for action in sorted(train_types)]]
    columns: dict[str, list] = {
        ACCOUNT_COLUMN: [], TIME_COLUMN: [], ACTIVITY_DATE_COLUMN: [], "collection_gap": [],
        "event_count": [], "event_type_count": [],
        **{COUNT_PREFIX + action: [] for action in ordered_types},
    }
    rows = {"train": 0, "calibration": 0, "test": 0}
    for (day, uid), counts in sorted(by_account_day.items()):
        columns[ACCOUNT_COLUMN].append(uid)
        columns[TIME_COLUMN].append(datetime(day.year, day.month, day.day, tzinfo=UTC))
        columns[ACTIVITY_DATE_COLUMN].append(day)
        columns["collection_gap"].append(int(day in KNOWN_GAP_DAYS))
        columns["event_count"].append(sum(counts.values()))
        columns["event_type_count"].append(len(counts))
        for action in ordered_types:
            columns[COUNT_PREFIX + action].append(counts[action])
        partition = "train" if day < train_end else "calibration" if day < calibration_end else "test"
        rows[partition] += 1

    if not all(rows.values()):
        raise ValueError("이름 기반 활성 계정-일이 학습·기준 설정·후속 분석 구간마다 있어야 합니다.")
    frame = pl.DataFrame(columns, schema={
        ACCOUNT_COLUMN: pl.String, TIME_COLUMN: pl.Datetime(time_zone="UTC"), ACTIVITY_DATE_COLUMN: pl.Date, "collection_gap": pl.Int8,
        "event_count": pl.Int64, "event_type_count": pl.Int64,
        **{COUNT_PREFIX + action: pl.Int64 for action in ordered_types},
    })
    return frame, model_inputs, {
        "source_events": total,
        "identity_type_event_counts": dict(sorted(by_identity.items())),
        "named_events_outside_period": outside,
        "included_events": included,
        "event_type_counts": dict(sorted(by_event.items())),
        "event_types_absent_in_training": sorted(set(ordered_types) - train_types),
        "active_account_days": rows,
        "distinct_named_accounts": frame[ACCOUNT_COLUMN].n_unique(),
    }


def column_metadata(columns: list[str]) -> dict[str, dict[str, str]]:
    """원본의 이벤트 코드와 집계한 컬럼의 의미를 명시한다."""
    metadata = {
        ACCOUNT_COLUMN: {"label": "익명 계정", "description": "원본에서 일관되게 익명화한 로그인 계정 식별자"},
        TIME_COLUMN: {"label": "일간 활동 구간 시작", "description": TIME_DESCRIPTION, "temporal_semantics": "instant"},
        ACTIVITY_DATE_COLUMN: {"label": "활동일", "description": "UTC 기준 실제 계정 활동일"},
        "collection_gap": {
            "label": "수집 누락 기록", "display_group": "관측 정보", "value_kind": "binary",
            "description": "제공처가 일부 이벤트 유실을 명시한 UTC 일자 여부. 학습 특성에는 포함하지 않는다.",
        },
        "event_count": {"label": "전체 활동 횟수", "unit": "회", "display_group": "활동 규모",
                        "description": "해당 활성 계정-일에 기록된 실제 이벤트의 총 횟수"},
        "event_type_count": {"label": "활동 유형 수", "unit": "개", "display_group": "활동 규모",
                             "description": "해당 활성 계정-일에 기록된 서로 다른 이벤트 유형의 수"},
    }
    for column in columns:
        if column.startswith(COUNT_PREFIX):
            action = column.removeprefix(COUNT_PREFIX)
            label, group = EVENT_PRESENTATION.get(action, (action, "기타 활동"))
            metadata[column] = {
                "label": label,
                "unit": "회",
                "display_group": group,
                "description": f"CLUE-LDS 원본 이벤트 유형 {action}의 해당 계정-일 기록 횟수",
            }
    return {name: metadata[name] for name in columns if name in metadata}


def _part(file: Path) -> dict:
    with file.open("rb") as handle:
        digest = hashlib.file_digest(handle, "sha256").hexdigest()
    frame = pl.scan_parquet(file)
    stats = frame.select(
        pl.len().alias("rows"), pl.col(TIME_COLUMN).min().alias("start"), pl.col(TIME_COLUMN).max().alias("end"),
    ).collect(engine="streaming").row(0, named=True)
    return {
        "file": file.name, "sha256": digest, "rows": stats["rows"],
        "observed_start": stats["start"].isoformat(), "observed_end": stats["end"].isoformat(),
    }


def prepare_archive(
    source: Path, output: Path, *, start: date = DEFAULT_START, train_end: date = DEFAULT_TRAIN_END,
    calibration_end: date = DEFAULT_CALIBRATION_END, end: date = DEFAULT_END,
) -> dict:
    """로컬 원본 zip을 검증·스트리밍 집계하고 Dataset과 기존 Dagster 생산 설정을 작성한다.

    원본 파일은 압축 해제하지 않는다. 사용자에게 제공하는 Manifest에 실제 사용한
    원본 SHA-256, 각 준비 파일의 해시, 집계 단위 및 학습 입력 특성의 의미를 연결한다.
    """
    output.mkdir(parents=True, exist_ok=True)
    if any((output / name).exists() for name in (DATASET_FILE, ANALYSIS_FILE, "manifest.json", "dagster-run.json")):
        raise ValueError("기존 준비 파일을 덮어쓰지 않습니다. 새 출력 디렉터리를 지정하세요.")
    with source.open("rb") as raw:
        provenance = _source_digest(raw)
        raw.seek(0)
        with zipfile.ZipFile(raw) as archive:
            members = [
                entry.filename for entry in archive.infolist()
                if not entry.is_dir() and PurePosixPath(entry.filename).name == SOURCE_MEMBER
            ]
            if len(members) != 1:
                raise ValueError("CLUE-LDS 원본 clue.json을 고유하게 찾을 수 없습니다.")
            member = members[0]
            with archive.open(member) as records:
                frame, features, summary = aggregate_active_days(
                    records, start=start, train_end=train_end, calibration_end=calibration_end, end=end,
                )
    metadata = column_metadata(frame.columns)
    train_iso = datetime(train_end.year, train_end.month, train_end.day, tzinfo=UTC).isoformat()
    calibration_iso = datetime(
        calibration_end.year, calibration_end.month, calibration_end.day, tzinfo=UTC,
    ).isoformat()
    production = {
        "topic": "activity_anomaly",
        "data_path": f"/data/inputs/{DATASET_FILE}",
        "features": features,
        "feature_metadata": {feature: metadata[feature] for feature in features},
        "train_end": train_iso,
        "calibration_end": calibration_iso,
        "registered_model": "clue-lds-activity-if",
        "registry_key": "clue-lds-account-day",
        "connect_to_sos": True,
    }
    with TemporaryDirectory(dir=output) as temporary:
        stage = Path(temporary)
        identity = materialize_observation_ids(frame.lazy(), stage / DATASET_FILE, column=OBSERVATION_ID_COLUMN)
        # 동일한 관측치의 ID와 입력값을 그대로 이어서 후속 분석에서 사용한다.
        pl.scan_parquet(stage / DATASET_FILE).filter(
            pl.col(TIME_COLUMN) >= datetime.fromisoformat(calibration_iso)
        ).sink_parquet(stage / ANALYSIS_FILE)
        parts = {key: _part(stage / name) for key, name in
                 (("observations", DATASET_FILE), ("analysis", ANALYSIS_FILE))}
        manifest = {
            "source": {
                "id": SOURCE_ID, "version": "v1", "record": SOURCE_RECORD, "url": SOURCE_URL,
                "member": member, "terms": SOURCE_TERMS, "citation": SOURCE_CITATION, **provenance,
            },
            "recipe_version": RECIPE_VERSION,
            "observation": {
                "unit": "active_named_account_utc_day", "description": TIME_DESCRIPTION,
                "start": start.isoformat(), "end_exclusive": end.isoformat(),
                "identity_column": OBSERVATION_ID_COLUMN, "group_column": ACCOUNT_COLUMN, "time_column": ACTIVITY_DATE_COLUMN,
                "context_columns": CONTEXT_COLUMNS, "label_column": None,
                "known_gap_dates": sorted(day.isoformat() for day in KNOWN_GAP_DAYS),
            },
            "column_metadata": metadata,
            "summary": summary, "parts": parts,
            "observation_identity": identity["observation_identity"],
            "production_example": production,
            "scoring_example": {
                "data_file": ANALYSIS_FILE,
                "observation_id_column": OBSERVATION_ID_COLUMN,
                "observation_time_column": ACTIVITY_DATE_COLUMN,
                "observation_group_column": ACCOUNT_COLUMN,
                "label_column": None,
            },
            "model_scope": "전체 활성 계정-일의 학습 활동 분포에 대한 이상 점수. 개별 계정의 위험 또는 사고 판정이 아니다.",
        }
        (stage / "dagster-run.json").write_text(json.dumps(
            {"ops": {"train_and_evaluate": {"config": production}}}, ensure_ascii=False, indent=2,
        ), encoding="utf-8")
        (stage / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
        for name in (DATASET_FILE, ANALYSIS_FILE, "dagster-run.json", "manifest.json"):
            (stage / name).replace(output / name)
    return manifest
