import { useState } from "react";
import { WorkbenchSelect } from "./WorkbenchSelect";
import { topFractionCount } from "./score-distribution";

export type RankScope = { mode:"all" } | { mode:"count" | "percent"; value:number };
const presets=[1,5,10,30];

/** 순위는 관측 순서의 탐색 범위다. 동점이 있는 판정 임계값과는 구별한다. */
export function rankScopeCount(scope:RankScope,total:number):number {
  if(scope.mode==="all")return total;
  return scope.mode==="count"?Math.min(total,scope.value):topFractionCount(total,scope.value/100);
}

export function ScoringRankScope({scope,total,onChange}:{scope:RankScope;total:number;onChange:(scope:RankScope)=>void}){
  const value=scope.mode==="all"?"all":scope.mode==="percent"&&presets.includes(scope.value)?
    "preset-"+scope.value:scope.mode;
  const [custom,setCustom]=useState<"count"|"percent"|null>(null);
  const [draft,setDraft]=useState("");
  const kind=custom??(value==="count"||value==="percent"?value:null);
  const number=Number(draft);
  const valid=Boolean(draft.trim())&&Number.isFinite(number)&&number>0&&
    (kind==="count"?Number.isSafeInteger(number)&&number<=total:number<=100);
  const active = scope.mode==="all" ? "전체 순위" : scope.mode==="count" ?
    `상위 ${scope.value.toLocaleString("ko-KR")}건` : `상위 ${scope.value.toLocaleString("ko-KR")}%`;
  function apply(){
    if(!valid||!kind)return;
    onChange({mode:kind,value:number});setCustom(null);
  }
  return <div className="scoring-rank-controls">
    <span>탐색 범위</span>
    <WorkbenchSelect label="순위 탐색 범위" value={kind??value} onChange={next=>{
      if(next==="all"){setCustom(null);setDraft("");onChange({mode:"all"});}
      else if(next.startsWith("preset-")){setCustom(null);setDraft("");onChange({mode:"percent",value:Number(next.slice(7))});}
      else if(next==="count"||next==="percent"){setCustom(next);setDraft(next==="count"?String(rankScopeCount(scope,total)):"5");}
    }} options={[{value:"all",label:"전체 순위"},...presets.map(n=>({value:"preset-"+n,label:`상위 ${n}%`})),
      {value:"count",label:"상위 건수 지정"},{value:"percent",label:"상위 비율 지정"}]}/>
    {kind&&<div className="scoring-rank-custom">
      <input type="number" inputMode={kind==="count"?"numeric":"decimal"} min={kind==="count"?1:0} max={kind==="count"?total:100}
        step={kind==="count"?1:"any"} aria-label={kind==="count"?"상위 건수":"상위 비율"} value={custom===null&&scope.mode===kind?String(scope.value):draft}
        onChange={event=>{setCustom(kind);setDraft(event.target.value);}}
        onKeyDown={event=>{if(event.key==="Enter"){event.preventDefault();apply();}}}/>
      <span>{kind==="count"?"건":"%"}</span>
      <button type="button" className="secondary" disabled={!custom||!valid} onClick={apply}>적용</button>
    </div>}
    {custom&&<span className="scoring-rank-current">현재 {active}</span>}
  </div>;
}
