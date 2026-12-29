"""실제 저장 점수의 판정과 감독 평가 지표를 구분한다."""

from sos_platform.duckdb_spill import SpillBudget
from sos_platform.ml_isolation_forest import normalize_isolation_forest_scores
from sos_platform.score_files import ScoreWriter, quantile_threshold_file, summarize_scores


def test_unlabeled_anomaly_results_do_not_claim_supervised_accuracy(tmp_path):
    # Isolation Forest의 원시 점수는 낮을수록 이상이다. SOS는 방향을 반전한다.
    scores = normalize_isolation_forest_scores([-0.2, -0.9])
    assert scores == (0.2, 0.9)
    path = tmp_path / "scores.parquet"
    with ScoreWriter(path) as writer:
        writer.write(scores)

    result = summarize_scores(path, threshold=0.5)
    assert result["score_direction"] == "higher_is_more_anomalous"
    assert result["evaluation_kind"] == "unlabeled"
    assert result["predicted_anomalies"] == 1
    assert result["alert_rate"] == 0.5
    assert not {"precision", "recall", "f1"} & result.keys()


def test_existing_threshold_is_inclusive_even_with_tied_scores(tmp_path):
    """임계값과 동일한 점수도 검토 대상에 포함한다."""
    path = tmp_path / "scores.parquet"
    with ScoreWriter(path, labeled=True) as writer:
        writer.write([0.1, 0.5, 0.5, 0.9], [0, 0, 1, 1])
    result = summarize_scores(path, threshold=0.5, labeled=True)
    assert result["predicted_anomalies"] == 3
    assert result["true_positives"] == 2
    assert result["false_positives"] == 1
    assert result["false_negatives"] == 0


def test_quantile_policy_does_not_guarantee_requested_alarm_fraction_for_ties(tmp_path):
    """동점이 많으면 분위수 목표율과 실제 검토율이 다를 수 있다."""
    path = tmp_path / "scores.parquet"
    with ScoreWriter(path) as writer:
        writer.write([0.4, 0.4, 0.4, 0.4])
    budget = SpillBudget(
        tmp_path, 512, 2**30, "SOS-ML-SCORE-STAGE-LIMIT", "SOS-ML-SCORE-CAPACITY",
    )
    threshold = quantile_threshold_file(path, 0.25, budget)
    result = summarize_scores(path, threshold=threshold)
    assert threshold == 0.4
    assert result["alert_rate"] == 1.0
