import {useFocusedObservation} from "./useFocusedObservation";
import {observationContextLabel} from "./observation-context";
import {useCallback,useEffect,useRef,useState} from "react";
import {formatError,request} from "./api";
import {useModelRevision} from "./ModelInputPreparation";
import {scoreHistogram} from "./score-distribution";
import {ScoreDistribution,scoreText} from "./ScoreDistribution";
import {ClassificationScore} from "./ClassificationScore";
import {ScoringComparison} from "./ScoringComparison";
import {SourceObservation} from "./SourceObservation";
import {ScoringTimeline} from "./ScoringTimeline";
import type {ScoringObservations,ScoringResult} from "./types";
import type {MLResourceKind} from "./PlatformNavigation";
import "./classification-workbench.css";

type Row=ScoringObservations["items"][number];
type ClassFilter={predicted?:0|1;observed?:0|1};
const num=(v:unknown)=>typeof v==="number"?v.toLocaleString("ko-KR"):"—";
const percent=(v:unknown)=>typeof v==="number"?v.toLocaleString("ko-KR",{style:"percent",maximumSignificantDigits:4}):"—";
const score=(value:number|null|undefined)=>typeof value==="number"?scoreText(value):"—";

export function ClassificationResults({result,initialObservationRow,canRun,onTryObservation,onOpenDataset,onSetPolicy,onOpenResource,onTryComparisonObservation}:{
 result:ScoringResult;initialObservationRow?:number;canRun:boolean;canCancel:boolean;showHeading?:boolean;
 onOpenResource:(kind:MLResourceKind,id:string)=>void;
 onTryComparisonObservation?:(result:ScoringResult,rowIndex:number)=>void;
 onTryObservation?:(rowIndex:number)=>void;onOpenDataset?:(id:string)=>void;onSetPolicy?:(fraction?:number)=>void;
}){
 const {model,error:modelError,retry:retryModel}=useModelRevision(result.model_revision_id);
 const labels=model?.runtime.classification?.labels;
 const [filter,setFilter]=useState<ClassFilter>({});
 const [pageCursors,setPageCursors]=useState<Array<string|null>>([null]);
 const [pageState,setPageState]=useState<{path:string;page:ScoringObservations}|null>(null);
 const [error,setError]=useState("");
 const [loading,setLoading]=useState(true);
 const [selectedRow,setSelected]=useState<Row|null>(null);
 const [query,setQuery]=useState("");
 const [search,setSearch]=useState("");
 const [contextVisited,setContextVisited]=useState(false);
 const [contextQuery,setContextQuery]=useState("");
 const [contextVersion,setContextVersion]=useState(0);
 const applyContext=useCallback((query:string)=>{setContextQuery(query);setPageCursors([null]);},[]);
 const [retry,setRetry]=useState(0);
 const inspector=useRef<HTMLElement>(null);
 const list=useRef<HTMLDivElement>(null);
 const labeled=Boolean(result.label_column);
 const cursor=pageCursors.at(-1);
 const params=new URLSearchParams(contextQuery);
 params.set("limit","25");
 if(search)params.set("search",search);
 if(filter.predicted!==undefined)params.set("predicted_class",String(filter.predicted));
 if(labeled&&filter.observed!==undefined)params.set("observed_label",String(filter.observed));
 if(cursor)params.set("cursor",cursor);
 const path="/api/ml/scoring/results/"+encodeURIComponent(result.id)+"/observations?"+params;
 const page=pageState?.path===path?pageState.page:null;
 const focus=useFocusedObservation(result.id,initialObservationRow);
 const selected=focus.active?focus.row:page?selectedRow:null;

 useEffect(()=>{
   let alive=true;setPageState(null);setSelected(null);setError("");setLoading(true);
   void request<ScoringObservations>(path).then(value=>{
     if(value.result_id!==result.id)throw new Error("관측값과 분석 결과가 일치하지 않습니다.");
     if(alive){setPageState({path,page:value});setSelected(value.items[0]??null);if(list.current)list.current.scrollTop=0;}
   }).catch(e=>{if(alive)setError(formatError(e));}).finally(()=>{if(alive)setLoading(false);});
   return()=>{alive=false;};
 },[path,retry,result.id]);

 function chooseFilter(next:ClassFilter){
   focus.dismiss();setFilter(next);setPageCursors([null]);
 }
 function filterMatches(next:ClassFilter){return filter.predicted===next.predicted&&filter.observed===next.observed;}
 function chooseRow(row:Row){
   focus.dismiss();setSelected(row);
   if(window.matchMedia("(max-width: 900px)").matches) requestAnimationFrame(()=>{
     inspector.current?.focus({preventScroll:true});
     inspector.current?.scrollIntoView({block:"nearest",behavior:"auto"});
   });
 }
 const threshold=result.score_summary.threshold;
 const hist=scoreHistogram(result.score_summary,result.row_count);
 const label=(v:number|null|undefined)=>v===0||v===1?labels?.[v]??"클래스 "+v:"—";
 const text=(row:Row)=>model?.features.map(key=>String(row.features[key]??"")).join(" · ")??Object.values(row.features).join(" · ");
 const summary=result.score_summary;
 const classItems=[
   {title:label(0),count:summary.predicted_negative,filter:{predicted:0} as ClassFilter},
   {title:label(1),count:summary.predicted_positive,filter:{predicted:1} as ClassFilter},
 ];
 const cells=[
   {title:label(0)+" 판정",count:summary.true_negatives,filter:{predicted:0,observed:0} as ClassFilter},
   {title:"오탐",count:summary.false_positives,filter:{predicted:1,observed:0} as ClassFilter},
   {title:"미탐",count:summary.false_negatives,filter:{predicted:0,observed:1} as ClassFilter},
   {title:"정탐",count:summary.true_positives,filter:{predicted:1,observed:1} as ClassFilter},
 ];
 const activeScope=filterMatches({})?"전체 관측":classItems.find(item=>filterMatches(item.filter))?.title??cells.find(item=>filterMatches(item.filter))?.title??"선택한 조건";
 return <section className="panel classification-results">
   <header className="panel-head">
     <div><h3>분류 결과</h3><p>{num(result.row_count)}개 전체 관측값 · 모델 기준</p></div>
     {canRun&&onSetPolicy&&<button type="button" className="secondary" onClick={()=>onSetPolicy()}>판정 기준</button>}
   </header>
   {modelError&&<p role="alert">{modelError} <button type="button" className="ghost" onClick={retryModel}>다시 조회</button></p>}
   <div className="classification-summary">
     <div>
       <div className="classification-counts" role="group" aria-label="예측 클래스별 관측 조회">
         {classItems.map(item=><button key={item.title} className="secondary classification-count" type="button"
           aria-pressed={filterMatches(item.filter)} onClick={()=>chooseFilter(item.filter)}><span>{item.title}</span><strong>{num(item.count)}건</strong></button>)}
       </div>
       {hist&&<ScoreDistribution histogram={hist} label="대상 클래스 점수 분포" axisLabel="클래스 점수"
         markers={[...(typeof threshold==="number"&&threshold<=1?[{label:"모델 기준",score:threshold,kind:"threshold" as const}]:[]),
           ...(selected?.positive_score!=null?[{label:"선택 관측",score:selected.positive_score}]:[])]}/>}
       {typeof threshold==="number"&&threshold>1&&<p className="muted">모델 기준: 1 초과</p>}
     </div>
     {labeled&&<section className="classification-outcomes">
       <h4>관측 레이블과 예측 비교</h4>
       <table aria-label="모델 기준의 분류 결과 행렬">
         <thead><tr><th scope="col">관측 ＼ 예측</th><th scope="col">{label(0)}</th><th scope="col">{label(1)}</th></tr></thead>
         <tbody>{[0,1].map(observed=><tr key={observed}><th scope="row">{label(observed)}</th>
           {cells.slice(observed*2,observed*2+2).map(cell=><td key={cell.title}>
             <button className="secondary classification-count" type="button" aria-pressed={filterMatches(cell.filter)}
               onClick={()=>chooseFilter(cell.filter)}><span>{cell.title}</span><strong>{num(cell.count)}건</strong></button>
           </td>)}
         </tr>)}</tbody>
       </table>
       <div className="classification-metrics">
         <div><span>정밀도</span><strong>{percent(summary.precision)}</strong></div>
         <div><span>재현율</span><strong>{percent(summary.recall)}</strong></div>
         <div><span>Average Precision</span><strong>{score(typeof result.ranking_metrics?.average_precision==="number"?result.ranking_metrics.average_precision:null)}</strong></div>
         <div><span>ROC-AUC</span><strong>{score(typeof result.ranking_metrics?.roc_auc==="number"?result.ranking_metrics.roc_auc:null)}</strong></div>
       </div>
     </section>}
   </div>
   {(result.score_summary.observation_time_column||result.score_summary.observation_group_column)&&<details className="scoring-timeline-disclosure" onToggle={event=>{if(event.currentTarget.open)setContextVisited(true);}}>
     <summary>관측 문맥 탐색</summary>{contextVisited&&<ScoringTimeline key={contextVersion} result={result} classification classNames={labels}
       selectedRow={selected?.row_index} selectedTime={selected?.observed_at} onContextFilter={applyContext}
       onSelectObservation={canRun&&onTryObservation?row=>onTryObservation(row.row_index):undefined} selectLabel="Playground →"/>}
   </details>}
   <section className="classification-explorer" aria-label="분류 관측 탐색">
     <div className="classification-explorer-heading">
       <div><h4>관측 탐색</h4><p className="muted">조회 범위: <strong>{activeScope}</strong>{search?" · "+search:""}{contextQuery?" · 선택 기간·그룹":""}</p></div>
       {(!filterMatches({})||search||contextQuery)&&<button type="button" className="ghost" onClick={()=>{setQuery("");setSearch("");chooseFilter({});setContextQuery("");setContextVersion(n=>n+1);}}>전체 관측</button>}
     </div>
     <form className="form-row" onSubmit={e=>{e.preventDefault();focus.dismiss();setSearch(query.trim());setPageCursors([null]);}}>
       <label>URL 검색 <input value={query} onChange={e=>setQuery(e.target.value)} placeholder="호스트 또는 경로" maxLength={256}/></label>
       <button type="submit" className="secondary">검색</button>
     </form>
     <div className="classification-explorer-grid">
       <div>
         {error&&<p role="alert">{error} <button type="button" className="ghost" onClick={()=>setRetry(n=>n+1)}>다시 조회</button></p>}
         <div className="classification-list" ref={list} aria-label="조회한 관측값">
           {(page?.items??[]).map(row=><button className="classification-row secondary" type="button" key={row.row_index}
             onClick={()=>chooseRow(row)} aria-pressed={selected?.row_index===row.row_index}>
             <span>{text(row)}</span>
             <span className="classification-row-classes"><span>예측 {label(row.predicted_class)}</span>
               {labeled&&row.label!=null&&<span>관측 {label(row.label)}</span>}</span>
             <strong title={String(row.positive_score??"")}>{score(row.positive_score)}</strong>
           </button>)}
         </div>
         {page&&page.items.length===0&&<p className="muted">조건에 맞는 관측값 없음</p>}
         {loading&&!error&&<p role="status">관측값 조회 중</p>}
         {page&&<div className="classification-pagination">
           <button type="button" className="secondary" disabled={loading||pageCursors.length===1}
             onClick={()=>{focus.dismiss();setPageCursors(previous=>previous.slice(0,-1));}}>이전</button>
           <span>{pageCursors.length}페이지 · {num(page.items.length)}건</span>
           <button type="button" className="secondary" disabled={loading||!page.next_cursor}
             onClick={()=>{focus.dismiss();if(page?.next_cursor)setPageCursors(previous=>[...previous,page.next_cursor!]);}}>다음</button>
         </div>}
       </div>
       <aside className="classification-inspector" ref={inspector} tabIndex={-1} aria-label="선택 관측 상세">
         <h4>관측 상세</h4>
         {focus.active&&<div className="pg-actions"><span className="muted">원본 분석 · 선택 관측 #{initialObservationRow}</span><button className="ghost" type="button" onClick={focus.dismiss}>목록 관측</button></div>}
         {focus.loading&&<p role="status">선택 관측 조회 중</p>}{focus.error&&<p role="alert">{focus.error} <button type="button" className="ghost" onClick={focus.retry}>다시 조회</button></p>}
         {selected ? <>
           <p className="classification-selected-url">{text(selected)}</p>
           {(selected.observed_at||result.score_summary.observation_group_column)&&<p className="muted">{observationContextLabel(selected,result.score_summary)}</p>}
           <div className="classification-reference"><span>예측 클래스</span><strong>{label(selected.predicted_class)}</strong></div>
           {selected.label!=null&&<div className="classification-reference"><span>관측 레이블</span><strong>{label(selected.label)}</strong></div>}
           {typeof selected.positive_score==="number"&&<ClassificationScore target={label(1)} score={selected.positive_score} threshold={threshold??NaN}/>}
           {canRun&&onTryObservation&&<button type="button" onClick={()=>onTryObservation(selected.row_index)}>Playground →</button>}
           <SourceObservation result={result} candidate={selected} onOpenDataset={onOpenDataset}/>
         </> : <p className="muted">관측값 선택</p>}
       </aside>
     </div>
   </section>
   <ScoringComparison result={result} onOpenResult={id=>onOpenResource("scoring",id)} classNames={labels} onOpenDataset={onOpenDataset}
     onTryObservation={canRun?onTryComparisonObservation:undefined}/>
 </section>;
}
