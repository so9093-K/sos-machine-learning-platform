"""분석 목적의 정본. 기본 생산 예시와 실제 모델 계약을 구분한다."""

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from .analysis_topics import topics
from .production_presets import default_production
from .security import require

READ_JOB = Depends(require("job.read"))


class AnalysisTopicOut(BaseModel):
    id: str
    name: str
    learning_type: str
    task_type: str
    starter_features: list[str] = Field(description="기본 모델 생산 입력 Feature. 예시가 없으면 빈 목록")
    starter_output_type: str | None = Field(description="기본 모델 생산 출력 종류. 예시가 없으면 null이며 실제 판본 출력과 독립적")


def topic_router() -> APIRouter:
    router = APIRouter()

    @router.get(
        "/api/topics",
        tags=["Analysis Topics"],
        summary="분석 주제 조회",
        description="제공하는 분석 주제의 분류와 기본 생산 예시를 반환합니다. 모델의 주제는 명시적 topic_id로 연결합니다.",
        response_model=list[AnalysisTopicOut],
    )
    def list_topics(actor=READ_JOB):
        items = []
        for item in topics():
            preset = default_production(item["id"])
            items.append({
                **item,
                "starter_features": list(preset.features) if preset is not None else [],
                "starter_output_type": preset.output_type if preset is not None else None,
            })
        return items

    return router
