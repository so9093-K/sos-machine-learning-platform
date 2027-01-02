"""SOS 판본의 MLflow 등록 기록(ADR 0025).

SOS 학습 판본과 MLflow에서 연결한 판본은 소유자의 SOS 모델 그룹 이름으로 MLflow에 버전을 남긴다.
연결한 판본은 원본 모델 버전·Run을 출처 태그로 남긴다. 이 등록은 외부 기록이며 SOS의 사용 판정
(수명주기·보관·제공)에 쓰지 않는다. 그룹 이름·설명·보관도 SOS가 관리하므로 MLflow에 반영하지 않는다.
"""

import hashlib
import re

from .ml_outputs import PCA_ALGORITHM, REGRESSION_ALGORITHM
from .mlflow_errors import MLflowDeliveryError

REGISTRY_PREFIXES = {
    "isolation_forest": "sos-if-",
    PCA_ALGORITHM: "sos-pca-",
    "logistic_regression": "sos-clf-",
    "hist_gradient_boosting": "sos-clf-",
    REGRESSION_ALGORITHM: "sos-reg-",
}


def registered_model_name(model: dict) -> str:
    """Actor 원문을 Registry 이름에 노출하지 않는 안정적인 이름."""
    owner = model.get("owner_actor")
    algorithm = model.get("algorithm")
    if not isinstance(owner, str) or not owner:
        raise MLflowDeliveryError("SOS-MLFLOW-MODEL-INVALID")
    if algorithm not in REGISTRY_PREFIXES:
        raise MLflowDeliveryError("SOS-MLFLOW-MODEL-INVALID")
    registry_key = model.get("registry_key") or "default"
    if not isinstance(registry_key, str) or not re.fullmatch(r"[a-z][a-z0-9-]{0,39}", registry_key):
        raise MLflowDeliveryError("SOS-MLFLOW-MODEL-INVALID")
    base = REGISTRY_PREFIXES[algorithm] + hashlib.sha256(owner.encode("utf-8")).hexdigest()[:24]
    return base if registry_key == "default" else base + "-" + registry_key


def _tags(version: dict) -> dict[str, str]:
    values = version.get("tags") or []
    if not isinstance(values, list):
        raise MLflowDeliveryError("SOS-MLFLOW-RESPONSE-INVALID")
    return {
        item["key"]: item["value"]
        for item in values
        if isinstance(item, dict) and isinstance(item.get("key"), str)
        and isinstance(item.get("value"), str)
    }


def _versions(client, name: str):
    """페이지를 끝까지 읽어 재시도 후 중복 등록을 피한다."""
    token = None
    seen = set()
    while True:
        params = {"filter": f"name = '{name}'", "max_results": 1000}
        if token:
            params["page_token"] = token
        result = client.get("model-versions/search", params)
        # MLflow는 빈 반복 필드를 생략할 수 있지만 명시적 null은 잘못된 응답이다.
        versions = result.get("model_versions", [])
        if not isinstance(versions, list):
            raise MLflowDeliveryError("SOS-MLFLOW-RESPONSE-INVALID")
        for version in versions:
            if not isinstance(version, dict) or version.get("name") != name:
                # 정확한 이름 검색 결과가 불완전하면 새 판본을 생성하지 않는다.
                raise MLflowDeliveryError("SOS-MLFLOW-RESPONSE-INVALID")
            yield version
        token = result.get("next_page_token")
        if not token:
            return
        if not isinstance(token, str) or token in seen:
            raise MLflowDeliveryError("SOS-MLFLOW-RESPONSE-INVALID")
        seen.add(token)


def _records_model(entry: object, model: dict, name: str) -> bool:
    """MLflow 버전이 이 SOS 판본의 등록 기록인지: 그룹 이름·아티팩트 URI·게시 Job·SHA가 모두 같다."""
    return isinstance(entry, dict) and (
        entry.get("name") == name
        and entry.get("source") == model.get("location")
        and _tags(entry).get("sos.job_id") == model.get("job_id")
        and _tags(entry).get("sos.sha256") == model.get("sha256")
    )


def confirm_registered_version(client, model: dict, name: str, version: str) -> None:
    """방금 등록한 버전이 READY이고 SOS 판본의 위치·SHA·게시 Job과 일치하는지 확인한다.

    아직 PENDING이면 전송을 재시도로 남긴다. 확인한 결과는 판본에 등록 기록으로만 저장한다.
    """
    entry = client.get("model-versions/get", {"name": name, "version": version}).get(
        "model_version"
    )
    if (
        not _records_model(entry, model, name)
        or entry.get("version") != version or entry.get("status") != "READY"
    ):
        raise MLflowDeliveryError("SOS-MLFLOW-MODEL-MISMATCH")


def delete_registered_versions(client, model: dict) -> None:
    """판본의 MLflow 등록 버전을 지운다. 등록 결과를 기록하지 못했으면 게시 Job 태그로 찾아 지운다.

    등록 전송이 시도된 판본만 호출한다. 지우기 전에 각 버전이 여전히 이 판본의 기록인지(아티팩트
    URI·게시 Job·SHA) 확인한다. 그룹이 다시 만들어져 버전 번호가 재사용됐다면 다른 모델일 수 있으므로,
    하나라도 일치하지 않으면 아무것도 지우지 않는다. 등록 상태(READY)는 요구하지 않으며, 이미 없는 버전은
    삭제된 것으로 본다.

    Raises:
        MLflowDeliveryError: `SOS-MLFLOW-MODEL-MISMATCH` — 버전이 이 판본의 기록이 아니다.
    """
    name = registered_model_name(model)
    if model.get("registry_version"):
        try:
            entry = client.get("model-versions/get", {
                "name": name, "version": model["registry_version"],
            }).get("model_version")
        except MLflowDeliveryError as exc:
            if str(exc).startswith("SOS-MLFLOW-HTTP-404"):
                return
            raise
        entries = [entry]
    else:
        entries = [
            version for version in _versions(client, name)
            if _tags(version).get("sos.job_id") == model.get("job_id")
        ]
    if not all(_records_model(entry, model, name) for entry in entries):
        raise MLflowDeliveryError("SOS-MLFLOW-MODEL-MISMATCH")
    for entry in entries:
        try:
            client.delete("model-versions/delete", {"name": name, "version": entry["version"]})
        except MLflowDeliveryError as exc:
            if not str(exc).startswith("SOS-MLFLOW-HTTP-404"):
                raise


def _source(model: dict) -> dict | None:
    source = model.get("source")
    return source if model.get("source_kind") == "mlflow_registry" and isinstance(source, dict) else None


def _version_description(model: dict) -> str:
    """MLflow 운영자에게 입력 계약과 SOS 무결성 태그의 의미를 알린다. SOS는 이 설명을 읽지 않는다."""
    features = model.get("features")
    count = f" · 입력 Feature {len(features)}개" if isinstance(features, list) else ""
    source = _source(model)
    if source is not None:
        origin = (f"MLflow {source.get('mlflow_model')} v{source.get('mlflow_version')}에서 "
                  f"SOS 연결 Job {model.get('job_id')}로 연결한 Isolation Forest 모델{count}")
    else:
        version = model.get("dataset_version")
        dataset = f" · Dataset 판본 {version[:12]}" if isinstance(version, str) and version else ""
        origin = f"SOS 학습 Job {model.get('job_id')}의 Isolation Forest 모델{count}{dataset}"
    return (
        f"{origin}.\n\n"
        "sos.job_id·sos.sha256 태그는 SOS가 모델 파일 무결성을 대조하는 값입니다. "
        "수정하거나 삭제하면 SOS에서 이 버전을 사용할 수 없습니다."
    )


def register_model_version(client, model: dict, run_id: str) -> tuple[str, str]:
    """판본을 게시한 한 Job(학습 또는 연결)의 단일 Registry 판본을 검색 후 생성한다.

    MLflow의 search/create는 원자적이지 않지만 SOS의 단일 Worker 소유권과
    재시도 시 전체 검색을 조합한다. 중복이 발견되면 임의 판본을 선택하지 않는다.
    """
    name = registered_model_name(model)
    digest = model.get("sha256")
    source = model.get("location")
    job_id = model.get("job_id")
    if (
        not isinstance(digest, str) or not re.fullmatch("[0-9a-f]{64}", digest)
        or not isinstance(source, str) or not source.startswith("s3://")
        or not isinstance(job_id, str) or not job_id
    ):
        raise MLflowDeliveryError("SOS-MLFLOW-MODEL-INVALID")
    existing = []
    for version in _versions(client, name):
        tags = _tags(version)
        if tags.get("sos.job_id") == job_id:
            existing.append(version)
    if len(existing) > 1:
        raise MLflowDeliveryError("SOS-MLFLOW-DUPLICATE-MODELS")
    # MLflow의 registered-models/get은 미등록 이름에 404를 반환하므로 정확한 이름으로 검색한다.
    # 첫 등록에서는 GET 404를 기다리지 않고 그룹부터 생성한다.
    listing = client.get("registered-models/search", {
        "filter": f"name = '{name}'", "max_results": 100,
    })
    models = listing.get("registered_models", [])
    if not isinstance(models, list) or listing.get("next_page_token"):
        raise MLflowDeliveryError("SOS-MLFLOW-RESPONSE-INVALID")
    # 정확한 이름으로 검색했는데 다른 자산 또는 잘못된 행이 나오면
    # 부재로 간주해 새 Model 그룹을 생성하지 않는다.
    if any(not isinstance(entry, dict) or entry.get("name") != name for entry in models):
        raise MLflowDeliveryError("SOS-MLFLOW-RESPONSE-INVALID")
    if len(models) > 1:
        raise MLflowDeliveryError("SOS-MLFLOW-RESPONSE-INVALID")
    if not models and existing:
        # 이미 버전이 있는데 Registry 그룹은 없다는 불일치 상태에서는 재생성 금지.
        raise MLflowDeliveryError("SOS-MLFLOW-MODEL-MISMATCH")
    if not models:
        client.post("registered-models/create", {
            "name": name,
            "description": "SOS 모델 그룹의 등록 기록입니다. 그룹 이름·설명·보관과 모델 사용 여부는 "
                           "SOS가 관리합니다.",
            "tags": [{"key": "sos.source", "value": "sos-platform"}],
        })
    if existing:
        item = existing[0]
        if (
            item.get("source") != source or _tags(item).get("sos.sha256") != digest
            or item.get("run_id") != run_id
        ):
            raise MLflowDeliveryError("SOS-MLFLOW-MODEL-MISMATCH")
    else:
        tags = [
            {"key": "sos.job_id", "value": job_id},
            {"key": "sos.sha256", "value": digest},
        ]
        origin = _source(model)
        if origin is not None:
            tags += [
                {"key": f"sos.source_{key}", "value": str(origin[field])}
                for key, field in (("model", "mlflow_model"), ("version", "mlflow_version"),
                                   ("run_id", "run_id"))
                if origin.get(field)
            ]
        result = client.post("model-versions/create", {
            "name": name, "source": source, "run_id": run_id,
            "description": _version_description(model),
            "tags": tags,
        })
        item = result.get("model_version")
    if not isinstance(item, dict):
        raise MLflowDeliveryError("SOS-MLFLOW-RESPONSE-INVALID")
    version = item.get("version")
    if not isinstance(version, str) or not re.fullmatch("[1-9][0-9]*", version):
        raise MLflowDeliveryError("SOS-MLFLOW-RESPONSE-INVALID")
    return name, version
