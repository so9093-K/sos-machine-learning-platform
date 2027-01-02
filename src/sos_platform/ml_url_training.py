"""URL 이진 분류 모델 생산. 학습과 실행의 전처리는 ml_url이 소유한다."""
from datetime import date
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4

import numpy as np
import polars as pl
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import average_precision_score, roc_auc_score
from sklearn.pipeline import Pipeline

from .ml_observation_identity import OBSERVATION_ID_COLUMN
from .ml_url import model_url, url_matrix

ALGORITHMS = ("logistic_regression", "hist_gradient_boosting")


def make_estimator(algorithm: str):
    if algorithm == "logistic_regression":
        return Pipeline([
            ("tfidf", TfidfVectorizer(analyzer="char", ngram_range=(3, 4), min_df=3,
                                      max_features=40000, dtype=np.float32, sublinear_tf=True)),
            ("classifier", LogisticRegression(solver="liblinear", max_iter=150, random_state=42)),
        ])
    if algorithm == "hist_gradient_boosting":
        return HistGradientBoostingClassifier(max_iter=150, max_leaf_nodes=31, random_state=42)
    raise ValueError("Unsupported URL classification algorithm")


def inputs(algorithm: str, urls: list[str]):
    return urls if algorithm == "logistic_regression" else url_matrix(urls)


def load_split(path: Path) -> tuple[pl.DataFrame, dict]:
    """피싱 자료의 라벨은 0/1로 변환하고 동일 전처리 후 발생한 충돌을 제외한다."""
    df = pl.read_parquet(path)
    if set(df["label"].unique().to_list()) != {"benign", "phish"}:
        raise ValueError("Expected benign and phish source labels")
    normalized = []
    for value in df["url"].to_list():
        try:
            normalized.append(model_url(value))
        except ValueError:
            normalized.append(None)
    frame = df.with_columns(
        pl.Series("url", normalized),
        (pl.col("label") == "phish").cast(pl.Int8).alias("label"),
    ).filter(pl.col("url").is_not_null() & pl.col("date").is_not_null())
    clean = frame.group_by("url").agg(pl.col("label").n_unique().alias("classes"))
    conflicts = clean.filter(pl.col("classes") > 1)["url"]
    frame = frame.filter(~pl.col("url").is_in(conflicts.implode())).sort("date", "sha256")
    # 동일 문자열에 대해 과거 관측을 우선 사용. 원본 ID는 보존한다.
    unique = frame.unique("url", keep="first", maintain_order=True)
    return unique, {"source_rows": df.height, "invalid_or_conflicting_rows": df.height-frame.height,
                    "repeated_rows": frame.height-unique.height, "rows": unique.height}


def analysis_dataset(train_path: Path, test_path: Path) -> pl.DataFrame:
    """동일 입력의 재등장을 제외한 후속 URL 관측. 날짜와 원본 ID를 유지한다."""
    train, _ = load_split(train_path)
    test, _ = load_split(test_path)
    result = test.join(train.select("url"), on="url", how="anti")
    hosts = {urlsplit(value).hostname for value in train["url"]}
    hostnames = [urlsplit(value).hostname for value in result["url"]]
    return result.with_columns(
        pl.Series("hostname", hostnames, dtype=pl.String),
        pl.Series("hostname_seen_in_prior_data", [host in hosts for host in hostnames], dtype=pl.Boolean),
        pl.Series(OBSERVATION_ID_COLUMN, [str(uuid4()) for _ in range(result.height)], dtype=pl.String),
    )


def select_threshold(y, scores, *, false_positive_rate: float = .001) -> float:
    negative = np.asarray(scores)[np.asarray(y) == 0]
    if len(negative) == 0:
        raise ValueError("Calibration requires negative rows")
    ordered = np.sort(negative)[::-1]
    count = int(len(ordered) * false_positive_rate)
    # strict upper boundary makes ties conservative.
    return float(np.nextafter(ordered[min(count, len(ordered)-1)], np.inf))


def metrics(y, scores, threshold: float) -> dict:
    y, scores = np.asarray(y), np.asarray(scores)
    selected = scores >= threshold
    tp, fp = int(np.sum(selected & (y == 1))), int(np.sum(selected & (y == 0)))
    positive, negative = int(np.sum(y == 1)), int(np.sum(y == 0))
    return {"rows": len(y), "positives": positive, "negatives": negative,
            "true_positives": tp, "false_positives": fp,
            "recall": tp/positive, "false_positive_rate": fp/negative,
            "precision": tp/(tp+fp) if tp+fp else 0.0,
            "average_precision": float(average_precision_score(y, scores)),
            "roc_auc": float(roc_auc_score(y, scores))}


def compare(train_path: Path, test_path: Path, *, calibration_start: date,
            false_positive_rate: float = .001,
            algorithms: tuple[str, ...] = ALGORITHMS):
    train, train_info = load_split(train_path)
    test, test_info = load_split(test_path)
    if train["date"].max() > test["date"].min():
        raise ValueError("Source train/test dates overlap beyond their boundary date")
    fit = train.filter(pl.col("date") < calibration_start)
    calibration = train.filter(pl.col("date") >= calibration_start)
    # 동일 입력이 테스트에 재등장하는 경우 별도로 제외한 신규 URL 평가.
    test_clean = test.join(train.select("url"), on="url", how="anti")
    if min(fit.height, calibration.height, test_clean.height) == 0:
        raise ValueError("Empty chronological partition")
    report = {"train": train_info, "test": test_info,
              "fit_rows": fit.height, "calibration_rows": calibration.height,
              "test_novel_rows": test_clean.height,
              "test_repeated_input_rows": test.height-test_clean.height,
              "calibration_start": calibration_start.isoformat(), "algorithms": {}}
    models = {}
    for algorithm in algorithms:
        estimator = make_estimator(algorithm)
        estimator.fit(inputs(algorithm, fit["url"].to_list()), fit["label"].to_numpy())
        cal_scores = estimator.predict_proba(inputs(algorithm, calibration["url"].to_list()))[:, 1]
        threshold = select_threshold(calibration["label"].to_numpy(), cal_scores,
                                     false_positive_rate=false_positive_rate)
        test_scores = estimator.predict_proba(inputs(algorithm, test_clean["url"].to_list()))[:, 1]
        report["algorithms"][algorithm] = {
            "threshold": threshold,
            "calibration": metrics(calibration["label"].to_numpy(), cal_scores, threshold),
            "test": metrics(test_clean["label"].to_numpy(), test_scores, threshold),
        }
        models[algorithm] = estimator
    selected = max(algorithms, key=lambda key: (
        report["algorithms"][key]["calibration"]["recall"],
        report["algorithms"][key]["calibration"]["average_precision"]))
    report["selected_algorithm"] = selected
    return models[selected], report, test_clean
