import type { ModelRevision } from "./types";

/** 보존된 전체 집계만 분포로 사용한다. 구간 집계로 정확한 백분위수를 만들지 않는다. */
export function verifiedScoreHistogram(summary: Record<string, unknown>, rowCount: number):
  { edges: number[]; counts: number[] } | null {
  const raw = summary.histogram;
  if (!raw || typeof raw !== "object") return null;
  const data = raw as Record<string, unknown>;
  const edges = data.bin_edges;
  const counts = data.bin_counts;
  if ((!Number.isInteger(rowCount) || rowCount <= 0) || data.method !== "equal_width_exact_v1" || !Array.isArray(edges) || !Array.isArray(counts) ||
      counts.length === 0 || counts.length > 128 || edges.length !== counts.length + 1 ||
      data.score_count !== rowCount ||
      !edges.every((value, index) => typeof value === "number" && Number.isFinite(value) &&
        (index === 0 || value > edges[index - 1])) ||
      !counts.every(value => typeof value === "number" && Number.isInteger(value) && value >= 0) ||
      counts.reduce((sum, value) => sum + value, 0) !== rowCount) return null;
  return { edges: edges as number[], counts: counts as number[] };
}

/** 점수 내림차순 목록에서 이 구간이 시작하는 순위. 구간 집계의 정확한 건수만 사용한다. */
export function histogramBinStart(counts: readonly number[], bin: number): number {
  return counts.slice(bin + 1).reduce((sum, count) => sum + count, 0);
}

/** 상위 비율에 해당하는 관측 수. 분석 결과의 탐색 범위와 판정 기준의 목표 검토량이 같은 값을 쓴다. */
export function topFractionCount(total: number, fraction: number): number {
  return Math.min(total, Math.max(1, Math.round(total * fraction)));
}

/** 임계값이 구간 중간에 있으면 정확한 관측 수를 알 수 없으므로 가능한 최소·최대를 반환한다. */
export function thresholdCountBounds(histogram: { edges: number[]; counts: number[] }, threshold: number) {
  let low = 0, high = 0;
  histogram.counts.forEach((count, i) => {
    if (threshold <= histogram.edges[i]) { low += count; high += count; }
    else if (threshold < histogram.edges[i + 1] || (i === histogram.counts.length - 1 && threshold === histogram.edges[i + 1])) high += count;
  });
  return { low, high };
}

export function modelTrainingHistogram(model: ModelRevision) {
  const count = model.training_score_summary.score_count;
  return model.creation_evidence_visible !== false && typeof count === "number"
    ? verifiedScoreHistogram(model.training_score_summary, count) : null;
}

/** 보존된 구간과 동일한 경계 규칙으로 현재 점수의 구간만 찾는다(마지막 구간의 상한 포함). */
export function histogramBinOfScore(edges: readonly number[], score: number): number {
  return edges.findIndex((low, i) => i < edges.length - 1 && score >= low &&
    (score < edges[i + 1] || (i === edges.length - 2 && score === edges[i + 1])));
}
