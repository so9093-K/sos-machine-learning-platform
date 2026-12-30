/** 동일 분석 결과의 선택 관측과 비교 기준을 데이터·점수·원본 문맥에서 조사한다. */
import { Pin, X } from "lucide-react";
import { FeatureResultDetails } from "./FeatureResultDetails";
import type { MLResourceKind } from "./PlatformNavigation";
import type { ModelRevision, ScoringObservations, ScoringResult } from "./types";
import { ScoringFeatureExplanation } from "./ScoringFeatureExplanation";
import { modelScoreScale, SHAP_METHOD } from "./explanation-contract";
import { ObservationFeatureComparison } from "./ObservationFeatureComparison";
import { formatFeatureValue } from "./feature-presentation";
import { formatObservedAt } from "./display-format";
import { SourceObservation } from "./SourceObservation";
import { scoreText } from "./ScoreDistribution";

type Observation = ScoringObservations["items"][number];
export type RankedObservation = { observation: Observation; rank?: number };

export function ObservationInvestigation({
  candidate, result, model, modelError, modelRetry, canRun, canCancel, onOpenResource,
  scoreOrder, isDefaultObservation = false, onTryObservation, onOpenDataset, comparison, onPin, onClearPin,
}: {
  candidate: Observation; result: ScoringResult; model: ModelRevision|null; modelError:string; modelRetry:()=>void;
  onOpenDataset?: (datasetId: string)=>void;
  scoreOrder?: number; comparison?: RankedObservation|null;
  onPin:()=>void; onClearPin:()=>void;
  canRun: boolean; canCancel: boolean;
  onOpenResource: (kind: MLResourceKind, id: string) => void;
  isDefaultObservation?: boolean;
  onTryObservation?: (rowIndex: number) => void;
}) {
  if (typeof candidate.anomaly_score !== "number") return <p>이상 점수 관측값을 조회하지 못했습니다.</p>;
  const numericFeatures = Object.fromEntries(Object.entries(candidate.features).filter((entry): entry is [string, number|null] => typeof entry[1] !== "string"));
  const numericCandidate = {...candidate, anomaly_score:candidate.anomaly_score, features:numericFeatures};
  const sameReference=comparison?.observation.row_index===candidate.row_index;
  const prior=comparison&&!sameReference?comparison.observation:undefined;
  const delta=typeof prior?.anomaly_score === "number" ? candidate.anomaly_score-prior.anomaly_score:null;
  const missing=Object.values(candidate.features).filter(value=>value===null).length;
  const sameModel=model?.id===result.model_revision_id ? model : null;
  const comparisonValues=prior?Object.fromEntries(Object.entries(prior.features).filter((entry): entry is [string, number|null] => typeof entry[1] !== "string")):undefined;
  return <section className="observation-inspection" aria-label={isDefaultObservation?"기본 표시 관측값 분석":"선택한 관측값 분석"}>
    <div className="observation-title">
      <h5 id="observation-detail-heading" tabIndex={-1}>관측값 상세</h5>
      {scoreOrder!==undefined&&<span>#{scoreOrder.toLocaleString("ko-KR")} / {result.row_count.toLocaleString("ko-KR")} 순위</span>}
    </div>
    <div className="observation-metrics">
      <div className="observation-score-primary"><span>이상 점수</span>
        <strong title={String(candidate.anomaly_score)}>{scoreText(candidate.anomaly_score)}</strong></div>
      {prior && typeof prior.anomaly_score === "number" && delta !== null && <div className="observation-score-compare">
        <span>{comparison?.rank === undefined ? "기준 관측" : "기준 · #" + comparison.rank.toLocaleString("ko-KR")}</span>
        <strong title={String(prior.anomaly_score)}>{scoreText(prior.anomaly_score)}</strong>
        <span>점수 차이</span><strong className={delta!>0?"positive":delta!<0?"negative":""}>{delta!>0?"+":delta!<0?"−":""}{scoreText(Math.abs(delta!))}</strong>
      </div>}
    </div>
    <p className="observation-meta">
      {candidate.observed_at&&<span title={candidate.observed_at}>{formatObservedAt(candidate.observed_at, result.score_summary.observation_time_kind)}</span>}
      {candidate.observation_id&&<span title={candidate.observation_id}>관측 ID <strong>{candidate.observation_id.slice(0,8)}…</strong></span>}
      {result.score_summary.observation_group_column&&<span>{result.score_summary.observation_group_label??result.score_summary.observation_group_column} <strong>{candidate.observation_group??"결측"}</strong></span>}
      <span>결과 행 #{candidate.row_index.toLocaleString("ko-KR")}</span>
    </p>
    <div className="observation-actions">
      {onTryObservation&&canRun&&<button type="button" className="secondary" onClick={()=>onTryObservation(candidate.row_index)}>Playground →</button>}
      <button type="button" className="ghost" aria-pressed={sameReference} onClick={sameReference?onClearPin:onPin}>
        <Pin size={15} aria-hidden="true"/>{sameReference?"기준 관측 해제":prior?"비교 기준 변경":"비교 기준 지정"}
      </button>
      {prior&&<button type="button" className="ghost" onClick={onClearPin} aria-label="비교 해제"><X size={15} aria-hidden="true"/> 비교 해제</button>}
    </div>
    <SourceObservation result={result} candidate={candidate} onOpenDataset={onOpenDataset}/>
    <section className="observation-features" aria-label="관측된 입력 특성">
      {missing>0&&<p className="hint">결측 입력 {missing}개</p>}
      {!sameModel&&!modelError&&<p role="status">학습 기준 조회 중</p>}
      {modelError&&<div className="notice-blocked" role="alert"><p>학습 기준 조회 실패 · {modelError}</p>
        <button type="button" className="secondary" onClick={modelRetry}>다시 조회</button></div>}
      {sameModel ? sameModel.explanation_methods.includes(SHAP_METHOD) ?
        <ScoringFeatureExplanation candidate={numericCandidate} scoringResultId={result.id} modelRevisionId={result.model_revision_id} scoreScale={modelScoreScale(sameModel)}
          canRun={canRun} canCancel={canCancel} onOpenResource={onOpenResource}>
          {attribution=><ObservationFeatureComparison model={sameModel} values={numericFeatures}
            comparisonValues={comparisonValues} comparisonLabel="기준 관측" attribution={attribution}/>}
        </ScoringFeatureExplanation> : <><h5>관측 특성</h5><ObservationFeatureComparison model={sameModel} values={numericFeatures}
          comparisonValues={comparisonValues} comparisonLabel="기준 관측"/></> :
        <FeatureResultDetails summary={`관측 특성 · ${Object.keys(candidate.features).length}개`}
          columns={["관측값"]} rows={Object.entries(candidate.features).map(([name,value])=>({
            feature:name,values:[value===null?"결측값":typeof value==="string"?value:formatFeatureValue(name,value)]}))} />}
    </section>
  </section>;
}
