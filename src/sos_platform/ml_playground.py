"""소량 관측치를 신뢰된 Worker 자식 프로세스에서 점수화하고 입력·결과를 Job으로 남긴다."""

from .ml_inference import predict_observations
from .ml_input import ordered_playground_input
from .ml_outputs import BINARY_CLASSIFICATION_V1, revision_output_contract
from .ml_runtime import load_model_revision


def run_playground_scoring(store, spec: dict) -> dict:
    """동일 모델 어댑터로 실제 점수를 산출한다. Dataset·Scoring Result를 만들지 않는다."""
    model = store.get_model_revision(spec["model_revision_id"])
    if not model or model["owner_actor"] != spec["model_owner_actor"]:
        raise ValueError("Playground model is unavailable or ownership changed")
    values = ordered_playground_input(model, spec["features"])
    adapter = load_model_revision(model, store.home / "cache")
    contract = revision_output_contract(model)
    explanation = adapter.input_contributions(values) if contract.output_type == BINARY_CLASSIFICATION_V1 else None
    return {
        **({"classification_contributions": explanation} if explanation else {}),
        "model_revision_id": model["id"],
        **predict_observations(adapter, contract, [values])[0],
        "score_direction": contract.score_direction,
        "score_scale": contract.score_scale,
        "feature_count": len(values),
    }
