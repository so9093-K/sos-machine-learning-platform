"""보존된 이상 점수에 대한 명시적 치환 민감도와 Permutation SHAP 설명.

선택한 모델·Scoring의 실제 점수 함수를 설명하며 결과의 방법별 의미를 구별한다.
"""

import math
from importlib.metadata import version
from pathlib import Path

import numpy as np

from .ml_capabilities import MAX_SHAP_FEATURES, ExplanationMethod, explanation_methods
from .ml_decision import _verified_scoring_row
from .ml_input import ordered_playground_input
from .ml_outputs import ANOMALY_SCORE_V1, require_output_contract
from .ml_runtime import load_model_revision


def explain_scored_row(store, spec: dict, stage_owner: Path) -> dict:
    """보존된 점수 결과의 한 행을 명시적으로 선택한 방법으로 설명한다.

    Args:
        store: 검증된 모델/Scoring 판본 및 아티팩트 접근자.
        spec: 설명 대상, 소유자, 결과 행 번호와 설명 method.

    Returns:
        dict: 불변 설명 결과로 게시할 방법별 실제 계산 근거.

    Raises:
        ValueError: 입력·판본·결과 불일치 또는 SHAP 설명 검증 실패.
    """
    method = ExplanationMethod(spec["method"])
    if spec.get("playground_job_id"):
        return _explain_playground_job(store, spec, method)
    scoring = store.get_scoring_result(spec["scoring_result_id"])
    if scoring is None or scoring["owner_actor"] != spec["source_owner_actor"]:
        raise ValueError("Scoring Result is unavailable")
    model = store.get_model_revision(scoring["model_revision_id"])
    if model is None:
        raise ValueError("Model Revision is unavailable")
    selected = spec["row_index"]
    item = _verified_scoring_row(store, scoring, selected, stage_owner)
    struct = item["features"]
    original = np.asarray([struct[name] for name in model["features"]], dtype=np.float64)
    result = _calculate_explanation(
        store, model, method, original, float(item["anomaly_score"]),
        scoring_result_id=scoring["id"], row_index=selected,
    )
    identity = scoring.get("score_summary", {}).get("observation_identity")
    if identity is not None:
        if (
            identity.get("kind") != "opaque_uuid4"
            or identity.get("dataset_id") != scoring["dataset_id"]
            or identity.get("dataset_version") != scoring["dataset_version"]
            or "observation_id" not in item
        ):
            raise ValueError("Scoring observation identity evidence is invalid")
        result["source_observation"] = {
            "dataset_id": scoring["dataset_id"],
            "dataset_version": scoring["dataset_version"],
            "id_column": identity["source_column"],
            "observation_id": item["observation_id"],
        }
    return result


def _calculate_explanation(
    store, model: dict, method: ExplanationMethod, original: np.ndarray, saved_score: float,
    *, scoring_result_id: str | None = None, row_index: int | None = None,
) -> dict:
    """출처별로 읽은 불변 입력과 점수에서 같은 설명 계약을 실행한다."""
    if method.value not in explanation_methods(model):
        raise ValueError("Model revision does not support the selected explanation method")
    reference = model["runtime"]["feature_reference_medians"]
    model_runtime = load_model_revision(model, store.home / "cache")
    recalculated = float(model_runtime.score_anomalies(original.reshape(1, -1))[0])
    if not math.isclose(saved_score, recalculated, rel_tol=1e-9, abs_tol=1e-10):
        raise ValueError("Stored score and model output disagree")
    if method == ExplanationMethod.SHAP:
        return _permutation_shap_result(
            scoring_result_id, model, row_index, original, reference, saved_score, model_runtime,
        )
    if method == ExplanationMethod.MEDIAN_REPLACEMENT:
        return _median_reference_result(
            model, original, reference, saved_score, model_runtime,
            scoring_result_id=scoring_result_id, row_index=row_index,
        )
    raise ValueError("Unsupported explanation method")


def _median_reference_result(
    model: dict, original: np.ndarray, reference: list[float],
    saved_score: float, model_runtime, *,
    scoring_result_id: str | None = None, row_index: int | None = None,
) -> dict:
    """원본 점수에서 Feature 하나씩 학습 중앙값으로 바꾼 실제 반응을 계산한다."""
    names = model["features"]
    changed = np.tile(original, (len(names), 1))
    changed[np.arange(len(names)), np.arange(len(names))] = reference
    adjusted_scores = model_runtime.score_anomalies(changed)
    return {
        "scoring_result_id": scoring_result_id,
        "model_revision_id": model["id"],
        "row_index": row_index,
        "method": ExplanationMethod.MEDIAN_REPLACEMENT.value,
        "score": saved_score,
        "feature_sensitivities": [
            {
                "feature": name,
                "actual_value": None if np.isnan(original[index]) else float(original[index]),
                "missing_imputed": bool(np.isnan(original[index])),
                "reference_median": float(reference[index]),
                "score_if_replaced": float(adjusted_scores[index]),
                "anomaly_score_delta": float(saved_score - adjusted_scores[index]),
            }
            for index, name in enumerate(names)
        ],
        "baseline_source": "model_training_feature_medians",
        "additive_attribution": False,
    }


def _explain_playground_job(store, spec: dict, method: ExplanationMethod) -> dict:
    """성공한 독립 점수화 Job의 불변 입력·실제 점수로 설명을 계산한다.

    화면의 편집값 대신 원본 Job을 다시 조회하며, 출처·모델·점수 일치성을 검증한다.
    """
    source = store.get_job(spec["playground_job_id"])
    if (
        source is None or source["kind"] != "ml_playground"
        or source["status"] != "Succeeded"
        or source["owner_actor"] != spec["source_owner_actor"]
    ):
        raise ValueError("Playground explanation source is unavailable")
    model = store.get_model_revision(source["spec"]["model_revision_id"])
    if (
        model is None or model["owner_actor"] != source["spec"]["model_owner_actor"]
        or model["lifecycle_state"] != "Active"
    ):
        raise ValueError("Playground explanation model is unavailable")
    original = np.asarray(
        ordered_playground_input(model, source["spec"]["features"]), dtype=np.float64
    )
    saved_result = source.get("result")
    contract = require_output_contract(model, produces=ANOMALY_SCORE_V1)
    if not isinstance(saved_result, dict) or (
        saved_result.get("model_revision_id") != model["id"]
        or saved_result.get("score_direction") != contract.score_direction
        or saved_result.get("score_scale") != contract.score_scale
        or saved_result.get("feature_count") != len(model["features"])
    ):
        raise ValueError("Playground score provenance and model revision disagree")
    score = saved_result.get("anomaly_score")
    if type(score) not in (int, float) or not math.isfinite(score):
        raise ValueError("Playground stored model score is unavailable")
    result = _calculate_explanation(store, model, method, original, float(score))
    return {**result, "playground_job_id": source["id"]}


def _permutation_shap_result(
    scoring_result_id: str | None, model: dict, row_index: int | None, original: np.ndarray,
    reference: list[float], saved_score: float, model_runtime,
) -> dict:
    """고정 Train 중앙값 기준에서 실제 SOS 점수의 Permutation SHAP 값을 계산한다.

    SHAP masker의 단일 합성 배경 행과 Seed/평가 횟수를 고정한다.
    이 배경은 Train의 실제 관측 행 또는 전체 Train 분포를 대표하지 않는다.
    """
    import shap

    n_features = len(model["features"])
    if not 1 <= n_features <= MAX_SHAP_FEATURES:
        raise ValueError(f"Permutation SHAP supports between 1 and {MAX_SHAP_FEATURES} features")
    # 신뢰된 모델 어댑터의 결측치 전처리와 점수 방향을 그대로 따른다.
    background = np.asarray(reference, dtype=np.float64).reshape(1, n_features)
    def score_fn(matrix: np.ndarray) -> np.ndarray:
        return np.asarray(model_runtime.score_anomalies(matrix), dtype=np.float64)

    seed = 42
    rounds = 3
    evaluations = rounds * (2 * n_features + 1)
    explainer = shap.PermutationExplainer(score_fn, background, seed=seed)
    explanation = explainer(original.reshape(1, n_features), max_evals=evaluations)
    values = np.asarray(explanation.values, dtype=np.float64)
    base = np.asarray(explanation.base_values, dtype=np.float64)
    if values.shape != (1, n_features) or base.size != 1:
        raise ValueError("Unexpected Permutation SHAP output shape")
    contributions = values[0]
    baseline_score = float(base.reshape(-1)[0])
    reconstructed_score = float(baseline_score + math.fsum(contributions.tolist()))
    if not np.isfinite(contributions).all() or not math.isfinite(baseline_score):
        raise ValueError("Non-finite Permutation SHAP explanation")
    residual = saved_score - reconstructed_score
    if not math.isclose(saved_score, reconstructed_score, abs_tol=1e-7, rel_tol=1e-7):
        raise ValueError("Permutation SHAP does not reconstruct SOS anomaly score")
    return {
        "scoring_result_id": scoring_result_id,
        "model_revision_id": model["id"],
        "row_index": row_index,
        "method": ExplanationMethod.SHAP.value,
        "score": saved_score,
        "baseline_score": baseline_score,
        "reconstructed_score": reconstructed_score,
        "additivity_residual": residual,
        "model_output": require_output_contract(model, produces=ANOMALY_SCORE_V1).score_scale,
        "baseline_source": "model_training_feature_medians_single_synthetic_row",
        "baseline_row_count": 1,
        "sampling_seed": seed,
        "permutation_rounds": rounds,
        "max_evals": evaluations,
        "shap_version": version("shap"),
        "additive_attribution": True,
        "feature_contributions": [
            {
                "feature": name,
                "actual_value": None if np.isnan(original[index]) else float(original[index]),
                "missing_imputed": bool(np.isnan(original[index])),
                "reference_median": float(reference[index]),
                "shap_value": float(contributions[index]),
            }
            for index, name in enumerate(model["features"])
        ],
        "limitations": (
            "Feature contributions explain the SOS score relative to one synthetic "
            "training-median reference, not anomaly causes or incident probability."
        ),
    }
