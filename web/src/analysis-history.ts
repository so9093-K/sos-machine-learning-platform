/** 분석 이력을 시각·ID가 아니라 무엇으로 계산했는지로 구별한다.
 *
 *  조건은 제출할 때 고정된 작업 명세에서만 읽는다. 결과 지표를 추정하지 않는다.
 */
import { useEffect, useState } from "react";
import { request } from "./api";
import { modelDisplayName, policyModeLabel } from "./display-format";
import type {
  Dataset, DecisionPolicyRevision, EvaluationRevision, JobSummary, ModelEvaluation, ModelRevision, ReusablePolicy, ScoringResult,
} from "./types";

type PolicyCondition = { mode?: unknown; alert_fraction?: unknown; threshold?: unknown };
type PolicyReference = PolicyCondition & { scoring_result_id: string };
type HistoryJob = Pick<JobSummary, "kind" | "spec">;

/** 설정한 비율은 입력한 자릿수를 보존하고, 계산된 비율은 1% 미만도 0%로 보이지 않게 줄인다. */
function percent(value: number, format: Intl.NumberFormatOptions = { maximumSignificantDigits: 6 }): string {
  return `${(value * 100).toLocaleString("ko-KR", format)}%`;
}

/** 산정 Dataset 이름은 권한 범위의 조회 값만 사용한다. */
export function policySourceName(source?: Pick<ReusablePolicy["source"],"dataset_name">|null):string {
  return source?.dataset_name || "산정 분석";
}

/** 판정 기준의 설정값. 상위 비율은 목표이며 동점이 있으면 실제 검토 비율과 다르다. */
export function policyConditionLabel(policy: PolicyCondition): string {
  if (policy.mode === "quantile" && typeof policy.alert_fraction === "number")
    return `상위 ${percent(policy.alert_fraction)} 기준`;
  if (policy.mode === "fixed" && typeof policy.threshold === "number")
    return `고정 임계값 ${policy.threshold.toLocaleString("ko-KR", { maximumSignificantDigits: 8 })}`;
  return typeof policy.mode === "string" ? policyModeLabel(policy.mode) : "조건 미확인";
}

/** 판정 기준·평가 작업을 구별하는 조건. 조건이 없는 종류의 작업은 null이다.
 *
 *  평가가 쓴 기준은 조회한 판본에서 읽으며 조회 중이면 null이다.
 */
export function jobConditionLabel(job: HistoryJob,
  policies: Readonly<Record<string, PolicyReference | "error">>): string | null {
  if (job.kind === "ml_policy") return policyConditionLabel(job.spec);
  if (job.kind !== "ml_evaluate") return null;
  const id = job.spec.policy_revision_id;
  if (typeof id !== "string") return "판정 기준 없음";
  const policy = policies[id];
  if (!policy) return null;
  return policy === "error" ? `판정 기준 ${id.slice(0, 8)}`
    : appliedPolicyLabel(policy, job.spec.scoring_result_id);
}

/** 다른 점수에서 만든 기준이면 그 비율이 적용한 점수의 비율로 읽히지 않도록 함께 표시한다. */
export function appliedPolicyLabel(policy: PolicyReference, scoringId: unknown): string {
  return policyConditionLabel(policy) + (policy.scoring_result_id === scoringId ? "" : " (다른 점수에서 산정)");
}

/** 모델의 평가를 구별하는 데이터와 판정 기준. */
export function modelEvaluationLabel(
  evaluation: Pick<ModelEvaluation, "dataset_name" | "policy" | "scoring_result_id" | "label_coverage">): string {
  return [evaluation.dataset_name,
    evaluation.policy ? appliedPolicyLabel(evaluation.policy, evaluation.scoring_result_id) : "판정 기준 없음",
    evaluation.label_coverage === "none" ? "레이블 없음" : ""].filter(Boolean).join(" · ");
}

/** 정밀도·재현율. 값이 없으면 0으로 보이지 않도록 레이블 없음·평가하지 않음을 구별한 문구를 돌려준다. */
export function policyMetrics(evaluation: Pick<EvaluationRevision, "label_coverage" | "decision_metrics"> | null,
  scoring: Pick<ScoringResult, "label_column">): string | { precision: string; recall: string } {
  if (evaluation ? evaluation.label_coverage === "none" : !scoring.label_column) return "레이블 없음";
  if (!evaluation) return "평가하지 않음";
  const ratio = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? percent(value, { maximumSignificantDigits: 4 }) : "미정의";
  return { precision: ratio(evaluation.decision_metrics.precision), recall: ratio(evaluation.decision_metrics.recall) };
}

/** 기준을 적용해 실제로 검토 대상이 된 건수와 비율. */
export function reviewedLabel(summary: Record<string, unknown>): string {
  const {score_count: total, alert_rate: rate } = summary;
  const reviewed=summary.predicted_positive ?? summary.predicted_anomalies;
  if (typeof reviewed !== "number") return "미정의";
  const count = `${reviewed.toLocaleString("ko-KR")}건`;
  return typeof total === "number" && typeof rate === "number"
    ? `${count} / ${total.toLocaleString("ko-KR")}건 (${percent(rate,
      rate < 0.01 ? { maximumSignificantDigits: 3 } : { maximumFractionDigits: 2 })})` : count;
}

/** 작업 명세가 직접 가리키는 모델 판본. */
export function jobModelId(job: Pick<JobSummary, "spec">): string | null {
  const id = job.spec.model_revision_id;
  return typeof id === "string" ? id : null;
}

/** 이력이 가리키는 불변 판본을 한 번씩만 조회한다. 조회 중인 판본은 결과에 없다. */
function useRevisions<T>(path: string, ids: ReadonlyArray<string | null>): Record<string, T | "error"> {
  const [revisions, setRevisions] = useState<Record<string, T | "error">>({});
  const missing = [...new Set(ids)].filter((id): id is string => id !== null && !(id in revisions)).sort().join(",");
  useEffect(() => {
    if (!missing) return;
    let active = true;
    void Promise.all(missing.split(",").map(async id => [id,
      await request<T>(`${path}/${encodeURIComponent(id)}`).catch(() => "error" as const),
    ] as const)).then(entries => {
      if (active) setRevisions(previous => ({ ...previous, ...Object.fromEntries(entries) }));
    });
    return () => { active = false; };
  }, [missing]);
  return revisions;
}

/** 평가 작업이 쓴 판정 기준. */
export function useEvaluationPolicies(jobs: readonly HistoryJob[]) {
  return useRevisions<DecisionPolicyRevision>("/api/ml/policies", jobs.map(job =>
    job.kind === "ml_evaluate" && typeof job.spec.policy_revision_id === "string" ? job.spec.policy_revision_id : null));
}

/** 이력에 나온 모델의 이름. 조회 중에는 null을 돌려준다. */
export function useModelNames(ids: ReadonlyArray<string | null>): (id: string | null) => string | null {
  const models = useRevisions<ModelRevision>("/api/ml/models", ids);
  return id => {
    const model = id === null ? undefined : models[id];
    return !model ? null : model === "error" ? "모델 확인 불가" : modelDisplayName(model);
  };
}


/** 이력 목록의 오래된 Dataset도 실제 권한 범위에서 이름을 조회한다. */
export function useDatasetNames(ids: ReadonlyArray<string | null>): (id: string | null) => string | null {
  const datasets = useRevisions<Dataset>("/api/datasets", ids);
  return id => {
    const dataset = id === null ? undefined : datasets[id];
    return !dataset ? null : dataset === "error" ? "데이터 이름 조회 불가" : dataset.name;
  };
}
