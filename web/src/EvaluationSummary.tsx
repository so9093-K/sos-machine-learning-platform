import type { EvaluationRevision } from "./types";

const kindLabels: Record<string, string> = {
  labeled: "레이블 기반 판정 평가",
  ranking_only: "레이블 기반 순위 평가",
  unlabeled: "검토량 집계",
};
const relationLabels: Record<string, string> = {
  same_scoring_result: "동일 점수 데이터 평가",
  distinct_calibration_test_time_ranges: "독립 시간 구간 평가",
  different_scoring_result_disjointness_unverified: "다른 점수 데이터 · 구간 관계 미확인",
};

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
function amount(value: unknown): string {
  const n = finite(value);
  return n === null ? "미정의" : n.toLocaleString("ko-KR", { maximumFractionDigits: 5 });
}
function count(value: unknown): string {
  const n = finite(value);
  return n === null ? "미정의" : `${n.toLocaleString("ko-KR")}건`;
}
function percent(value: unknown): string {
  const n = finite(value);
  return n === null ? "미정의" : `${(n * 100).toLocaleString("ko-KR", { maximumFractionDigits: 2 })}%`;
}

export function labelCoverageLabel(coverage: string): string {
  return coverage === "full" ? "전체 행 적용" : coverage === "none" ? "레이블 없음" : coverage;
}

/** 평가 판본의 판정 요약을 먼저 보이고, 레이블로만 정의되는 지표는 레이블이 있을 때만 보인다. */
export function EvaluationSummary({ evaluation }: { evaluation: EvaluationRevision }) {
  const metrics = evaluation.decision_metrics;
  const kind = String(metrics.evaluation_kind ?? "");
  const relation = typeof metrics.policy_reference_relation === "string"
    ? metrics.policy_reference_relation : null;
  const ranking = evaluation.ranking_metrics ?? {};
  const fields: Array<[string, string]> = [
    ["레이블", labelCoverageLabel(evaluation.label_coverage)],
    ["평가 대상", count(metrics.score_count)],
    ["판정 임계값", metrics.threshold == null ? "미적용" : amount(metrics.threshold)],
  ];
  if (metrics.threshold != null) fields.push(
    ["검토 대상", count(metrics.predicted_anomalies)],
    ["검토 비율", percent(metrics.alert_rate)],
  );
  if (kind === "labeled") fields.push(
    ["정밀도", percent(metrics.precision)], ["재현율", percent(metrics.recall)],
    ["F1", amount(metrics.f1)],
    ["정탐 · 오탐", `${count(metrics.true_positives)} · ${count(metrics.false_positives)}`],
    ["미탐 · 정상", `${count(metrics.false_negatives)} · ${count(metrics.true_negatives)}`],
  );
  if (finite(ranking.roc_auc) !== null) fields.push(["ROC-AUC", amount(ranking.roc_auc)]);
  if (finite(ranking.average_precision) !== null) fields.push(
    ["평균 정밀도 (AP)", amount(ranking.average_precision)]);
  if (relation) fields.push(["평가 데이터 관계", relationLabels[relation] ?? relation]);
  return <>
    <p className="evaluation-kind">{kind === "unlabeled" && metrics.threshold == null
      ? "점수 집계"
      : kindLabels[kind] ?? kind}</p>
    <dl className="ml-resource-fields">
      {fields.map(([label, value]) => <div className="ml-resource-field" key={label}>
        <dt>{label}</dt><dd>{value}</dd></div>)}
    </dl>
  </>;
}
