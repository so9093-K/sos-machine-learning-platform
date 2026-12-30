/** 같은 데이터 판본의 저장 관측을 모델별 결과와 선택 기준으로 비교한다. */
import { useEffect,useRef,useState } from "react";
import { formatError,request } from "./api";
import { useModelNames } from "./analysis-history";
import { formatObservedAt,formatRecordedAt } from "./display-format";
import { featureLabel,formatFeatureValue,modelFeatureContext,type FeaturePresentationContext } from "./feature-presentation";
import { useModelRevision } from "./ModelInputPreparation";
import { SourceObservation } from "./SourceObservation";
import { scoreText } from "./ScoreDistribution";
import type { ScoringResult } from "./types";
import type { components } from "./api.generated";
import "./scoring-comparison.css";

type ComparisonPage = components["schemas"]["ScoringComparisonPageOut"];
type Comparison = components["schemas"]["ScoringComparisonOut"];
type ComparisonFilter="different"|"all"|"both"|"left"|"right"|"neither";
const count=(n:number)=>n.toLocaleString("ko-KR");

function linkedColumn(result:ScoringResult):string|null{
  const identity=result.score_summary.observation_identity as Record<string,unknown>|undefined;
  return identity?.kind==="opaque_uuid4"&&identity.dataset_id===result.dataset_id&&identity.dataset_version===result.dataset_version&&
    identity.validated_rows===result.row_count&&typeof identity.source_column==="string"?identity.source_column:null;
}

type Input=components["schemas"]["ScoringComparisonInputOut"];
type Pair=components["schemas"]["ScoringComparisonRowOut"];

function inputValue(name:string,value:string|number|null,presentation:FeaturePresentationContext|undefined){
  return typeof value==="number"?formatFeatureValue(name,value,5,presentation):value??"결측";
}
function observationTitle(input:Input, result:ScoringResult, presentation:FeaturePresentationContext|undefined,classification:boolean){
  if(classification){
    const url=Object.values(input.features).find(value=>typeof value==="string");
    if(typeof url==="string")return url;
  }
  if(input.observed_at)return formatObservedAt(input.observed_at,result.score_summary.observation_time_kind);
  if(input.observation_group!=null)return (result.score_summary.observation_group_label??"그룹")+" · "+input.observation_group;
  return Object.entries(input.features).slice(0,2).map(([key,value])=>featureLabel(key,presentation)+" "+inputValue(key,value,presentation)).join(" · ")||"원본 관측";
}
function ComparisonObservation({item,result,candidate,leftPresentation,rightPresentation,classification,onOpenDataset}:{
  item:Pair;result:ScoringResult;candidate:ScoringResult;leftPresentation:FeaturePresentationContext|undefined;rightPresentation:FeaturePresentationContext|undefined;classification:boolean;onOpenDataset?:(datasetId:string)=>void;
}){
  const left=item.left_input,right=item.right_input;
  const title=observationTitle(left,result,leftPresentation,classification);
  const detail=(input:Input,model:ScoringResult,presentation:FeaturePresentationContext|undefined)=><section>
    <h5>{model.id===result.id?"현재 모델 입력":"비교 모델 입력"}</h5>
    {input.observed_at&&<span>{formatObservedAt(input.observed_at,model.score_summary.observation_time_kind)}</span>}
    {input.observation_group!=null&&<span>{model.score_summary.observation_group_label??"그룹"} · {input.observation_group}</span>}
    <dl>{Object.entries(input.features).map(([key,value])=><div key={key}><dt title={key}>{featureLabel(key,presentation)}</dt><dd>{inputValue(key,value,presentation)}</dd></div>)}</dl>
  </section>;
  return <details className="scoring-compare-input">
    <summary title={title}>{title}</summary>
    <small title={item.observation_id}>관측 ID · {item.observation_id.slice(0,8)}…</small>
    {detail(left,result,leftPresentation)}
    {detail(right,candidate,rightPresentation)}
    <SourceObservation result={result} candidate={{row_index:item.left_row_index,observation_id:item.observation_id,
      features:{...left.features,...right.features},observed_at:left.observed_at}} onOpenDataset={onOpenDataset}/>
  </details>;
}

export function ScoringComparison({result,onOpenResult,onTryObservation,classNames,onOpenDataset}:{
  result:ScoringResult;onOpenResult:(id:string)=>void;
  onTryObservation?:(result:ScoringResult,rowIndex:number)=>void;
  classNames?:readonly string[];onOpenDataset?:(datasetId:string)=>void;
}){
  const classification=result.score_direction==="higher_is_more_positive";
  const [opened,setOpened]=useState(false);
  const [candidates,setCandidates]=useState<ComparisonPage|null>(null);
  const [candidateError,setCandidateError]=useState("");
  const [candidateRetry,setCandidateRetry]=useState(0);
  const [candidateBusy,setCandidateBusy]=useState(false);
  const [candidateId,setCandidateId]=useState("");
  const [topInput,setTopInput]=useState("");
  const [topCount,setTopCount]=useState<number|null>(null);
  const [selection,setSelection]=useState<ComparisonFilter>("different");
  const [pageState,setPageState]=useState<{path:string;value:Comparison}|null>(null);
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const [retry,setRetry]=useState(0);
  const requestGeneration=useRef(0);
  const candidateGeneration=useRef(0);
  const base=`/api/ml/scoring/results/${encodeURIComponent(result.id)}`;
  const items=candidates?.items??[];
  const names=useModelNames([result.model_revision_id,...items.map(item=>item.model_revision_id)]);
  const name=(item:ScoringResult)=>names(item.model_revision_id)??item.model_revision_id.slice(0,8);
  const candidate=items.find(item=>item.id===candidateId);
  const leftModel=useModelRevision(result.model_revision_id);
  const rightModel=useModelRevision(candidate?.model_revision_id??"");
  const leftPresentation=modelFeatureContext(leftModel.model),rightPresentation=modelFeatureContext(rightModel.model);
  const linked=Boolean(candidate&&linkedColumn(result)&&linkedColumn(result)===linkedColumn(candidate));
  useEffect(()=>{
    if(!opened)return;
    let active=true;const generation=++candidateGeneration.current;setCandidates(null);setCandidateError("");setCandidateBusy(false);
    void request<ComparisonPage>(base+"/comparisons").then(value=>{if(active&&generation===candidateGeneration.current)setCandidates(value);})
      .catch(cause=>{if(active&&generation===candidateGeneration.current)setCandidateError(formatError(cause));});
    return()=>{active=false;++candidateGeneration.current;};
  },[base,opened,candidateRetry]);
  async function moreCandidates(){
    if(candidateBusy||!candidates?.next_cursor)return;
    const generation=candidateGeneration.current;
    setCandidateBusy(true);
    try{
      const next=await request<ComparisonPage>(base+"/comparisons?cursor="+encodeURIComponent(candidates.next_cursor));
      if(generation===candidateGeneration.current)setCandidates(previous=>previous?.next_cursor===candidates.next_cursor?{...next,items:[...previous.items,...next.items]}:previous);
    }catch(cause){if(generation===candidateGeneration.current)setCandidateError(formatError(cause));}finally{if(generation===candidateGeneration.current)setCandidateBusy(false);}
  }
  const path=linked&&(classification||topCount!=null)?
    base+"/compare-observations?"+new URLSearchParams({other_result_id:candidateId,selection,...(classification?{}:{top_count:String(topCount)})}):"";
  // 후보·상위 건수·선택 집합이 바뀌면 이전 응답을 새 비교 화면에 노출하지 않는다.
  const page=pageState?.path===path?pageState.value:null;
  useEffect(()=>{
    let active=true;++requestGeneration.current;setPageState(null);setError("");setBusy(Boolean(path));
    if(path)void request<Comparison>(path).then(value=>{
      if(value.left_result_id!==result.id||value.right_result_id!==candidateId)throw new Error("비교 분석 결과가 일치하지 않습니다.");
      if(active)setPageState({path,value});
    })
      .catch(cause=>{if(active)setError(formatError(cause));}).finally(()=>{if(active)setBusy(false);});
    return()=>{active=false;};
  },[path,retry,result.id,candidateId]);
  async function more(){
    if(!page?.next_cursor||busy)return;
    const generation=requestGeneration.current;
    setBusy(true);
    try{
      const next=await request<Comparison>(path+"&cursor="+encodeURIComponent(page.next_cursor));
      if(generation===requestGeneration.current&&next.left_result_id===result.id&&next.right_result_id===candidateId)
        setPageState(previous=>previous?.path===path&&previous.value.next_cursor===page.next_cursor?
          {path,value:{...next,items:[...previous.value.items,...next.items]}}:previous);
    }catch(cause){if(generation===requestGeneration.current)setError(formatError(cause));}finally{if(generation===requestGeneration.current)setBusy(false);}
  }
  const chooseCandidate=(id:string)=>{setCandidateId(id);setTopCount(null);setTopInput("");setSelection("different");};
  const selectedText=classification?(classNames?.[1]??"대상 클래스"):"상위 순위";
  const otherText=classification?(classNames?.[0]??"기타 클래스"):"선택 범위 밖";
  const filters:{key:ComparisonFilter;label:string;value?:number}[]=[
    {key:"different",label:"서로 다른 선택",value:page?page.left_only+page.right_only:undefined},
    {key:"both",label:"공통 선택",value:page?.both},
    {key:"left",label:"현재 모델만",value:page?.left_only},
    {key:"right",label:"비교 모델만",value:page?.right_only},
    {key:"neither",label:"공통 제외",value:page?.neither},
    {key:"all",label:"전체 연결 관측",value:page?.matched_count},
  ];
  return <details className="scoring-comparison" onToggle={event=>setOpened(event.currentTarget.open)}>
    <summary>동일 데이터 모델 비교</summary>
    {opened&&<section className="scoring-comparison-body">
      <h4>모델 결과 비교</h4>
      <p className="muted">같은 데이터 판본과 분석 구간의 저장 결과를 비교합니다.</p>
      {candidateError&&<p role="alert">{candidateError} <button type="button" className="ghost" onClick={()=>setCandidateRetry(n=>n+1)}>다시 조회</button></p>}
      {!candidates&&!candidateError&&<p role="status">비교 결과 조회 중</p>}
      {candidates&&items.length===0&&<p>비교 가능한 다른 분석 결과 없음</p>}
      {items.length>0&&<>
        <label>비교 모델·분석
          <select value={candidateId} onChange={event=>chooseCandidate(event.target.value)}>
            <option value="">비교 분석 선택</option>
            {items.map(item=><option key={item.id} value={item.id}>{name(item)} · {formatRecordedAt(item.created_at)}</option>)}
          </select>
        </label>
        {candidates?.next_cursor&&<button type="button" className="ghost" disabled={candidateBusy} onClick={()=>void moreCandidates()}>비교 분석 추가 조회</button>}
      </>}
      {candidate&&<>
        <div className="table-scroll"><table><thead><tr><th>기준</th><th>현재 · {name(result)}</th><th>비교 · {name(candidate)}</th></tr></thead>
          <tbody><tr><th>분석 관측 수</th><td>{count(result.row_count)}</td><td>{count(candidate.row_count)}</td></tr>
          {classification&&<><tr><th>모델 기준</th><td>{scoreText(result.score_summary.threshold??NaN)}</td><td>{scoreText(candidate.score_summary.threshold??NaN)}</td></tr>
          <tr><th>{selectedText}</th><td>{typeof result.score_summary.predicted_positive==="number"?count(result.score_summary.predicted_positive):"—"}</td><td>{typeof candidate.score_summary.predicted_positive==="number"?count(candidate.score_summary.predicted_positive):"—"}</td></tr></>}
          {result.label_column&&classification&&<tr><th>정밀도 / 재현율</th>{[result,candidate].map(item=><td key={item.id}>
            {[item.score_summary.precision,item.score_summary.recall].map(value=>typeof value==="number"?value.toLocaleString("ko-KR",{style:"percent",maximumFractionDigits:2}):"—").join(" / ")}
          </td>)}</tr>}
          <tr><th>분석 상세</th><td>현재 분석</td><td><button type="button" className="ghost" onClick={()=>onOpenResult(candidate.id)}>비교 분석 →</button></td></tr></tbody>
        </table></div>
        {!linked&&<p className="muted">관측별 비교에는 두 분석에서 동일한 원본 관측 ID가 선택되어야 합니다.</p>}
        {linked&&!classification&&<form className="form-row" onSubmit={event=>{event.preventDefault();const n=Number(topInput);if(Number.isInteger(n)&&n>=1&&n<=result.row_count)setTopCount(n);}}>
          <label>모델별 상위 건수<input type="number" min={1} max={result.row_count} step={1} required value={topInput} onChange={event=>setTopInput(event.target.value)}/></label>
          <button type="submit" className="secondary">비교</button>
        </form>}
        {busy&&!page&&<p role="status">연결 관측 조회 중</p>}
        {error&&<p role="alert">{error} <button type="button" className="ghost" onClick={()=>setRetry(n=>n+1)}>다시 조회</button></p>}
        {page&&<>
          <div className="scoring-compare-counts"><strong>{count(page.matched_count)}건 연결</strong>
            {(page.unmatched_left>0||page.unmatched_right>0)&&<span>현재 미연결 {count(page.unmatched_left)}건 · 비교 미연결 {count(page.unmatched_right)}건</span>}
            {page.mode==="rank_count"&&<span>각 모델 상위 {count(page.top_count??0)}건 · 점수 동점은 기존 결과 행 순서</span>}
            {page.left_boundary&&page.right_boundary&&<span>경계 점수: 현재 {scoreText(page.left_boundary.score)} · 비교 {scoreText(page.right_boundary.score)}
              {page.left_boundary.split_tie||page.right_boundary.split_tie?" · 동점 관측의 일부 포함":""}</span>}
          </div>
          <div className="scoring-compare-filters">{filters.map(filter=><button type="button" className="secondary" key={filter.key}
            aria-pressed={selection===filter.key} onClick={()=>setSelection(filter.key)}>{filter.label} · {count(filter.value??0)}</button>)}</div>
          <div className="table-scroll scoring-compare-rows"><table><thead><tr><th>관측값</th><th>현재 모델</th><th>비교 모델</th>{result.label_column&&<th>레이블</th>}</tr></thead>
            <tbody>{page.items.map(item=><tr key={item.observation_id}><td><ComparisonObservation item={item} result={result} candidate={candidate} leftPresentation={leftPresentation} rightPresentation={rightPresentation} classification={classification} onOpenDataset={onOpenDataset}/></td>
              <td><strong>{classification?(item.left_selected?selectedText:otherText):`#${count(item.left_rank)}`}</strong> · {scoreText(item.left_score)}
                {onTryObservation&&<button type="button" className="ghost" onClick={()=>onTryObservation(result,item.left_row_index)}>Playground →</button>}</td>
              <td><strong>{classification?(item.right_selected?selectedText:otherText):`#${count(item.right_rank)}`}</strong> · {scoreText(item.right_score)}
                {onTryObservation&&<button type="button" className="ghost" onClick={()=>onTryObservation(candidate,item.right_row_index)}>Playground →</button>}</td>
              {result.label_column&&<td>{item.label==null?"—":classification?(classNames?.[item.label]??String(item.label)):String(item.label)}</td>}
            </tr>)}</tbody></table></div>
          {!page.items.length&&<p>선택 조건의 관측값 없음</p>}
          {page.next_cursor&&<button type="button" className="ghost" disabled={busy} onClick={()=>void more()}>관측 추가 조회</button>}
        </>}
      </>}
    </section>}
  </details>;
}
