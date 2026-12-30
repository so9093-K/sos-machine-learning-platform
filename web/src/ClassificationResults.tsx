import {useEffect,useRef,useState} from "react";
import {formatError,request} from "./api";
import {useModelRevision} from "./ModelInputPreparation";
import {scoreHistogram} from "./score-distribution";
import {ScoreDistribution} from "./ScoreDistribution";
import {useModelNames} from "./analysis-history";
import {SourceObservation} from "./SourceObservation";
import type {ScoringObservations,ScoringResult} from "./types";
import type {MLResourceKind} from "./PlatformNavigation";
import "./classification-workbench.css";
type Row=ScoringObservations["items"][number];
const num=(v:unknown)=>typeof v==="number"?v.toLocaleString("ko-KR"):"—";
const percent=(v:unknown)=>typeof v==="number"?v.toLocaleString("ko-KR",{style:"percent",maximumFractionDigits:2}):"—";
export function ClassificationResults({result,canRun,onTryObservation,onOpenDataset,onSetPolicy,onOpenResource}:{
 result:ScoringResult;canRun:boolean;canCancel:boolean;showHeading?:boolean;
 onOpenResource:(kind:MLResourceKind,id:string)=>void;
 onTryObservation?:(rowIndex:number)=>void;onOpenDataset?:(id:string)=>void;onSetPolicy?:(fraction?:number)=>void;
}){
 const {model,error:modelError,retry:retryModel}=useModelRevision(result.model_revision_id);
 const labels=model?.runtime.classification?.labels;
 const [page,setPage]=useState<ScoringObservations|null>(null);
 const [error,setError]=useState("");
 const [loading,setLoading]=useState(false);
 const generation=useRef(0);
 const [selected,setSelected]=useState<Row|null>(null);
 const [query,setQuery]=useState("");
 const [search,setSearch]=useState("");
 const [comparisons,setComparisons]=useState<ScoringResult[]>([]);
 const [comparisonError,setComparisonError]=useState("");
 const [retry,setRetry]=useState(0);
 const names=useModelNames([result.model_revision_id,...comparisons.map(item=>item.model_revision_id)]);
 useEffect(()=>{let alive=true;setComparisons([]);setComparisonError(""); void request<ScoringResult[]>("/api/ml/scoring/results/"+encodeURIComponent(result.id)+"/comparisons").then(items=>{if(alive)setComparisons(items);}).catch(e=>{if(alive)setComparisonError(formatError(e));});return()=>{alive=false;};},[result.id,retry]);
 const path="/api/ml/scoring/results/"+encodeURIComponent(result.id)+"/observations?limit=25"+(search?"&search="+encodeURIComponent(search):"");
 useEffect(()=>{let alive=true;++generation.current;setPage(null);setSelected(null);setError("");setLoading(false);
  void request<ScoringObservations>(path).then(value=>{if(alive)setPage(value);}).catch(e=>{if(alive)setError(formatError(e));});
  return()=>{alive=false;};},[result.id,search,retry]);
 async function more(){
  if(!page?.next_cursor||loading)return;
  const active= generation.current;setLoading(true);setError("");
  try{const next=await request<ScoringObservations>(path+"&cursor="+encodeURIComponent(page.next_cursor));
   if(active===generation.current&&next.result_id===result.id)setPage({...next,items:[...page.items,...next.items]});}
  catch(e){if(active===generation.current)setError(formatError(e));}finally{if(active===generation.current)setLoading(false);}
 }
 const rows=page?.items??[];
 const threshold=result.score_summary.threshold;
 const hist=scoreHistogram(result.score_summary,result.row_count);
 const count=result.score_summary.predicted_positive;
 const label=(v:number|null|undefined)=>v===0||v===1?labels?.[v]??String(v):"—";
 const text=(row:Row)=>model?.features.map(key=>String(row.features[key]??"")).join(" · ")??Object.values(row.features).join(" · ");
 return <section className="panel classification-results">
   <header className="panel-head"><div><h3>분류 결과</h3><p>{num(result.row_count)}개 관측값</p></div>
    {canRun&&onSetPolicy&&<button type="button" className="secondary" onClick={()=>onSetPolicy()}>판정 기준</button>}</header>
   {modelError&&<p role="alert">{modelError} <button type="button" className="ghost" onClick={retryModel}>다시 조회</button></p>}
   <div className="classification-reference"><span>{labels?.[0]??"클래스 0"}</span><strong>{num(result.score_summary.predicted_negative)}</strong></div>
   <div className="classification-reference"><span>{labels?.[1]??"클래스 1"}</span><strong>{num(count)}</strong></div>
   {hist&&<ScoreDistribution histogram={hist} label="대상 클래스 점수 분포" axisLabel="클래스 점수" markers={[...(typeof threshold==="number"?[{label:"모델 기준",score:threshold,kind:"threshold" as const}]:[]),...(selected?.positive_score!=null?[{label:"선택 관측",score:selected.positive_score}]:[])]}/>}
   {result.label_column&&<><div className="classification-reference"><span>정밀도 / 재현율</span><strong>{percent(result.score_summary.precision)} / {percent(result.score_summary.recall)}</strong></div><div className="classification-reference"><span>오탐 / 미탐</span><strong>{num(result.score_summary.false_positives)} / {num(result.score_summary.false_negatives)}</strong></div><div className="classification-reference"><span>Average Precision / ROC-AUC</span><strong>{num(result.ranking_metrics?.average_precision)} / {num(result.ranking_metrics?.roc_auc)}</strong></div></>}
   <form className="form-row" onSubmit={e=>{e.preventDefault();setSearch(query.trim());}}><label>전체 URL 검색 <input value={query} onChange={e=>setQuery(e.target.value)} placeholder="주소 또는 경로" maxLength={256}/></label><button type="submit" className="secondary">검색</button>{search&&<button type="button" className="ghost" onClick={()=>{setQuery("");setSearch("");}}>전체 목록</button>}</form>
   {error&&<p role="alert">{error} <button type="button" className="ghost" onClick={()=>setRetry(n=>n+1)}>다시 조회</button></p>}
   <div className="classification-list">
     {rows.map(row=><button className="classification-row secondary" type="button" key={row.row_index} onClick={()=>setSelected(row)} aria-pressed={selected?.row_index===row.row_index}>
       <span>{text(row)}</span><span>{label(row.predicted_class)}</span><strong>{row.positive_score?.toFixed(4)??"—"}</strong>
     </button>)}
   </div>
   {page&&rows.length===0&&<p className="muted">검색 결과 없음</p>}
   {!page&&!error&&<p role="status">관측값 조회 중</p>}
   {page?.next_cursor&&<button type="button" className="secondary" disabled={loading} onClick={()=>void more()}>관측값 추가 조회</button>}
   {comparisonError&&<p role="alert">분류 비교 · {comparisonError} <button type="button" className="ghost" onClick={()=>setRetry(n=>n+1)}>다시 조회</button></p>}
   {comparisons.length>0&&<section><h4>같은 데이터의 분류 비교</h4><p className="muted">같은 데이터 판본과 클래스·레이블 조건의 최근 분석. 각 모델의 실제 기준에서 비교합니다.</p><div className="table-scroll"><table><thead><tr><th>모델</th><th>검토 대상</th><th>정밀도</th><th>재현율</th></tr></thead><tbody>{[result,...comparisons].map(item=><tr key={item.id}><td><button type="button" className="ghost" onClick={()=>onOpenResource("scoring",item.id)}>{names(item.model_revision_id)??item.model_revision_id.slice(0,8)}</button></td><td>{num(item.score_summary.predicted_positive)}</td><td>{percent(item.score_summary.precision)}</td><td>{percent(item.score_summary.recall)}</td></tr>)}</tbody></table></div></section>}
   {selected&&<section className="classification-source"><h4>선택 관측</h4><p>{text(selected)}</p>
     <div className="classification-reference"><span>예측 클래스</span><strong>{label(selected.predicted_class)}</strong></div>
     {selected.label!=null&&<div className="classification-reference"><span>관측 레이블</span><strong>{label(selected.label)}</strong></div>}
     {canRun&&onTryObservation&&<button type="button" onClick={()=>onTryObservation(selected.row_index)}>Playground →</button>}
     <SourceObservation result={result} candidate={selected} onOpenDataset={onOpenDataset}/>
   </section>}
 </section>;
}
