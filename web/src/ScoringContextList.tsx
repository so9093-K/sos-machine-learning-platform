import {useEffect,useState} from "react";
import {formatError,request} from "./api";
import {formatObservedAt,type ObservationTimeKind} from "./display-format";
import {scoreText} from "./ScoreDistribution";
import type {ScoringObservations} from "./types";

type Row=ScoringObservations["items"][number];
export type ContextGroup={value:string|null;count:number};
export function ContextGroupPicker({resultId,label,selected,onSelect}:{resultId:string;label:string;selected:Pick<ContextGroup,"value">|undefined;onSelect:(group:Pick<ContextGroup,"value">|undefined)=>void}){
  const [groups,setGroups]=useState<ContextGroup[]>([]);
  const [input,setInput]=useState("");
  const [search,setSearch]=useState("");
  const [hasMore,setHasMore]=useState(false);
  const [error,setError]=useState("");
  const [retry,setRetry]=useState(0);
  useEffect(()=>{
    let active=true;setError("");
    const query=new URLSearchParams();if(search)query.set("search",search);
    void request<{items:ContextGroup[];has_more:boolean}>(`/api/ml/scoring/results/${encodeURIComponent(resultId)}/groups?${query}`)
      .then(page=>{if(active){setGroups(page.items);setHasMore(page.has_more);}})
      .catch(cause=>{if(active)setError(formatError(cause));});
    return()=>{active=false;};
  },[resultId,search,retry]);
  return <section className="timeline-detail">
    <h5>{label} · 관측 그룹</h5>
    <form className="form-row" onSubmit={e=>{e.preventDefault();setSearch(input.trim());}}>
      <label>그룹 검색<input value={input} onChange={e=>setInput(e.target.value)}/></label>
      <button type="submit" className="secondary">검색</button>
    </form>
    {error&&<p role="alert">{error} <button type="button" className="ghost" onClick={()=>setRetry(n=>n+1)}>다시 조회</button></p>}
    <div className="timeline-group-options">
      <button type="button" className="secondary" aria-pressed={selected===undefined} onClick={()=>onSelect(undefined)}>전체 그룹</button>
      {selected!==undefined&&!groups.some(group=>group.value===selected.value)&&<button type="button" className="secondary" aria-pressed="true" onClick={()=>onSelect(selected)}>{selected.value??"결측"}</button>}
      {groups.map(group=><button type="button" className="secondary" key={JSON.stringify(group.value)}
        aria-pressed={selected!==undefined&&selected.value===group.value} onClick={()=>onSelect(group)}>
        {group.value??"결측"} · {group.count.toLocaleString("ko-KR")}건</button>)}
    </div>
    {hasMore&&<small>그룹 건수 상위 목록 · 다른 그룹은 검색할 수 있습니다.</small>}
  </section>;
}

export function ScoringContextList({resultId,query,onSelect,timeKind,classification,groupLabel,disabled=false,selectLabel,scoreTitle}:
 {resultId:string;query:string;onSelect?:(row:Row)=>void|string;timeKind?:ObservationTimeKind;classification:boolean;groupLabel?:string;disabled?:boolean;selectLabel:string;scoreTitle?:string}){
  const [page,setPage]=useState<ScoringObservations|null>(null);
  const [error,setError]=useState("");
  const [selectionError,setSelectionError]=useState("");
  const [loading,setLoading]=useState(false);
  const [retry,setRetry]=useState(0);
  const path=`/api/ml/scoring/results/${encodeURIComponent(resultId)}/observations?limit=25&${query}`;
  useEffect(()=>{
    let active=true;setError("");setLoading(true);setPage(null);setSelectionError("");
    void request<ScoringObservations>(path).then(data=>{if(data.result_id!==resultId)throw new Error("분석 결과가 일치하지 않습니다.");if(active)setPage(data);})
      .catch(cause=>{if(active)setError(formatError(cause));}).finally(()=>{if(active)setLoading(false);});
    return()=>{active=false;};
  },[path,retry]);
  async function more(){
    if(!page?.next_cursor||loading)return;
    setLoading(true);setError("");
    try{
      const next=await request<ScoringObservations>(path+"&cursor="+encodeURIComponent(page.next_cursor));
      if(next.result_id!==resultId)throw new Error("분석 결과가 일치하지 않습니다.");
      setPage(previous=>previous?.next_cursor===page.next_cursor?next:previous);
    }catch(cause){setError(formatError(cause));}finally{setLoading(false);}
  }
  return <section className="timeline-detail">
    <h5>선택 범위 관측값 · {scoreTitle?"예측값 순":"점수순"}</h5>
    {error&&<p role="alert">{error} <button type="button" className="ghost" onClick={()=>setRetry(n=>n+1)}>다시 조회</button></p>}
    {loading&&!page&&<p role="status">관측 조회 중</p>}
    {page&&page.items.length===0&&<p>관측값 없음</p>}
    <div className="timeline-row-list">
      {page?.items.map(row=><div key={row.row_index} className="timeline-details-row">
        <div><strong>{row.observed_at?formatObservedAt(row.observed_at,timeKind):"결과 행 #"+row.row_index}</strong>
          {groupLabel&&<span>{groupLabel} · {row.observation_group??"결측"}</span>}</div>
        <div><span>{scoreTitle??(classification?"대상 클래스 점수":"이상 점수")}</span><strong>{row.predicted_value!=null?row.predicted_value.toLocaleString("ko-KR",{maximumFractionDigits:1}):scoreText(row.positive_score??row.anomaly_score??NaN)}</strong></div>
        {onSelect&&<button type="button" className="secondary" disabled={disabled} onClick={()=>setSelectionError(onSelect(row)??"")}>{selectLabel}</button>}
      </div>)}
    </div>
    {page?.next_cursor&&<button type="button" disabled={loading} className="ghost" onClick={()=>void more()}>다음 관측 목록 →</button>}
    {selectionError&&<p role="alert">{selectionError}</p>}
  </section>;
}
