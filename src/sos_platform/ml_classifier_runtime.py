"""문자열 기반 이진 분류 판본의 안전한 복원과 실제 예측."""
import math
import platform
from pathlib import Path

import numpy as np
import sklearn
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import Pipeline

from .errors import PlatformError
from .ml_outputs import BINARY_CLASSIFICATION_OUTPUT, revision_output_contract
from .ml_url import (
    URL_STRUCTURE_NAMES,
    URL_STRUCTURE_PREPROCESSING,
    URL_TEXT_PREPROCESSING,
    model_url,
    url_matrix,
)
from .model_artifacts import SAFE_LOADING, SKOPS

CLASSIFIER_SCHEMA = "binary_classifier_skops_v1"
# 글자별 기여도는 화면에서 읽을 수 있는 길이의 입력에만 남긴다.
CHARACTER_CONTRIBUTION_MAX_LENGTH = 2048
CLASSIFIER_MODES = {
    "logistic_regression": URL_TEXT_PREPROCESSING,
    "hist_gradient_boosting": URL_STRUCTURE_PREPROCESSING,
}
TRUSTED_TYPES = {
    "logistic_regression": (),
    "hist_gradient_boosting": ("sklearn.ensemble._hist_gradient_boosting.predictor.TreePredictor",),
}


def classification_config(record: dict) -> dict:
    labels, threshold = record.get("labels"), record.get("threshold")
    if (not isinstance(labels, list) or len(labels) != 2
            or not all(isinstance(label, str) and label.strip() for label in labels)
            or len(set(labels)) != 2
            or type(threshold) not in (float, int) or not math.isfinite(threshold)
            or not 0 <= threshold <= float(np.nextafter(1.0, np.inf))):
        raise ValueError("Invalid binary classification contract")
    return {"labels": labels, "threshold": float(threshold)}


def assert_runtime_compatible(revision: dict) -> None:
    runtime = revision["runtime"]
    if (revision_output_contract(revision) != BINARY_CLASSIFICATION_OUTPUT
            or runtime.get("model_format") != SKOPS or runtime.get("loading") != SAFE_LOADING
            or runtime.get("artifact_schema") != CLASSIFIER_SCHEMA
            or runtime.get("preprocessing_mode") != CLASSIFIER_MODES.get(revision["algorithm"])
            or len(revision["features"]) != 1 or runtime.get("feature_dtypes") != ["String"]):
        raise ValueError("Unsupported binary classification runtime")
    classification_config(runtime.get("classification") or {})
    if (runtime.get("python", "").split(".")[:2] != list(platform.python_version_tuple()[:2])
            or runtime.get("numpy") != np.__version__
            or runtime.get("scikit_learn") != sklearn.__version__):
        raise PlatformError("SOS-ML-MODEL-RUNTIME-INCOMPATIBLE")


def load_estimator(path: Path, algorithm: str):
    import skops.io as sio

    allowed = TRUSTED_TYPES[algorithm]
    if set(sio.get_untrusted_types(file=path)) - set(allowed):
        raise ValueError("Model artifact contains types outside the allowed list")
    estimator = sio.load(path, trusted=list(allowed))
    if algorithm == "logistic_regression":
        if (type(estimator) is not Pipeline or list(estimator.named_steps) != ["tfidf", "classifier"]
                or type(estimator.named_steps["tfidf"]) is not TfidfVectorizer
                or type(estimator.named_steps["classifier"]) is not LogisticRegression
                or estimator.named_steps["tfidf"].analyzer != "char"
                or estimator.named_steps["tfidf"].preprocessor is not None
                or estimator.named_steps["tfidf"].tokenizer is not None):
            raise ValueError("Unsupported classifier pipeline")
    elif type(estimator) is not HistGradientBoostingClassifier or estimator.n_features_in_ != len(URL_STRUCTURE_NAMES):
        raise ValueError("Unsupported classifier estimator")
    if list(estimator.classes_) != [0, 1]:
        raise ValueError("Classifier must use explicitly ordered binary classes 0 and 1")
    return estimator


def character_contributions(text: str, vectorizer: TfidfVectorizer, weights: dict[int, float]) -> list[float] | None:
    """문자 n-gram의 기여도를 그 n-gram이 나타난 글자에 고르게 나눈다.

    Args:
        text: 모델 입력 문자열.
        vectorizer: 학습에 사용한 문자 n-gram 변환기.
        weights: 어휘 번호별 log-odds 기여도.

    Returns:
        글자 수와 길이가 같은 기여도. 합은 모든 n-gram 기여도의 합과 같다. 변환기가 바꾼 글자를
        원래 글자와 일대일로 맞출 수 없거나 입력이 길면 None.
    """
    lowered = text.lower()
    if (len(text) > CHARACTER_CONTRIBUTION_MAX_LENGTH or len(lowered) != len(text)
            or vectorizer.build_preprocessor()(text) != lowered or any(c.isspace() for c in text)):
        return None
    shortest, longest = vectorizer.ngram_range
    positions: dict[int, list[tuple[int, int]]] = {}
    for size in range(shortest, min(longest, len(lowered)) + 1):
        for start in range(len(lowered) - size + 1):
            index = vectorizer.vocabulary_.get(lowered[start:start + size])
            if index in weights:
                positions.setdefault(index, []).append((start, size))
    values = np.zeros(len(text))
    for index, places in positions.items():
        for start, size in places:
            values[start:start + size] += weights[index] / (len(places) * size)
    return values.tolist()


class BinaryClassifier:
    def __init__(self, estimator, mode: str, classification: dict):
        self.estimator = estimator
        self.mode = mode
        self.classification = classification_config(classification)

    def input_contributions(self, row) -> dict | None:
        """선형 모델의 실제 문자열 기여도. 척도는 확률이 아닌 log-odds다."""
        if self.mode != URL_TEXT_PREPROCESSING:
            return None
        vectorizer = self.estimator.named_steps["tfidf"]
        classifier = self.estimator.named_steps["classifier"]
        encoded = vectorizer.transform([model_url(row[0])]).tocsr()
        weights = encoded.data * classifier.coef_[0, encoded.indices]
        names = vectorizer.get_feature_names_out()
        terms = sorted(zip(encoded.indices.tolist(), weights.tolist(), strict=True),
                       key=lambda item: abs(item[1]), reverse=True)
        shown = terms[:12]
        characters = character_contributions(
            model_url(row[0]), vectorizer, dict(zip(encoded.indices.tolist(), weights.tolist(), strict=True)))
        return {
            "scale": "log_odds", "baseline": float(classifier.intercept_[0]),
            "positive_total": float(sum(value for _, value in terms if value > 0)),
            "negative_total": float(sum(value for _, value in terms if value < 0)),
            "terms": [{"term": str(names[index]), "contribution": float(value)} for index, value in shown],
            "other_total": float(sum(value for _, value in terms[len(shown):])),
            **({"characters": characters} if characters is not None else {}),
        }

    def predict_records(self, rows) -> list[dict]:
        urls = [model_url(row[0]) for row in rows]
        values = urls if self.mode == URL_TEXT_PREPROCESSING else url_matrix(urls)
        scores = self.estimator.predict_proba(values)[:, 1]
        threshold = self.classification["threshold"]
        if not all(math.isfinite(score) and 0 <= score <= 1 for score in scores):
            raise ValueError("Classifier returned invalid scores")
        return [{"positive_score": float(score), "predicted_class": int(score >= threshold)}
                for score in scores]


def restore_model(revision: dict, path: Path) -> BinaryClassifier:
    runtime = revision["runtime"]
    return BinaryClassifier(load_estimator(path, revision["algorithm"]),
                            runtime["preprocessing_mode"], runtime["classification"])
