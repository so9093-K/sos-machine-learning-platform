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
        return {
            "scale": "log_odds", "baseline": float(classifier.intercept_[0]),
            "positive_total": float(sum(value for _, value in terms if value > 0)),
            "negative_total": float(sum(value for _, value in terms if value < 0)),
            "terms": [{"term": str(names[index]), "contribution": float(value)} for index, value in shown],
            "other_total": float(sum(value for _, value in terms[len(shown):])),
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
