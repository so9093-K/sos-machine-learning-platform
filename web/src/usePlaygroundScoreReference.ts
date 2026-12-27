import { useState } from "react";
import { modelTrainingHistogram, verifiedScoreHistogram } from "./score-distribution";
import type { ModelRevision } from "./types";
import type { ObservationExperiment } from "./playground-input-contract";

type Histogram = NonNullable<ReturnType<typeof verifiedScoreHistogram>>;
export type ScoreReferenceData = {
  kind: "training" | "analysis";
  label: string;
  name?: string;
  histogram: Histogram | null;
  range: { min: number; max: number } | null;
};
const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
function range(summary: Record<string,unknown>, count: unknown) {
  return finite(count) && count > 0 && finite(summary.score_min) && finite(summary.score_max) && summary.score_min <= summary.score_max
    ? {min:summary.score_min,max:summary.score_max} : null;
}
function training(model: ModelRevision): ScoreReferenceData | null {
  if (model.creation_evidence_visible === false) return null;
  const summary = model.training_score_summary;
  const histogram = modelTrainingHistogram(model), bounds = range(summary,summary.score_count);
  return histogram || bounds ? {kind:"training",label:"학습 점수",histogram,range:bounds} : null;
}

/** 분석자가 접근할 수 있는 동일 모델 분석의 실제 집계만 사용한다. 신규 계산·모델 공개는 하지 않는다. */
export function usePlaygroundScoreReference(model:ModelRevision, origin?:ObservationExperiment|null) {
  const source = origin && "scoringResultId" in origin ? origin : null;
  const key = source ? model.id+":"+source.scoringResultId : "";
  const [choice,setChoice] = useState<{key:string;kind:ScoreReferenceData["kind"]}|null>(null);
  const result = source?.scoreReference;
  let analysis: ScoreReferenceData | null = null;
  if (source && result?.id===source.scoringResultId && result.model_revision_id===model.id) {
    const histogram=verifiedScoreHistogram(result.score_summary,result.row_count);
    const bounds=range(result.score_summary,result.row_count);
    if (histogram||bounds) analysis={kind:"analysis",label:"분석 점수",name:source.sourceName??"선택 분석",histogram,range:bounds};
  }
  const options = [analysis,training(model)].filter((data):data is ScoreReferenceData=>Boolean(data));
  const selected = choice?.key===key?options.find(item=>item.kind===choice.kind):undefined;
  return {
    data:selected??options[0]??null, options,
    select:(kind:ScoreReferenceData["kind"])=>setChoice({key,kind}),
  };
}
export type PlaygroundScoreReference=ReturnType<typeof usePlaygroundScoreReference>;
