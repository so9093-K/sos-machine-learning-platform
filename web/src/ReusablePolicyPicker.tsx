import { useEffect, useId, useState } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { ArrowRight, Check, Search, X } from "lucide-react";
import { formatError, request } from "./api";
import { policyConditionLabel, policySourceName, reviewedLabel } from "./analysis-history";
import { formatRecordedAt } from "./display-format";
import { ScoreDistribution, scoreText } from "./ScoreDistribution";
import { thresholdCountBounds, scoreHistogram } from "./score-distribution";
import { usePagedList } from "./usePagedList";
import type { EvaluationRevision, ReusablePolicy, ReusablePolicyPage, ScoringResult } from "./types";
import "./policy-reuse.css";

type Scope = "all" | "current" | "other";
const route = (id:string) => "/api/ml/scoring/results/"+encodeURIComponent(id)+"/reusable-policies";
/** 직접 연결된 기준도 현재 산정 결과를 기준으로 서버의 적합 목록에서 확인한다. */
export async function readReusablePolicy(scoringId:string,policyId:string) {
  const result=await request<ReusablePolicyPage>(route(scoringId)+"?limit=1&policy_id="+encodeURIComponent(policyId));
  const item=result.items.find(value=>value.policy.id===policyId);
  if(!item)throw new Error("현재 분석에 적용 가능한 판정 기준을 찾을 수 없습니다.");
  return item;
}

function Candidates({scoringId,scope,search,selectedId,onSelect}:{
  scoringId:string;scope:Scope;search:string;selectedId:string;onSelect:(item:ReusablePolicy)=>void;
}) {
  const list=usePagedList<ReusablePolicy>(route(scoringId)+"?limit=20&scope="+scope+"&search="+encodeURIComponent(search),item=>item.policy.id);
  const [loaded,setLoaded]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  async function load(read:()=>Promise<void>) {
    setBusy(true);setError("");
    try{await read();setLoaded(true);}
    catch(cause){setError(formatError(cause));}
    finally{setBusy(false);}
  }
  useEffect(()=>{void load(list.refresh);},[]);
  return <div className="reuse-candidates">
    {!loaded&&busy&&<p role="status">판정 기준 조회 중</p>}
    {error&&<div role="alert"><p>{error}</p><button type="button" className="secondary" onClick={()=>void load(list.refresh)}>다시 조회</button></div>}
    {loaded&&!list.items.length&&!error&&<p className="muted">조건에 맞는 판정 기준 없음</p>}
    {list.items.map(item=><button type="button" key={item.policy.id} className="surface-button reuse-candidate" aria-pressed={item.policy.id===selectedId}
      onClick={()=>onSelect(item)} title={item.source.dataset_name??undefined}>
      <span className="reuse-candidate-context">
        <strong>{policySourceName(item.source)}</strong>
        <small>{item.policy.scoring_result_id===scoringId?"현재 분석 · ":""}{formatRecordedAt(item.source.created_at)} · {item.source.row_count.toLocaleString("ko-KR")}건</small>
      </span>
      <span className="reuse-candidate-condition">
        <strong>{policyConditionLabel(item.policy)}</strong>
        <small>경계 {scoreText(item.policy.threshold)} · {formatRecordedAt(item.policy.created_at)}</small>
      </span>
      <span className="reuse-candidate-review"><small>산정 검토량</small><strong>{reviewedLabel(item.policy.decision_summary)}</strong></span>
      {item.policy.id===selectedId?<Check size={17} aria-hidden="true"/>:<ArrowRight size={17} aria-hidden="true"/>}
    </button>)}
    {list.nextCursor&&<button type="button" className="secondary" disabled={busy} onClick={()=>void load(list.loadMore)}>이전 기준 조회</button>}
  </div>;
}

/** 다른 결과의 UUID를 입력하지 않고 실제 데이터·조건으로 기준을 탐색한다. */
export function ReusablePolicyPicker({scoringId,selectedId,disabled,onSelect,allowNone,onClear}:{
  scoringId:string;selectedId:string;disabled:boolean;onSelect:(item:ReusablePolicy)=>void;
  allowNone:boolean;onClear:()=>void;
}) {
  const [open,setOpen]=useState(false);
  const [scope,setScope]=useState<Scope>("all");
  const [draft,setDraft]=useState("");
  const [search,setSearch]=useState("");
  const searchId=useId();
  return <div className="reuse-picker-actions">
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger type="button" className="secondary" disabled={disabled}>
        {selectedId?"판정 기준 변경":"판정 기준 선택"} <ArrowRight size={15} aria-hidden="true"/>
      </Dialog.Trigger>
      <Dialog.Portal><Dialog.Backdrop className="reuse-picker-backdrop"/>
        <Dialog.Popup className="reuse-picker-dialog">
          <div className="reuse-picker-heading">
            <div><Dialog.Title>판정 기준 선택</Dialog.Title>
              <Dialog.Description>현재 모델의 점수에 적용할 수 있는 기준</Dialog.Description></div>
            <Dialog.Close type="button" className="ghost" aria-label="판정 기준 선택 닫기"><X size={20} aria-hidden="true"/></Dialog.Close>
          </div>
          <div className="reuse-picker-tools">
            <div className="reuse-picker-scopes" role="group" aria-label="산정 데이터 범위">
              {([["all","전체"],["current","현재 분석"],["other","다른 분석"]] as const).map(([value,label])=>
                <button type="button" key={value} className="ghost" aria-pressed={scope===value} onClick={()=>setScope(value)}>{label}</button>)}
            </div>
            <form onSubmit={event=>{event.preventDefault();setSearch(draft.trim());}}>
              <label className="sr-only" htmlFor={searchId}>산정 데이터 검색</label>
              <input id={searchId} type="search" placeholder="데이터 이름 검색" value={draft} maxLength={160} onChange={event=>setDraft(event.target.value)}/>
              <button type="submit" className="secondary" aria-label="산정 데이터 검색"><Search size={16} aria-hidden="true"/></button>
              {search&&<button type="button" className="ghost" aria-label="검색 초기화" onClick={()=>{setDraft("");setSearch("");}}><X size={16} aria-hidden="true"/></button>}
            </form>
          </div>
          <Candidates key={scoringId+":"+scope+":"+search} scoringId={scoringId} scope={scope} search={search} selectedId={selectedId}
            onSelect={item=>{onSelect(item);setOpen(false);}}/>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
    {allowNone&&selectedId&&<button type="button" className="ghost" disabled={disabled} onClick={onClear}>기준 미적용</button>}
  </div>;
}

export function SelectedPolicyPreview({item,scoring,evaluation,onOpenSource}:{
  item:ReusablePolicy;scoring:ScoringResult;evaluation?:EvaluationRevision|null;onOpenSource:()=>void;
}) {
  const same=item.policy.scoring_result_id===scoring.id;
  const actual=evaluation?.policy_revision_id===item.policy.id&&evaluation.scoring_result_id===scoring.id
    ? evaluation.decision_metrics:item.target_review;
  const histogram=scoreHistogram(scoring.score_summary,scoring.row_count);
  const bounds=histogram&&Number.isFinite(item.policy.threshold)?thresholdCountBounds(histogram,item.policy.threshold):null;
  const estimate=bounds?(bounds.low===bounds.high?bounds.low.toLocaleString("ko-KR"):
    bounds.low.toLocaleString("ko-KR")+"–"+bounds.high.toLocaleString("ko-KR"))+"건":"—";
  return <div className="reuse-selection">
    <div className="reuse-selection-source">
      <div><span>산정 데이터</span><strong>{policySourceName(item.source)}</strong>
        <small>{formatRecordedAt(item.source.created_at)} · {item.source.row_count.toLocaleString("ko-KR")}건</small></div>
      <div><span>판정 기준</span><strong>{policyConditionLabel(item.policy)}</strong><small>경계 {scoreText(item.policy.threshold)}</small></div>
      <div><span>산정 검토량</span><strong>{reviewedLabel(item.policy.decision_summary)}</strong>
        {!same&&<button type="button" className="ghost" onClick={onOpenSource}>산정 분석 →</button>}</div>
    </div>
    {!same&&<div className="reuse-target-preview">
      <div className="reuse-target-amount">
        <span>{actual?"현재 데이터 실제 검토량":"현재 데이터 예상 검토량"}</span>
        <strong>{actual?reviewedLabel(actual):estimate}</strong>
        <small>전체 {scoring.row_count.toLocaleString("ko-KR")}건 · 동일 점수 경계 {scoreText(item.policy.threshold)}</small>
      </div>
      {histogram&&Number.isFinite(item.policy.threshold)&&<ScoreDistribution histogram={histogram} axisLabel={scoring.score_direction==="higher_is_more_positive"?"클래스 점수":undefined}
        label="현재 분석 점수 분포" compact highlightAbove={item.policy.threshold}
        markers={[{label:"검토 경계",score:item.policy.threshold,kind:"threshold"}]}/>}
    </div>}
  </div>;
}
