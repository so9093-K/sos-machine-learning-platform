"""사용자가 이해하고 활용하는 분석 목적과 분류.

주제 소속은 명시적으로 지정하며, 데이터 소스·기본 생산 설정·모델 판본의 입출력과 독립적이다.
"""

_TOPICS = (
    {"id": "phishing_url_detection", "name": "피싱 URL 탐지",
     "learning_type": "supervised", "task_type": "classification"},
    {"id": "power_demand", "name": "전력수요 예측",
     "learning_type": "supervised", "task_type": "regression"},
    {
        "id": "activity_anomaly",
        "name": "활동 이상 탐지",
        "learning_type": "unsupervised",
        "task_type": "anomaly_detection",
    },
    {
        "id": "equipment_anomaly",
        "name": "설비 이상 탐지",
        "learning_type": "unsupervised",
        "task_type": "anomaly_detection",
    },
    {
        "id": "network_flow_anomaly",
        "name": "네트워크 흐름 이상 탐지",
        "learning_type": "unsupervised",
        "task_type": "anomaly_detection",
    },
)


def topic(topic_id: str) -> dict | None:
    """식별자로 찾은 분석 주제. 없으면 None."""
    return next((item for item in topics() if item["id"] == topic_id), None)


def topics() -> list[dict]:
    """제공하는 분석 주제. 학습 유형·분석 과제는 주제의 분류 속성이다."""
    return [dict(item) for item in _TOPICS]
