/** 분석 이력을 시각·ID가 아니라 무엇으로 계산했는지로 구별한다.
 *
 *  조건은 제출할 때 고정된 작업 명세에서만 읽는다. 결과 지표를 추정하지 않는다.
 */
import { useEffect, useState } from "react";
import { request } from "./api";
import { algorithmLabel, modelVersionLabel, policyModeLabel } from "./display-format";
import { isTopicCompatible } from "./ModelLabTaxonomy";
import type { AnalysisTopic, JobSummary, ModelRevision } from "./types";

type PolicyCondition = { mode?: unknown; alert_fraction?: unknown; threshold?: unknown };
type HistoryJob = Pick<JobSummary, "kind" | "spec" | "result">;

/** 설정한 비율은 입력한 자릿수를 보존하고, 계산된 비율은 1% 미만도 0%로 보이지 않게 줄인다. */
function percent(value: number, format: Intl.NumberFormatOptions = { maximumSignificantDigits: 6 }): string {
  return `${(value * 100).toLocaleString("ko-KR", format)}%`;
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
 *  평가가 쓴 기준은 조회한 기준 작업에서 찾는다. 다른 점수에서 만든 기준이면 그 비율이 이 점수의
 *  비율로 읽히지 않도록 함께 표시한다.
 */
export function jobConditionLabel(job: HistoryJob, policyJobs: readonly HistoryJob[]): string | null {
  if (job.kind === "ml_policy") return policyConditionLabel(job.spec);
  if (job.kind !== "ml_evaluate") return null;
  const id = job.spec.policy_revision_id;
  if (typeof id !== "string") return "판정 기준 없음";
  const policy = policyJobs.find(item => item.result?.policy_revision_id === id);
  if (!policy) return `판정 기준 ${id.slice(0, 8)}`;
  return policyConditionLabel(policy.spec) +
    (policy.spec.scoring_result_id === job.spec.scoring_result_id ? "" : " (다른 점수에서 산정)");
}

/** 기준을 적용해 실제로 검토 대상이 된 건수와 비율. */
export function reviewedLabel(summary: Record<string, unknown>): string {
  const { predicted_anomalies: reviewed, score_count: total, alert_rate: rate } = summary;
  if (typeof reviewed !== "number") return "미정의";
  const count = `${reviewed.toLocaleString("ko-KR")}건`;
  return typeof total === "number" && typeof rate === "number"
    ? `${count} / ${total.toLocaleString("ko-KR")}건 (${percent(rate,
      rate < 0.01 ? { maximumSignificantDigits: 3 } : { maximumFractionDigits: 2 })})` : count;
}

/** 모델에는 별도 이름이 없으므로 입력·출력 계약이 맞는 분석 주제와 버전으로 부른다. */
export function modelDisplayName(model: ModelRevision, topics: readonly AnalysisTopic[] | null): string {
  const topic = topics?.find(item => isTopicCompatible(model, item));
  return `${topic?.name ?? algorithmLabel(model.algorithm)} · ${modelVersionLabel(model)}`;
}

/** 작업 명세가 직접 가리키는 모델 판본. */
export function jobModelId(job: Pick<JobSummary, "spec">): string | null {
  const id = job.spec.model_revision_id;
  return typeof id === "string" ? id : null;
}

/** 이력에 나온 모델의 이름을 판본마다 한 번만 조회한다. 조회 중에는 null을 돌려준다. */
export function useModelNames(ids: ReadonlyArray<string | null>,
  topics: readonly AnalysisTopic[] | null): (id: string | null) => string | null {
  const [models, setModels] = useState<Record<string, ModelRevision | "error">>({});
  const missing = [...new Set(ids)].filter((id): id is string => id !== null && !(id in models)).sort().join(",");
  useEffect(() => {
    if (!missing) return;
    let active = true;
    void Promise.all(missing.split(",").map(async id => [id,
      await request<ModelRevision>(`/api/ml/models/${encodeURIComponent(id)}`).catch(() => "error" as const),
    ] as const)).then(entries => {
      if (active) setModels(previous => ({ ...previous, ...Object.fromEntries(entries) }));
    });
    return () => { active = false; };
  }, [missing]);
  return id => {
    const model = id === null ? undefined : models[id];
    return !model ? null : model === "error" ? "모델 확인 불가" : modelDisplayName(model, topics);
  };
}
