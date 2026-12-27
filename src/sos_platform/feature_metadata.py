"""생산자가 명시한 입력 특성의 의미와 원본 단위. Topic이나 컬럼 이름으로 추정하지 않는다."""

from typing import Annotated

from pydantic import BaseModel, ConfigDict, StringConstraints, TypeAdapter

Label = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]
Unit = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=32)]
Description = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=400)]


class FeatureMetadata(BaseModel):
    """입력 특성의 의미. 자료형·순서·값은 모델 입력 서명이 소유한다."""

    model_config = ConfigDict(extra="forbid")
    label: Label | None = None
    unit: Unit | None = None
    description: Description | None = None


FeatureMetadataMap = dict[str, FeatureMetadata]
_metadata_adapter = TypeAdapter(FeatureMetadataMap)


def feature_metadata(value: object, features: list[str]) -> dict[str, dict]:
    """현재 모델 입력에 해당하는 명시된 의미만 보존한다. 단위 미기록은 허용한다."""
    if value is None:
        return {}
    parsed = _metadata_adapter.validate_python(value)
    if set(parsed) - set(features):
        raise ValueError("입력 정의에 모델 특성 이외의 이름이 있습니다.")
    result = {}
    for name, item in parsed.items():
        record = item.model_dump(exclude_none=True)
        if record:
            result[name] = record
    return result


def merge_feature_metadata(recorded: object, requested: object, features: list[str]) -> dict[str, dict]:
    """생산 또는 고정 데이터 소스가 명시한 의미를 다른 값으로 덮어쓰지 않는다."""
    result = feature_metadata(recorded, features)
    for name, item in feature_metadata(requested, features).items():
        previous = result.get(name, {})
        if any(key in previous and previous[key] != value for key, value in item.items()):
            raise ValueError("기록된 입력 특성 의미와 요청한 정의가 다릅니다.")
        result[name] = {**previous, **item}
    return result


def dataset_feature_metadata(store, dataset: dict, features: list[str]) -> dict[str, dict]:
    """직접 준비한 고정 원본의 의미만 사용한다. 변환 결과나 파일 이름에서 추정하지 않는다."""
    if not dataset.get("source_job_id"):
        return {}
    from .cic_ids2017 import CIC_RECIPE_VERSION, CIC_SOURCE_ID, cic_feature_metadata

    origin = store.get_job(dataset["source_job_id"])
    result = (origin or {}).get("result") or {}
    source = result.get("public_source") or {}
    if ((origin or {}).get("kind") == "public_import"
            and (origin or {}).get("status") == "Succeeded"
            and result.get("dataset_id") == dataset["id"]
            and source.get("id") == CIC_SOURCE_ID
            and source.get("recipe_version") == CIC_RECIPE_VERSION):
        return cic_feature_metadata(features)
    return {}
