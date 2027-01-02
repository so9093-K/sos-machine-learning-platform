/** 문자열 입력과 실제 이진 분류 출력. 공통 ModelExperience에서 모델·입력 출처를 관리한다. */
import {useEffect, useRef, useState} from "react";
import {ArrowRight, Play, RotateCcw} from "lucide-react";
import {formatError, request, submitJob} from "./api";
import {cancelJob, isTerminalJobStatus, latestJobSnapshot, pollJob} from "./job-client";
import {ScoringTimeline} from "./ScoringTimeline";
import {scoredObservationInput,sourceLabel} from "./playground-input-contract";
import {servesModel} from "./ModelApiUsage";
import {ClassificationScore} from "./ClassificationScore";
import {scoreText} from "./ScoreDistribution";
import {addressParts} from "./address-parts";
import {AddressText} from "./AddressText";
import type {ModelLabPlaygroundProps} from "./ModelLabPlayground";
import type {Job, Prediction} from "./types";
import "./classification-workbench.css";

type Contribution = {scale:string;baseline:number;positive_total:number;negative_total:number;terms:{term:string;contribution:number}[];other_total:number;
 /** 입력 글자별 기여도. 글자별 계산을 저장하지 않은 작업과 긴 입력에는 없다. */
 characters?:number[]};
type Run = {input:string; requested:string; score:number; predicted:number; observedLabel?:number; contribution?:Contribution};
function contribution(value:unknown):Contribution|undefined {
 if(!value||typeof value!=="object"||!("scale" in value)||value.scale!=="log_odds"||!("terms" in value)||!Array.isArray(value.terms))return undefined;
 return value as Contribution;
}

export function ClassificationPlayground({model, canRun, canCancel, canInfer, endpoint, selection, sourcePicker,
  onBackToAnalysis, onAnalyze, onBusyChange, onLatestRun,onSelectInput,onActiveOrigin}:ModelLabPlaygroundProps) {
  const name = model.features[0];
  const source = selection.input;
  const initial = source?.fields[name] ?? "";
  useEffect(()=>{onActiveOrigin?.(source??null);},[source,onActiveOrigin]);
  const classification = model.runtime.classification;
  const threshold = classification?.threshold ?? NaN;
  const labels = classification?.labels ?? [];
  const [input,setInput]=useState(initial);
  const [run,setRun]=useState<Run|null>(null);
  const [job,setJob]=useState<Job|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const abort=useRef<AbortController|null>(null);
  const [prior,setPrior]=useState<Run|null>(null);
  const [pinned,setPinned]=useState<Run|null>(null);
  const comparison=pinned??prior;
  const lastComputed=useRef<Run|null>(null);
  const appliedSelection=useRef("");
  useEffect(()=>{
    abort.current?.abort(); abort.current=null;
    setInput(initial); setError("");setJob(null);setBusy(false);onBusyChange(false);
    const saved = source?.originalScore != null && source.predictedClass!=null ? {
      input:initial, requested:initial, score:source.originalScore,predicted:source.predictedClass,
      observedLabel:source.observedLabel,contribution:"job" in source?contribution(source.job.result?.classification_contributions):undefined}:null;
    // 같은 선택으로 Effect가 다시 실행돼도 현재 결과를 이전 결과로 옮기지 않는다.
    const key=model.id+":"+selection.id;
    if (saved&&appliedSelection.current!==key) {setPrior(lastComputed.current);lastComputed.current=saved;}
    appliedSelection.current=key;
    setRun(saved);
    onLatestRun(saved?{modelRevisionId:model.id,features:{[name]:saved.input},score:saved.score}:null);
    return ()=>{abort.current?.abort();};
  },[selection.id,model.id]);
  const ready=Boolean(classification && labels.length===2);
  const changed=run!==null && input!==run.requested;
  async function execute(online=false) {
    if (!ready || !canRun || busy || abort.current || !input.trim()) return;
    const control=new AbortController();abort.current=control;
    setBusy(true);onBusyChange(true);setError("");setJob(null);
    try {
      const submitted=input;
      let score:unknown,predicted:unknown,snapshot=submitted,explained:Contribution|undefined;
      if(online && endpoint) {
        const response=await request<Prediction>("/api/serving/endpoints/"+encodeURIComponent(endpoint.id)+"/predict",
          {method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({expected_model_revision_id:model.id,inputs:[{[name]:input}]}),signal:control.signal});
        if(response.model_revision_id!==model.id)throw new Error("선택한 모델과 계산 결과가 일치하지 않습니다.");
        score=response.outputs[0]?.positive_score;predicted=response.outputs[0]?.predicted_class;
        const normalized=response.normalized_inputs?.[0]?.[name];
        if(typeof normalized!=="string")throw new Error("모델 입력 정보를 확인하지 못했습니다.");
        snapshot=normalized;
      } else {
        let current=await submitJob<Job>("/api/ml/playground/jobs",{model_revision_id:model.id,features:{[name]:input}});
        if(control.signal.aborted)return;
        setJob(current);
        if(!isTerminalJobStatus(current.status))current=await pollJob(current.id,{signal:control.signal,intervalMs:700,
          onSnapshot:next=>{setJob(previous=>latestJobSnapshot(previous,next));setError("");},
          onReadError:cause=>{setError("작업 상태 조회 오류 · 재조회 중 · "+formatError(cause));return true;}});
        if(current.status!=="Succeeded")throw new Error(current.error??"분류 작업이 완료되지 않았습니다.");
        score=current.result?.positive_score;predicted=current.result?.predicted_class;explained=contribution(current.result?.classification_contributions);
        const values=current.spec.features as Record<string,unknown>|undefined;
        if(typeof values?.[name]!=="string" || current.spec.model_revision_id!==model.id)throw new Error("모델 입력 정보를 확인하지 못했습니다.");
        snapshot=values[name];
      }
      if(control.signal.aborted)return;
      if(typeof score!=="number" || !Number.isFinite(score) || score<0 || score>1 || (predicted!==0&&predicted!==1))throw new Error("모델의 분류 결과를 확인하지 못했습니다.");
      const next={input:snapshot,requested:submitted,score,predicted,contribution:explained,
        observedLabel:snapshot===initial?source?.observedLabel:undefined};
      // 같은 주소를 다시 분석한 결과는 이전 입력과의 비교로 표시하지 않는다.
      if(lastComputed.current?.input!==snapshot)setPrior(lastComputed.current);
      lastComputed.current=next;setRun(next);
      onLatestRun({modelRevisionId:model.id,features:{[name]:snapshot},score});
    }catch(cause){if(!control.signal.aborted)setError(formatError(cause));}
    finally{if(abort.current===control){abort.current=null;setBusy(false);onBusyChange(false);}}
  }
  const parts=run?addressParts(run.input):null;
  // 비교 중인 두 주소의 색 농도를 같은 기준으로 표시한다.
  const impactScale=Math.max(0,...[run,comparison].flatMap(item=>item?.contribution?.characters?.map(Math.abs)??[]));
  const address=(item:Run)=><AddressText value={item.input} characters={item.contribution?.characters} scale={impactScale}/>;
  const legend=impactScale>0&&<div className="address-impact-legend"><span><i className="raises"/>{labels[1]} 점수 증가 요인</span><span><i/>감소 요인</span></div>;
  const maxContribution=run?.contribution?Math.max(0,...run.contribution.terms.map(term=>Math.abs(term.contribution))):0;
  const datasetId=source&&"scoreReference" in source?source.scoreReference.dataset_id:source&&"datasetId" in source?source.datasetId:undefined;
  return <><div className="classification-workbench">
    <section className="classification-input">
      <header><h3>URL 입력</h3><button type="button" className="ghost" disabled={busy||input===initial} onClick={()=>setInput(initial)}><RotateCcw size={14}/> 복원</button></header>
      {sourcePicker(busy,source?sourceLabel(source):"직접 입력",source?"observation":"manual")}
      {source&&<div className="classification-source">{sourceLabel(source)}</div>}
      <label className="classification-url-label">URL
        <textarea rows={4} value={input} onChange={e=>setInput(e.target.value)} spellCheck={false} autoCapitalize="none" disabled={busy} placeholder="https://example.org/path"/>
      </label>
      <p className="muted">HTTP(S) 주소 · 호스트 및 경로 분석</p>
      <div className="classification-actions">
        <button type="button" disabled={!ready||!input.trim()||busy} onClick={()=>void execute()}><Play size={14}/> {busy?"분석 중":"분석"}</button>
        {canInfer&&servesModel(endpoint,model.id)&&<button type="button" className="secondary" disabled={busy||!input.trim()} onClick={()=>void execute(true)}>온라인 추론</button>}
        {busy&&job&&canCancel&&!isTerminalJobStatus(job.status)&&<button type="button" className="secondary" disabled={job.cancel_requested} onClick={()=>void cancelJob(job.id).then(next=>setJob(previous=>latestJobSnapshot(previous,next))).catch(e=>setError(formatError(e)))}>{job.cancel_requested?"취소 요청됨":"취소"}</button>}
      </div>
      {error&&<p role="alert" className="notice-blocked">{error}</p>}
    </section>
    <section className="classification-output" aria-live="polite">
      <header><h3>예측 결과</h3><button type="button" className="ghost" onClick={()=>onAnalyze(datasetId)}>데이터 분석 <ArrowRight size={14}/></button></header>
      {!ready&&<p role="status">모델 분류 계약을 확인할 수 없습니다.</p>}
      {ready&&!run&&<p className="muted">URL 입력 후 분류 결과와 점수 표시</p>}
      {run&&ready&&<>
        <div className="classification-primary">
          <span>예측 클래스</span><strong>{labels[run.predicted]}</strong>
          <small>{changed?"이전 입력 결과":"모델 기준"}{run.observedLabel!=null?" · 관측 레이블 "+labels[run.observedLabel]:""}</small>
        </div>
        <ClassificationScore score={run.score} threshold={threshold} target={labels[1]} prior={comparison?.score} priorLabel={pinned?"비교 기준":"이전"}/>
        {comparison&&<section className="classification-comparison" aria-label="입력과 결과 비교">
          <h4>입력 비교</h4>
          <div className="classification-comparison-row"><span>{pinned?"비교 기준":"이전"}</span><strong>{labels[comparison.predicted]} · {scoreText(comparison.score)}</strong><p>{address(comparison)}</p></div>
          <div className="classification-comparison-row"><span>현재</span><strong>{labels[run.predicted]} · {scoreText(run.score)}</strong><p>{address(run)}</p></div>
          {legend}
          <div className="classification-reference"><span>점수 변화</span><strong title={String(run.score-comparison.score)}>{run.score>comparison.score?"+":""}{scoreText(run.score-comparison.score)}</strong></div>
        </section>}
        <div className="pg-actions"><button type="button" className="secondary" disabled={busy||pinned===run} onClick={()=>setPinned(run)}>비교 기준 지정</button>
          {pinned&&<button type="button" className="ghost" disabled={busy} onClick={()=>setPinned(null)}>비교 기준 해제</button>}</div>
        {!comparison&&<div className="classification-source"><span>{run.input!==run.requested?"모델 입력":"분석 입력"}</span><p>{address(run)}</p>{legend}</div>}
        {parts&&<div className="classification-parts">{[["실제 도메인",parts.domain],["도메인 앞",parts.before||"없음"],["경로",parts.path==="/"?"없음":parts.path]].map(([label,text])=>
          <div className="classification-reference" key={label}><span>{label}</span><strong>{text}</strong></div>)}</div>}
        {run.contribution&&<details className="classification-attribution"><summary>문자열 패턴 기여도</summary>
          <p className="muted">선형 출력(log-odds)의 증가·감소 방향</p>
          {run.contribution.terms.map(term=><div key={term.term} className="classification-contribution">
            <code>{term.term}</code><div aria-hidden="true"><i className={term.contribution<0?"negative":"positive"}
              style={{width:(maxContribution?Math.abs(term.contribution)/maxContribution*50:0)+"%"}}/></div>
            <strong>{term.contribution>0?"+":""}{term.contribution.toFixed(3)}</strong>
          </div>)}
          <div className="classification-reference"><span>나머지 패턴 합계</span><strong>{run.contribution.other_total.toFixed(3)}</strong></div>
        </details>}
        <details className="score-meaning"><summary>클래스 점수 정보</summary><p>모델의 분류 점수 · 실제 피해 확률과 별개 · 모델 기준 이상은 {labels[1]} 분류</p></details>
      </>}
      {source&&"scoreReference" in source&&<button type="button" className="secondary" onClick={()=>onBackToAnalysis(source.scoreReference.id,source.rowIndex)}>원본 분석 →</button>}
    </section>
  </div>
  {source&&"scoreReference" in source&&(source.observedAt||source.scoreReference.score_summary.observation_group_column)&&
    <section className="playground-observation-time" aria-label="원본 관측의 시간 문맥">
      <ScoringTimeline key={source.scoreReference.id} result={source.scoreReference} classification classNames={labels}
        selectedRow={source.rowIndex} selectedTime={source.observedAt} selectedGroup={source.observationGroup} followObservationGroup
        initialWindow="around" disabled={busy} selectLabel="관측 입력 적용" onSelectObservation={row=>{
          const value=scoredObservationInput(model,source.scoreReference,row,source.sourceName);
          if(!value)return "모델 입력과 관측값을 확인해 주세요.";
          onSelectInput(value);
        }}/>
    </section>}
  </>;
}
