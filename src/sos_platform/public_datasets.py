"""검증한 공개 데이터 원본을 가져와 원본별 준비 규칙으로 일반 Dataset을 만든다.

임의 URL은 받지 않는다. 카탈로그에 올린 원본만 고정 URL·SHA-256·이용 조건 판본으로 가져오며, 가져오기는
사용자가 이용 조건을 확인하고 명시적으로 요청한 Job이다. 결과는 출처를 Job에 남긴 일반 Dataset이고 예제
경로가 아니다. 받은 원본은 Worker 캐시에 해시 이름으로 두어, 같은 원본의 다른 부분을 가져올 때 다시
받지 않는다. 캐시는 다시 받을 수 있는 사본이며 정본은 원본 위치와 고정 해시다.
"""

import hashlib
import os
import urllib.error
import urllib.request
import zipfile
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field, replace
from pathlib import Path
from tempfile import NamedTemporaryFile, TemporaryDirectory

from .cic_host_minutes import (
    CIC_ATTACKS,
    HOST_MINUTE_FEATURES,
    HOST_MINUTE_RECIPE_VERSION,
    HOST_MINUTE_SOURCE_ID,
    prepare_host_minutes,
)
from .cic_ids2017 import CIC_FLOW_FEATURES, CIC_RECIPE_VERSION, CIC_SOURCE_ID, prepare_cic_part
from .errors import PlatformError
from .metropt3 import (
    METROPT3_AIR_LEAKS,
    METROPT3_CALIBRATION_END,
    METROPT3_RECIPE_VERSION,
    METROPT3_SOURCE_ID,
    METROPT3_TRAIN_END,
    prepare_metropt3_part,
)

_CHUNK = 1_048_576


@dataclass(frozen=True)
class PublicPart:
    """원본 파일 하나 이상에서 만드는 Dataset 하나. role은 활용 목적이며 레이블의 존재를 단정하지 않는다."""

    id: str
    title: str
    description: str
    members: tuple[str, ...]
    role: str


@dataclass(frozen=True)
class PublicEvent:
    """제공처가 원본과 함께 기록한 사건의 시간 구간. 관측별 정답 레이블로 쓰지 않는다.

    시각은 원본 관측의 시간 축을 따른다. features는 사건 전후의 변화가 드러나는 원본 컬럼이며,
    group은 사건이 일어난 관측 그룹(호스트 등)의 값이다.
    """

    title: str
    description: str
    start: str
    end: str
    features: tuple[str, ...] = ()
    group: str | None = None


@dataclass(frozen=True)
class SourceProductionExample:
    """원본의 선택적 생산 예시. Topic의 실제 모델 입력 계약에는 영향을 주지 않는다.

    features를 생략하면 주제의 기본 생산 입력을 쓴다. options는 생산 Pipeline 설정에 그대로 더하는 학습 조건이다.
    """

    part_id: str
    train_end: str | None = None
    calibration_end: str | None = None
    features: tuple[str, ...] | None = None
    options: dict[str, int | bool] = field(default_factory=dict)


@dataclass(frozen=True)
class PublicSource:
    id: str
    title: str
    summary: str
    topic: str
    url: str
    sha256: str
    size_bytes: int
    terms: str
    # 이용 조건·준비 방법이 바뀌면 판본을 올린다. 가져오기 요청은 확인한 판본을 명시해야 한다.
    terms_version: str
    recipe_version: str
    citations: tuple[str, ...]
    parts: tuple[PublicPart, ...]
    prepare: Callable[[Sequence[Path], str, Path], dict]
    production_example: SourceProductionExample | None = None
    events: tuple[PublicEvent, ...] = ()

    def part(self, part_id: str) -> PublicPart | None:
        return next((item for item in self.parts if item.id == part_id), None)

    def provenance(self) -> dict:
        """Worker와 외부 데이터 준비 CLI가 동일한 원본 출처를 기록한다."""
        return {
            "id": self.id, "title": self.title, "topic": self.topic,
            "url": self.url, "sha256": self.sha256, "terms": self.terms,
            "terms_version": self.terms_version, "recipe_version": self.recipe_version,
            "citations": list(self.citations),
        }


def _single_file(prepare: Callable[[Path, str, Path], dict]) -> Callable[[Sequence[Path], str, Path], dict]:
    """원본 파일 하나를 읽는 준비 함수를 여러 파일을 받는 카탈로그 계약에 맞춘다."""

    def run(sources: Sequence[Path], role: str, output: Path) -> dict:
        source, = sources
        return prepare(source, role, output)

    return run


_CIC = PublicSource(
    id=CIC_SOURCE_ID,
    title="CIC-IDS2017 정정판 (CNS2022)",
    summary="연구용 망에서 5일간 수집한 네트워크 흐름. 월요일은 정상 트래픽만, 화~금은 요일별 공격이 섞여 있다. "
            "원본 CICFlowMeter 추출·레이블 오류를 바로잡은 판본이다.",
    topic="network_flow_anomaly",
    url="https://intrusion-detection.distrinet-research.be/CNS2022/Datasets/CICIDS2017_improved.zip",
    sha256="97fdb91d339e2d8cf5627f981b831e5e7e400b981c58181c451a38fd03c48883",
    size_bytes=343_549_013,
    terms="연구 목적으로 공개되며 사용 시 아래 논문 인용을 요구한다. 재배포 조건은 명시되지 않았으므로 SOS는 "
          "원본을 포함하지 않고 원본 위치에서 받는다. 업무·상업 목적 사용은 원본 제공처의 조건을 따로 확인한다.",
    terms_version="2026-11-20",
    recipe_version=CIC_RECIPE_VERSION,
    prepare=_single_file(prepare_cic_part),
    production_example=SourceProductionExample("train-monday", features=CIC_FLOW_FEATURES),
    citations=(
        "Sharafaldin, Habibi Lashkari, Ghorbani. Toward Generating a New Intrusion Detection Dataset and "
        "Intrusion Traffic Characterization. ICISSP 2018.",
        "Engelen, Rimmer, Joosen. Troubleshooting an Intrusion Detection Dataset: the CICIDS2017 Case Study. "
        "IEEE SPW (WTMC) 2021.",
        "Liu, Engelen, Lynar, Essam, Joosen. Error Prevalence in NIDS datasets: A Case Study on CIC-IDS-2017 "
        "and CSE-CIC-IDS-2018. IEEE CNS 2022.",
    ),
    parts=(
        PublicPart("train-monday", "월요일 · 정상 트래픽", "학습·정상 기준. 공격 없음.", ("monday.csv",), "train"),
        PublicPart("evaluation-tuesday", "화요일 · 무차별 대입", "FTP·SSH 무차별 대입 공격 포함.",
                   ("tuesday.csv",), "evaluation"),
        PublicPart("evaluation-wednesday", "수요일 · 서비스 거부(DoS)", "DoS Hulk·GoldenEye·Slowloris 등. "
                   "공격이 흐름의 약 35%로 많다.", ("wednesday.csv",), "evaluation"),
        PublicPart("evaluation-thursday", "목요일 · 웹 공격·침투", "웹 공격·침투·포트 스캔 포함.",
                   ("thursday.csv",), "evaluation"),
        PublicPart("evaluation-friday", "금요일 · 봇넷·포트 스캔·DDoS", "봇넷·포트 스캔·DDoS 포함.",
                   ("friday.csv",), "evaluation"),
    ),
)

_HOST_MINUTES = replace(
    _CIC,
    id=HOST_MINUTE_SOURCE_ID,
    title="CIC-IDS2017 정정판 · 호스트별 1분",
    summary="연구용 내부망의 기기 14대가 1분마다 주고받은 연결의 수·상대·포트·데이터 크기. 월요일은 정상 "
            "트래픽만, 화~금은 제공처가 실행한 공격이 섞여 있다. CNS2022 정정판의 네트워크 흐름을 집계한다.",
    recipe_version=HOST_MINUTE_RECIPE_VERSION,
    prepare=prepare_host_minutes,
    production_example=SourceProductionExample(
        "train-monday", features=HOST_MINUTE_FEATURES,
        options={"n_estimators": 500, "max_samples": 2048, "log_scale": True},
    ),
    parts=(
        PublicPart("train-monday", "월요일 · 정상 트래픽", "학습·정상 기준. 공격 없음.", ("monday.csv",), "train"),
        PublicPart("evaluation-week", "화~금요일 · 공격 포함",
                   "무차별 대입·서비스 거부·웹 공격·침투·봇넷·스캔·DDoS가 실행된 나흘.",
                   ("tuesday.csv", "wednesday.csv", "thursday.csv", "friday.csv"), "evaluation"),
    ),
    events=tuple(PublicEvent(title, description, start.isoformat(), end.isoformat(), group=host)
                 for title, description, host, start, end in CIC_ATTACKS),
)

_METROPT3 = PublicSource(
    id=METROPT3_SOURCE_ID,
    title="MetroPT-3 · 공기압축기",
    summary="실제 열차의 공기압축기 센서 관측 151만여 건. 압력·온도·전류·운전 상태를 탐색한다. "
            "원본은 대체로 10초 간격으로 기록되며 행 단위 정답 레이블은 없다. 원본 기록 시각의 시간대는 미기록.",
    topic="equipment_anomaly",
    url="https://archive.ics.uci.edu/static/public/791/metropt+3+dataset.zip",
    sha256="aab991a970e58210de853bb8078ce0e63abb4d9412fdc5c79792dae3d8e1721a",
    size_bytes=218_381_995,
    terms="CC BY 4.0. 원출처와 인용을 표시하고 변경한 경우 변경 내용을 명시한다.",
    terms_version="2026-12-28",
    recipe_version=METROPT3_RECIPE_VERSION,
    citations=("Davari, N., Veloso, B., Ribeiro, R., & Gama, J. (2021). MetroPT-3 Dataset. "
               "UCI Machine Learning Repository. https://doi.org/10.24432/C5VW3R.",),
    parts=(
        PublicPart("observations", "전체 센서 관측", "2020년 2월~9월 1일 원본 기록. 시각·센서·상태 신호.",
                   ("MetroPT3(AirCompressor).csv",), "observations"),
        PublicPart("later-observations", "후속 센서 관측", "2020년 4월 이후 관측. 첫 두 달 이후 모델 적용.",
                   ("MetroPT3(AirCompressor).csv",), "analysis"),
    ),
    prepare=_single_file(prepare_metropt3_part),
    production_example=SourceProductionExample(
        "observations", METROPT3_TRAIN_END.isoformat(), METROPT3_CALIBRATION_END.isoformat(),
    ),
    events=tuple(PublicEvent(
        "공기 누출", "평소 2분 안팎이면 끝나던 압축기 가동이 멈추지 않고, 공기를 계속 넣어도 압력이 차오르지 않음",
        start.isoformat(), end.isoformat(), ("Motor_current", "TP3"),
    ) for start, end in METROPT3_AIR_LEAKS),
)

SOURCES: dict[str, PublicSource] = {item.id: item for item in (_CIC, _HOST_MINUTES, _METROPT3)}


def catalog() -> list[dict]:
    """가져올 수 있는 원본과 부분. 화면·API가 이용 조건과 인용을 가져오기 전에 보인다."""
    return [{
        "id": item.id, "title": item.title, "summary": item.summary, "topic": item.topic,
        "url": item.url, "sha256": item.sha256, "size_bytes": item.size_bytes,
        "terms": item.terms, "terms_version": item.terms_version, "citations": list(item.citations),
        "parts": [{"id": part.id, "title": part.title, "description": part.description, "role": part.role}
                  for part in item.parts],
        "events": [{"title": event.title, "description": event.description, "start": event.start,
                    "end": event.end, "features": list(event.features), "group": event.group} for event in item.events],
    } for item in SOURCES.values()]


def archive_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(_CHUNK), b""):
            digest.update(chunk)
    return digest.hexdigest()


def fetch_archive(source: PublicSource, cache_dir: Path, *, timeout: float = 60) -> Path:
    """원본을 받아 고정 해시를 확인한다. 해시가 맞는 캐시가 있으면 다시 받지 않는다.

    Raises:
        PlatformError: 원본에 연결할 수 없거나(SOS-PUBLIC-DATA-UNAVAILABLE) 받은 원본의 크기·해시가
            검증한 판본과 다를 때(SOS-PUBLIC-DATA-MISMATCH). 다른 원본을 조용히 쓰지 않는다.
    """
    cache_dir.mkdir(parents=True, exist_ok=True)
    target = cache_dir / f"{source.sha256}.zip"
    if target.is_file() and archive_sha256(target) == source.sha256:
        return target
    # 원본 크기보다 크게 받는 응답은 다른 파일이다. 디스크를 채우기 전에 멈춘다.
    limit = source.size_bytes
    with NamedTemporaryFile(dir=cache_dir, suffix=".partial", delete=False) as handle:
        partial = Path(handle.name)
        try:
            digest, size = hashlib.sha256(), 0
            with urllib.request.urlopen(source.url, timeout=timeout) as response:
                for chunk in iter(lambda: response.read(_CHUNK), b""):
                    size += len(chunk)
                    if size > limit:
                        raise PlatformError("SOS-PUBLIC-DATA-MISMATCH")
                    digest.update(chunk)
                    handle.write(chunk)
        except (urllib.error.URLError, TimeoutError, ConnectionError) as exc:
            partial.unlink(missing_ok=True)
            raise PlatformError("SOS-PUBLIC-DATA-UNAVAILABLE") from exc
        except BaseException:
            partial.unlink(missing_ok=True)
            raise
    if size != source.size_bytes or digest.hexdigest() != source.sha256:
        partial.unlink(missing_ok=True)
        raise PlatformError("SOS-PUBLIC-DATA-MISMATCH")
    os.replace(partial, target)
    return target


def prepared_dataset_name(source: PublicSource, part: PublicPart) -> str:
    return f"{source.id}-{part.id}.parquet"


def prepare_archive_part(source: PublicSource, part: PublicPart, bundle: zipfile.ZipFile,
                         directory: Path, output: Path) -> dict:
    """이미 판본이 확인된 zip에서 해당 부분을 준비한다.

    directory는 같은 zip을 위한 호출자의 임시 디렉터리다. 같은 원본 파일을 쓰는
    부분은 압축을 다시 풀지 않으며, 한 원본의 첫 번째 파일로 다른 부분을 추정하지 않는다.
    """
    if not set(part.members) <= set(bundle.namelist()):
        raise PlatformError("SOS-PUBLIC-DATA-MISMATCH")
    extracted = [directory / member for member in part.members]
    for path, member in zip(extracted, part.members, strict=True):
        if not path.is_file():
            bundle.extract(member, directory)
    return {
        "dataset_name": prepared_dataset_name(source, part),
        "public_source": {**source.provenance(), "part": part.id, "part_title": part.title, "role": part.role},
        **source.prepare(extracted, part.role, output),
    }


def import_part(cache_dir: Path, spec: dict, output: Path) -> dict:
    """가져오기 Job 하나: 원본 확인 → 부분 추출 → 준비. 접수 후 카탈로그가 바뀌었으면 실행하지 않는다."""
    source = SOURCES.get(spec.get("source_id", ""))
    part = source.part(spec.get("part", "")) if source else None
    if (source is None or part is None or spec.get("sha256") != source.sha256
            or spec.get("terms_version") != source.terms_version
            or spec.get("recipe_version") != source.recipe_version):
        raise PlatformError("SOS-PUBLIC-DATA-MISMATCH")
    archive = fetch_archive(source, cache_dir)
    with TemporaryDirectory(dir=cache_dir) as directory, zipfile.ZipFile(archive) as bundle:
        return prepare_archive_part(source, part, bundle, Path(directory), output)
