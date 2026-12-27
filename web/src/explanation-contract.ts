/** 저장된 설명의 대상과 SHAP 출력 계약. UI와 Job 전송에 의존하지 않는다. */
import type { ExplanationResult, Job, ModelRevision } from "./types";
import type { components } from "./api.generated";

type ExplanationMethod = components["schemas"]["ExplanationMethod"];
export const SHAP_METHOD: ExplanationMethod = "permutation_shap_median_v1";
export const MEDIAN_REPLACEMENT_METHOD: ExplanationMethod = "median_reference_feature_replacement";
export type ShapContribution = { feature: string; shap_value: number; actual_value: number | null;
  reference_median: number; missing_imputed: boolean };

const numeric = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** 동일한 불변 설명 출력을 조사 화면과 Playground가 같은 기준으로 읽는다. */
export function readShapContributionData(result: ExplanationResult) {
  const output = result.output;
  if (!output || typeof output !== "object") return null;
  const values = Array.isArray(output.feature_contributions) ? output.feature_contributions as ShapContribution[] : [];
  const baseline = output.baseline_score, score = output.score;
  const reconstructed = output.reconstructed_score, residual = output.additivity_residual;
  const valid = values.length > 0 && values.every(item => item &&
    typeof item.feature === "string" && item.feature.length > 0 &&
    numeric(item.shap_value) && numeric(item.reference_median) &&
    (item.actual_value === null || numeric(item.actual_value)));
  const sum = valid ? values.reduce((total, item) => total + item.shap_value, 0) : NaN;
  const tolerance = 1e-7;
  if (!(output.method === SHAP_METHOD && output.additive_attribution === true &&
    typeof output.model_output === "string" && output.model_output.length > 0 &&
    output.baseline_row_count === 1 && valid &&
    numeric(baseline) && numeric(score) && numeric(reconstructed) && numeric(residual) &&
    Math.abs(baseline + sum - score) <= tolerance &&
    Math.abs(reconstructed - score) <= tolerance &&
    Math.abs(residual - (score - reconstructed)) <= tolerance)) return null;
  return { values, baseline, score, sum, reconstructed, residual };
}
export type ShapContributionData = NonNullable<ReturnType<typeof readShapContributionData>>;

/** 설명 결과의 외부 출처와 실제 계산 입력 출처가 정확히 하나로 일치해야 한다. */
export function explanationSourceMatches(result: ExplanationResult): boolean {
  if (!result.output || typeof result.output !== "object") return false;
  const scoringId = result.scoring_result_id ?? null;
  const playgroundId = result.playground_job_id ?? null;
  const row = result.row_index ?? null;
  if ((scoringId === null) === (playgroundId === null)) return false;
  if (scoringId !== null) {
    return row !== null && result.output.scoring_result_id === scoringId &&
      result.output.row_index === row && result.output.playground_job_id == null;
  }
  return row === null && result.output.playground_job_id === playgroundId &&
    result.output.scoring_result_id == null && result.output.row_index == null;
}

export type ExplanationSource =
  | { scoring_result_id: string; row_index: number; playground_job_id?: never }
  | { playground_job_id: string; scoring_result_id?: never; row_index?: never };

export type ShapTarget = {
  source: ExplanationSource;
  modelRevisionId: string;
  scoreScale?: string;
  score: number;
  features: Record<string, number | null>;
};

/** SHAP 설명은 선택한 모델 판본에 기록된 척도를 사용한다. */
export function modelScoreScale(model: ModelRevision): string | undefined {
  const output = model.runtime.output;
  return output && typeof output === "object" && "score_scale" in output &&
    typeof output.score_scale === "string" ? output.score_scale : undefined;
}

export function explanationJobMatches(job: Pick<Job, "kind" | "spec">, source: ExplanationSource): boolean {
  return job.kind === "ml_explain" && job.spec.method === SHAP_METHOD &&
    (job.spec.scoring_result_id ?? null) === (source.scoring_result_id ?? null) &&
    (job.spec.row_index ?? null) === (source.row_index ?? null) &&
    (job.spec.playground_job_id ?? null) === (source.playground_job_id ?? null);
}

/** 같은 출력이더라도 다른 관측이나 입력 실험의 결과를 현재 특성에 연결하지 않는다. */
export function shapDataForTarget(result: ExplanationResult, job: Job, target: ShapTarget): ShapContributionData | null {
  const source = target.source;
  if (result.id !== job.result?.explanation_result_id || result.job_id !== job.id ||
      result.method !== SHAP_METHOD || !explanationSourceMatches(result) ||
      result.model_revision_id !== target.modelRevisionId ||
      result.output.model_revision_id !== target.modelRevisionId ||
      (target.scoreScale !== undefined && result.output.model_output !== target.scoreScale) ||
      (result.scoring_result_id ?? null) !== (source.scoring_result_id ?? null) ||
      (result.row_index ?? null) !== (source.row_index ?? null) ||
      (result.playground_job_id ?? null) !== (source.playground_job_id ?? null)) return null;
  const parsed = readShapContributionData(result);
  if (!parsed || !Number.isFinite(target.score) || Math.abs(parsed.score - target.score) > 1e-10 + 1e-9 * Math.abs(target.score) ||
      parsed.values.length !== Object.keys(target.features).length ||
      new Set(parsed.values.map(item => item.feature)).size !== parsed.values.length ||
      parsed.values.some(item => !Object.hasOwn(target.features, item.feature) ||
        target.features[item.feature] !== item.actual_value)) return null;
  return parsed;
}
