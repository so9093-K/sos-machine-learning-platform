"""분석 목적의 정본. 기본 생산 예시와 실제 모델 계약을 구분한다."""

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from .analysis_topics import topics
from .security import require

READ_JOB = Depends(require("job.read"))


class AnalysisTopicOut(BaseModel):
    id: str
    name: str
    learning_type: str
    task_type: str
    starter_features: list[str] = Field(description="기본 모델 생산 예시의 입력 Feature. 주제 소속 조건이 아니다")
    starter_output_type: str = Field(description="기본 모델 생산 예시의 출력 종류. 실제 판본의 출력은 모델 조회에서 확인")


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
        return topics()

    return router
