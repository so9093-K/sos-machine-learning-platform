import {useEffect,useState} from "react";
import {formatError,request} from "./api";
import type {ScoringObservations} from "./types";

/** 원본 분석으로 돌아온 관측은 목록의 순위나 페이지와 무관하게 조회한다. */
export function useFocusedObservation(resultId:string, rowIndex?:number) {
  const [dismissed,setDismissed]=useState(false);
  const [retry,setRetry]=useState(0);
  const active=rowIndex!==undefined&&!dismissed;
  const [state,setState]=useState<{row:ScoringObservations["items"][number]|null;error:string}|null>(null);
  useEffect(()=>{
    if(!active)return;
    let current=true;setState(null);
    void request<ScoringObservations>(`/api/ml/scoring/results/${encodeURIComponent(resultId)}/observations?row_index=${rowIndex}&limit=1`)
      .then(page=>{
        const row=page.items.length===1?page.items[0]:null;
        if(page.result_id!==resultId||row?.row_index!==rowIndex)throw new Error("선택 관측을 찾을 수 없습니다.");
        if(current)setState({row,error:""});
      }).catch(cause=>{if(current)setState({row:null,error:formatError(cause)});});
    return()=>{current=false;};
  },[resultId,rowIndex,active,retry]);
  return {active,row:active?state?.row:null,error:active?state?.error:"",loading:active&&!state,
    dismiss:()=>setDismissed(true),retry:()=>setRetry(n=>n+1)};
}
