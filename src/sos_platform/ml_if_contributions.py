"""Isolation Forest 점수 차이의 정확한 특성별 분해.

이상 점수는 `2 ** -(평균 경로 길이 / c)`이므로 log2(점수)는 나무별 경로 길이의 합이다. 기준 관측과 대상 관측이
갈라지는 경로만 따라가면 log2(점수) 차이의 Shapley 값을 표본 추출 없이 구할 수 있다.
"""

import math
from array import array
from dataclasses import dataclass

import numpy as np
from sklearn.ensemble import IsolationForest


def _average_path_length(samples: int) -> float:
    """관측 samples개로 만든 이진 탐색 나무의 평균 탐색 실패 길이. 잎에 남은 관측의 깊이를 보정한다."""
    if samples <= 1:
        return 0.0
    if samples == 2:
        return 1.0
    return 2.0 * (math.log(samples - 1.0) + np.euler_gamma) - 2.0 * (samples - 1.0) / samples


@dataclass(frozen=True)
class _PathTree:
    """한 나무의 분할과, 노드에서 멈췄을 때 log2(점수)에 더해지는 값. 잎의 left는 -1이다."""

    left: array
    right: array
    feature: array
    threshold: array
    value: array


def path_trees(estimator: IsolationForest) -> tuple[_PathTree, ...]:
    """학습된 나무를 경로 탐색에 필요한 값만 남겨 옮긴다."""
    normalizer = len(estimator.estimators_) * _average_path_length(int(estimator.max_samples_))
    trees = []
    for fitted, columns in zip(estimator.estimators_, estimator.estimators_features_, strict=True):
        tree = fitted.tree_
        left, right = tree.children_left.tolist(), tree.children_right.tolist()
        depth = [0] * tree.node_count
        # scikit-learn은 부모를 자식보다 먼저 기록한다.
        for node in range(tree.node_count):
            if left[node] >= 0:
                depth[left[node]] = depth[right[node]] = depth[node] + 1
        counts, positions = np.unique(tree.n_node_samples, return_inverse=True)
        length = np.asarray(depth) + np.array([_average_path_length(count) for count in counts.tolist()])[positions]
        value = -length / normalizer if normalizer else np.zeros(tree.node_count)
        trees.append(_PathTree(
            array("i", left), array("i", right),
            array("i", np.where(tree.feature >= 0, np.asarray(columns)[tree.feature], -1).tolist()),
            array("d", tree.threshold.tolist()), array("d", value.tolist())))
    return tuple(trees)


def score_log2_contributions(
    trees: tuple[_PathTree, ...], row: np.ndarray, reference: np.ndarray,
) -> np.ndarray:
    """log2(row의 점수) - log2(reference의 점수)를 특성별로 나눈다.

    잎마다 row의 값이 필요한 특성 a개와 reference의 값이 필요한 특성 b개만 그 잎의 도달 여부를 바꾼다.
    두 집합의 Shapley 가중치는 (a-1)!b!/(a+b)!과 a!(b-1)!/(a+b)!이다.

    Args:
        trees: `path_trees`의 결과.
        row: 전처리를 마친 대상 관측. Shape (n_features,), 결측 없음.
        reference: 전처리를 마친 기준 관측. row와 같은 Shape.

    Returns:
        np.ndarray: Shape (n_features,)인 float64. 합은 두 log2(점수)의 차이이며, 값이 같은 특성은 0이다.
    """
    # 나무의 분할은 float32로 바꾼 입력과 비교한다.
    actual = np.asarray(row, dtype=np.float32).tolist()
    base = np.asarray(reference, dtype=np.float32).tolist()
    totals = [0.0] * len(actual)
    for tree in trees:
        left, right, feature, threshold, value = tree.left, tree.right, tree.feature, tree.threshold, tree.value
        pending: list[tuple[int, tuple[int, ...], tuple[int, ...]]] = [(0, (), ())]
        while pending:
            node, from_row, from_base = pending.pop()
            while left[node] >= 0:
                index, split = feature[node], threshold[node]
                row_child = left[node] if actual[index] <= split else right[node]
                base_child = left[node] if base[index] <= split else right[node]
                if row_child == base_child or index in from_row:
                    node = row_child
                elif index in from_base:
                    node = base_child
                else:
                    pending.append((base_child, from_row, (*from_base, index)))
                    node, from_row = row_child, (*from_row, index)
            a, b = len(from_row), len(from_base)
            if a:
                share = value[node] / (a * math.comb(a + b, b))
                for index in from_row:
                    totals[index] += share
            if b:
                share = value[node] / (b * math.comb(a + b, a))
                for index in from_base:
                    totals[index] -= share
    return np.asarray(totals, dtype=np.float64)
