import type { FeaturePresentationContext } from "./feature-presentation";
import type { ReactNode } from "react";
import { ScoreDistribution, scoreText } from "./ScoreDistribution";
import { histogramBinOfScore } from "./score-distribution";
import type { FeatureValues } from "./ObservationFeatureComparison";
import { PlaygroundFeatureProfile } from "./PlaygroundFeatureProfile";
import { useShapExplanation } from "./useShapExplanation";
import { modelScoreScale } from "./explanation-contract";
import type { Experiment } from "./playground-input-contract";
import type { PlaygroundScoreReference } from "./usePlaygroundScoreReference";
import type { Job, ModelRevision } from "./types";
import "./playground-result.css";

export const formatPlaygroundScore = scoreText;
const signed = (value:number)=>(value>0?"+":value<0?"−":"")+scoreText(Math.abs(value));
const percent = (value:number)=>{
  const rounded=(value*100).toLocaleString("ko-KR",{maximumSignificantDigits:value<0.01?2:3});
  return value<1 && rounded==="100" ? "<100%" : rounded+"%";
};
function ScoreRange({ min,max,current,comparison,label }: {min:number;max:number;current?:number;comparison?:number;label:string}) {
  const position=(n:number)=>max>min?Math.max(2,Math.min(98,2+96*(n-min)/(max-min))):n<min?2:n>max?98:50;
  return <div className="pgr-range">
    <div className="pgr-range-track" role="img" aria-label={`${label} 최소 ${scoreText(min)}, 최대 ${scoreText(max)}`+
      (current!==undefined?", 현재 "+scoreText(current):"")+(comparison!==undefined?", 비교 "+scoreText(comparison):"")}>
      <span className="pgr-range-domain"/>
      {comparison!==undefined&&<i className="pgr-range-marker compare" style={{left:position(comparison)+"%"}}/>}
      {current!==undefined&&<i className="pgr-range-marker current" style={{left:position(current)+"%"}}/>}
    </div>
    <div className="pgr-range-axis"><span>{scoreText(min)}</span><span>{label} 범위</span><span>{scoreText(max)}</span></div>
  </div>;
}

function ScoreReference({ reference, run, comparison, editing=false }: {reference:PlaygroundScoreReference;run?:Experiment;comparison?:Experiment;editing?:boolean}) {
  const {data,options}=reference;
  const histogram=data?.histogram;
  const bounds=data?.range;
  const within=run&&bounds ? run.score>bounds.max?`${data!.label} 최대 초과`:
    run.score<bounds.min?`${data!.label} 최소 미만`:null : null;
  const controls=<>
    {options.length>1&&<div className="pgr-distribution-choice" role="group" aria-label="점수 분포 선택">
      {options.map(item=><button type="button" key={item.kind} className="ghost" aria-pressed={data?.kind===item.kind}
        onClick={()=>reference.select(item.kind)}>{item.kind==="analysis"?"분석 데이터":"학습 데이터"}</button>)}
    </div>}
    {data?.name&&<p className="pgr-reference-source" title={data.name}>{data.name}</p>}
  </>;
  if (!histogram) return <div className="pgr-reference">
    {controls}
    {bounds ? <><ScoreRange min={bounds.min} max={bounds.max} label={data!.label}
      current={run?.score} comparison={comparison?.score}/>{within&&<p className="pgr-outside">{within}</p>}</>
      : <div className="pgr-no-reference">분석 관측값 선택 · 점수 분포 비교</div>}
  </div>;
  const markers=[
    ...(run?[{label:editing?"최근 계산 점수":"현재 점수",shortLabel:editing?"최근 계산":"현재",score:run.score}]:[]),
    ...(comparison?[{label:"기준 점수",shortLabel:"기준",score:comparison.score,kind:"comparison" as const}]:[]),
  ];
  const total=histogram.counts.reduce((a,b)=>a+b,0);
  const bin=run?histogramBinOfScore(histogram.edges,run.score):-1;
  const below=bin>=0 ? histogram.counts.slice(0,bin).reduce((a,b)=>a+b,0)
    : run&&run.score>histogram.edges[histogram.edges.length-1]?total:0;
  const inBin=bin>=0?histogram.counts[bin]:0;
  const above=total-below-inBin;
  const groups=[{label:"낮은 점수 구간",count:below,className:"lower"},
    {label:editing?"최근 계산 구간":"현재 구간",count:inBin,className:"current"},{label:"높은 점수 구간",count:above,className:"higher"}];
  return <div className="pgr-reference">
    {controls}
    <ScoreDistribution histogram={histogram} label={data!.label+" 분포"} compact directMarkers={markers.length>0}
      showCurrentContext={false} showLegend={false} markers={markers}/>
    {run&&<div className="pgr-bin-summary">
      {bin>=0&&<details className="pgr-bin-details">
        <summary><span>{editing?"최근 계산":"현재"} 구간 이상</span>
          <strong title={(inBin+above).toLocaleString("ko-KR")+" / "+total.toLocaleString("ko-KR")+"건"}>{percent((inBin+above)/total)}</strong>
          <span className="pgr-bin-count">{(inBin+above).toLocaleString("ko-KR")}건</span>
        </summary>
        <div className="pgr-bin-groups">{groups.map(group=><div key={group.className} className={group.className} title={group.className==="current"&&bin>=0?scoreText(histogram.edges[bin])+"–"+scoreText(histogram.edges[bin+1]):undefined}>
          <span>{group.label}</span><strong>{group.count.toLocaleString("ko-KR")}건</strong>
        </div>)}</div>
      </details>}
      {bin<0 && <p className="pgr-outside">{within??data!.label+" 구간 밖"}</p>}
    </div>}
  </div>;
}

export function PlaygroundEmptyResult({model,presentation,scoreReference,busy=false,actions,draftFeatures,draftChanges,onEdit,comparison,compareControl,interests,activeInterest,onInterestFocus}: {
  model:ModelRevision;presentation?: FeaturePresentationContext;scoreReference:PlaygroundScoreReference;busy?:boolean;actions?:ReactNode;
  draftFeatures?:FeatureValues;draftChanges?:readonly string[];onEdit?:(feature?:string)=>void;
  comparison?:Experiment;compareControl?:ReactNode;
  interests:readonly string[];activeInterest?:string;onInterestFocus:(name:string)=>void;
}) {
  return <section className="pgr-result" aria-label="모델 점수와 입력 미리보기">
    <div className="pgr-score-card">
      <div className="pgr-score-title"><h2>이상 점수</h2>{actions}</div>
      <div className="pgr-await-row">
        <span className="pgr-await" role="status">{busy?"계산 중":"계산 대기"}</span>
        {comparison && <span className="pgr-await-reference">기준 · {comparison.label} <strong>{formatPlaygroundScore(comparison.score)}</strong></span>}
      </div>
      <ScoreReference reference={scoreReference} comparison={comparison}/>
      {compareControl&&<div className="pgr-compare-control">{compareControl}</div>}
    </div>
    {draftFeatures&&<div className="pgr-feature-context pgr-draft-context">
      <div className="pgr-feature-heading"><h2>특성 프로필</h2><small className="pgr-draft-label">현재 입력</small></div>
      <PlaygroundFeatureProfile model={model} presentation={presentation} values={draftFeatures} interests={interests} activeInterest={activeInterest} onInterestFocus={onInterestFocus}
        currentLabel="현재 입력" comparisonValues={comparison?.features} draftChanges={draftChanges} onEdit={onEdit}/>
    </div>}
  </section>;
}

/** 실제 계산한 점수, 학습 구간 및 관측 특성을 한 결과 문맥으로 연결한다. */
export function PlaygroundResult({model,presentation,scoreReference,run,comparison,editing,onEdit,explanationSource,canRun=false,canCancel=false,
  onExplain,explainDisabled=false,compareControl,actions,draftFeatures,draftChanges,interests,activeInterest,onInterestFocus}:{
  model:ModelRevision;presentation?: FeaturePresentationContext;scoreReference:PlaygroundScoreReference;run:Experiment;comparison?:Experiment;
  editing:boolean;onEdit:(feature?:string)=>void;explanationSource?:Job;canRun?:boolean;canCancel?:boolean;
  onExplain?:()=>void;explainDisabled?:boolean;compareControl?:ReactNode;actions?:ReactNode;
  draftFeatures?:FeatureValues;draftChanges?:readonly string[];
  interests:readonly string[];activeInterest?:string;onInterestFocus:(name:string)=>void;
}) {
  const explanation=useShapExplanation(explanationSource ? {
    source: { playground_job_id: explanationSource.id }, modelRevisionId:model.id,scoreScale:modelScoreScale(model),score:run.score,features:run.features,
  } : null,{canRun,canCancel,autoStart:Boolean(explanationSource)});
  const delta=comparison?run.score-comparison.score:null;
  const previewing=editing&&Boolean(draftFeatures);
  const featureComparison=previewing?(comparison?.features??run.features):comparison?.features;
  return <section className="pgr-result" aria-label="모델 점수와 관측 특성">
    <div className="pgr-score-card">
      <div className="pgr-score-title"><h2>이상 점수</h2>{actions}</div>
      <div className={"pgr-score-top"+(comparison?" comparing":"")}><div className="pgr-score-header" aria-live="polite">
        {(comparison||editing)&&<span>{editing?"최근 계산":"현재"}</span>}
        <strong className="pgr-score-value" title={String(run.score)}>{formatPlaygroundScore(run.score)}</strong>
        {editing&&<small title={run.inputLabel??run.label}>{run.label}{run.inputLabel&&run.inputLabel!==run.label?" · "+run.inputLabel:""}</small>}
        {editing&&<span className="pgr-stale" role="status">새 입력 편집 중</span>}
      </div>
      {comparison&&<div className="pgr-score-comparison">
        <div><span>기준 점수</span><strong title={comparison.label}>{formatPlaygroundScore(comparison.score)}</strong></div>
        <div><span>점수 변화</span><strong className={delta!>0?"positive":delta!<0?"negative":""}>{signed(delta!)}</strong></div>
      </div>}</div>
      <ScoreReference reference={scoreReference} run={run} comparison={comparison} editing={editing}/>
      {compareControl&&<div className="pgr-compare-control">{compareControl}</div>}
    </div>
    <div className={"pgr-feature-context"+(previewing?" pgr-draft-context":"")}>
      <div className="pgr-feature-heading">
        <div><h2>특성 프로필</h2>
          {previewing&&<small className="pgr-draft-label">현재 입력 편집 중</small>}</div>
        {!editing&&canRun&&onExplain&&!explanationSource&&<button type="button" className="secondary" disabled={explainDisabled} onClick={onExplain}>기여도 계산</button>}
      </div>
      {(explanation.running||explanation.resultLoading)&&!explanation.error&&<div className="pgr-explain-status" role="status">
        <span>{previewing?"최근 계산의 기여도 확인 중":explanation.loading?"기여도 준비 중":explanation.resultLoading?"기여도 조회 중":"점수 기여도 계산 중"}</span>
        {explanation.canCancel&&<button type="button" className="ghost" disabled={explanation.cancelling||explanation.cancelRequested}
          onClick={()=>void explanation.cancel()}>{explanation.cancelRequested?"취소 요청됨":"계산 취소"}</button>}
      </div>}
      {(explanation.error||explanation.cancelled)&&<div className="pgr-explain-status" role={explanation.error?"alert":"status"}>
        <span>{previewing?"최근 계산 · ":""}{explanation.error||"기여도 계산 취소 완료"}</span>
        {!editing&&explanation.canRetry&&<button type="button" className="secondary" onClick={explanation.retry}>{explanation.retryLabel}</button>}
      </div>}
      <PlaygroundFeatureProfile model={model} presentation={presentation}
        values={previewing?draftFeatures!:run.features}
        interests={interests} activeInterest={activeInterest} onInterestFocus={onInterestFocus}
        comparisonValues={featureComparison}
        currentLabel={previewing?"현재 입력":"현재"}
        comparisonLabel={previewing&&!comparison?"최근 계산":"기준"}
        draftChanges={previewing?draftChanges:undefined}
        attribution={previewing?null:explanation.result?.data} onEdit={onEdit}/>
    </div>
  </section>;
}
