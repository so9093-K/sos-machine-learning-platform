"""학습과 Scoring이 공통 사용한 저장 점수의 실제 구간 빈도."""

import math
from itertools import pairwise

import pyarrow as pa
import pyarrow.parquet as pq
import pytest

from sos_platform.score_files import score_histogram_file


def test_histogram_is_exact_and_right_endpoint_inclusive(tmp_path):
    values = [0.0, 0.25, 0.5, 0.5, 1.0]
    path = tmp_path / "scores.parquet"
    pq.write_table(pa.table({"anomaly_score": values}), path)
    result = score_histogram_file(path, low=0.0, high=1.0, expected_rows=5, bins=2)
    assert result["method"] == "equal_width_exact_v1"
    assert result["bin_edges"] == [0.0, 0.5, 1.0]
    assert result["bin_counts"] == [2, 3]
    assert result["score_count"] == 5
    assert not result["constant_scores"]
    with pytest.raises(ValueError, match="score count"):
        score_histogram_file(path, low=0.0, high=1.0, expected_rows=10, bins=2)


def test_constant_scores_keep_exact_count_and_use_display_padding(tmp_path):
    path = tmp_path / "scores.parquet"
    pq.write_table(pa.table({"anomaly_score": [0.4] * 17}), path)
    result = score_histogram_file(path, low=0.4, high=0.4, expected_rows=17, bins=8)
    assert result["constant_scores"]
    assert result["score_count"] == 17
    assert sum(result["bin_counts"]) == 17
    assert result["bin_edges"][0] < 0.4 < result["bin_edges"][-1]
    assert result["bin_counts"].count(17) == 1


def test_histogram_rejects_invalid_count_and_nonfinite_values(tmp_path):
    path = tmp_path / "invalid.parquet"
    pq.write_table(pa.table({"anomaly_score": [math.nan]}), path)
    with pytest.raises(ValueError, match="bin count"):
        score_histogram_file(path, low=0.0, high=1.0, expected_rows=1, bins=0)
    with pytest.raises(ValueError, match="bounds"):
        score_histogram_file(path, low=math.inf, high=1.0, expected_rows=1)
    with pytest.raises(ValueError, match="finite"):
        score_histogram_file(path, low=0.0, high=1.0, expected_rows=1)


def test_nearly_identical_floating_scores_keep_strict_edges_and_exact_counts(tmp_path):
    low = 0.5
    high = math.nextafter(low, math.inf)
    path = tmp_path / "close.parquet"
    pq.write_table(pa.table({"anomaly_score": [low] * 13 + [high] * 7}), path)
    result = score_histogram_file(path, low=low, high=high, expected_rows=20)
    edges = result["bin_edges"]
    assert all(b > a for a, b in pairwise(edges))
    assert edges[0] <= low < high <= edges[-1]
    assert result["score_count"] == sum(result["bin_counts"]) == 20
    # 한 ULP 차이의 점수도 각각 속한 구간의 빈도에 포함된다.
    for index, (left, right) in enumerate(pairwise(edges)):
        expected = sum(count for score, count in ((low, 13), (high, 7))
                       if left <= score < right or index == len(edges) - 2 and score == right)
        assert result["bin_counts"][index] == expected
    assert not result["constant_scores"]
