"""생산자가 명시한 입력 특성의 의미와 원본 단위. Topic이나 컬럼 이름으로 추정하지 않는다."""

import json
from typing import TYPE_CHECKING, Annotated, Literal

if TYPE_CHECKING:
    from .schemas import Transform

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
    display_group: Label | None = None
    value_kind: Literal["binary"] | None = None
    temporal_semantics: Literal["source_clock", "instant"] | None = None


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


def dataset_column_metadata(dataset: dict) -> dict[str, dict]:
    """Dataset 판본에 저장된 명시적 컬럼 의미. 원본 이름·주제·Job으로 추정하지 않는다."""
    recorded = dataset.get("column_metadata")
    if isinstance(recorded, str):
        recorded = json.loads(recorded)
    if recorded is None:
        return {}
    return feature_metadata(recorded, list(recorded))


def dataset_feature_metadata(dataset: dict, features: list[str]) -> dict[str, dict]:
    """선택한 모델 입력의 기록된 의미만 반환한다."""
    return {name: item for name, item in dataset_column_metadata(dataset).items() if name in features}


def transformed_column_metadata(dataset: dict, spec: "Transform") -> dict[str, dict]:
    """변환의 실제 컬럼 이름·의미 변화에 따라 다음 Dataset의 표현을 만든다."""
    metadata = dataset_column_metadata(dataset)
    for step in spec.steps:
        if step.op == "select":
            metadata = {name: item for name, item in metadata.items() if name in step.columns}
        elif step.op == "rename" and step.column in metadata:
            metadata[step.alias] = metadata.pop(step.column)
        elif step.op in ("lag", "rolling_mean"):
            # 파생 컬럼의 단위는 같지만 원본 특성의 이름·설명과는 다르다.
            unit = metadata.get(step.column, {}).get("unit")
            if unit:
                metadata[step.alias or f"{step.column}_{step.op}"] = {"unit": unit}
        elif step.op == "cast" and step.dtype not in ("Int64", "Float64", "String"):
            metadata.pop(step.column, None)
    return metadata
