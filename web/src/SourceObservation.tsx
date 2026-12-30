import { useEffect, useState } from "react";
import { ArrowRight, Database } from "lucide-react";
import { formatError } from "./api";
import { formatObservedAt } from "./display-format";
import { featureLabel, formatFeatureValue, type FeaturePresentationContext } from "./feature-presentation";
import { readSourceObservation, sourceObservation } from "./observation-source";
import type { ScoringObservations, ScoringResult } from "./types";

type Observation = ScoringObservations["items"][number];

function valueText(name: string, value: unknown, presentation?: FeaturePresentationContext): string {
  if (value == null) return "결측값";
  if (typeof value === "number") return Number.isFinite(value) ? formatFeatureValue(name, value, 5, presentation) : String(value);
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

/** 요청한 관측의 원본 문맥만 읽는다. 전체 행의 입력 특성은 이미 점수 상세에서 제공한다. */
type Props = {result: ScoringResult; candidate: Observation; onOpenDataset?: (datasetId:string)=>void};

export function SourceObservation(props: Props) {
  // 원본 상세 조회 상태는 선택된 결과 행에 속하며 다음 행에 재사용하지 않는다.
  return <SourceObservationDetail key={props.result.id+":"+props.candidate.row_index} {...props}/>;
}

function SourceObservationDetail({ result, candidate, onOpenDataset }: Props) {
  const source = sourceObservation(result, candidate);
  const [opened,setOpened]=useState(false);
  const [retry,setRetry]=useState(0);
  const [data,setData]=useState<Awaited<ReturnType<typeof readSourceObservation>>|null>(null);
  const [error,setError]=useState("");
  const sourceKey=source ? JSON.stringify(source) : "";
  useEffect(()=>{
    if (!opened || !source || data && !error) return;
    let active=true;
    setError("");
    void readSourceObservation(source).then(next=>{if(active)setData(next);})
      .catch(cause=>{if(active)setError(formatError(cause));});
    return ()=>{active=false;};
  },[opened,sourceKey,retry]);
  if (!source) return onOpenDataset ? <button type="button" className="ghost observation-dataset-link"
    onClick={()=>onOpenDataset(result.dataset_id)}>데이터 탐색 <ArrowRight size={14} aria-hidden="true"/></button> : null;
  const context = data ? Object.entries(data.row).filter(([name])=>name!==source.column &&
    !Object.prototype.hasOwnProperty.call(candidate.features,name) && name!==result.label_column) : [];
  const presentation=data?.metadata??undefined;
  return <details className="observation-source" onToggle={event=>setOpened(event.currentTarget.open)}>
    <summary><Database size={15} aria-hidden="true"/> 원본 관측</summary>
    {opened&&!data&&!error&&<p role="status">원본 관측 조회 중</p>}
    {error&&<div role="alert" className="observation-source-error"><p>{error}</p>
      <button type="button" className="secondary" onClick={()=>setRetry(value=>value+1)}>다시 조회</button></div>}
    {data&&<div className="observation-source-content">
      <div className="observation-source-header"><strong title={data.dataset.name}>{data.dataset.name}</strong>
        {onOpenDataset&&<button type="button" className="ghost observation-dataset-link" onClick={()=>onOpenDataset(data.dataset.id)}>데이터 탐색 <ArrowRight size={14} aria-hidden="true"/></button>}</div>
      {context.length>0?<><h6>모델 입력 외 관측 정보</h6><dl className="observation-source-values">{context.map(([name,value])=><div key={name}>
        <dt title={name}>{featureLabel(name,presentation)}</dt><dd title={value==null?"":typeof value==="object"?JSON.stringify(value):String(value)}>{typeof value==="string"&&name===result.score_summary.observation_time_column?formatObservedAt(value,result.score_summary.observation_time_kind):valueText(name,value,presentation)}</dd>
      </div>)}</dl></>:null}
      <details><summary>관측 식별자 및 전체 원본 값</summary>
        <dl className="observation-source-values">{Object.entries(data.row).map(([name,value])=><div key={name}>
          <dt title={name}>{featureLabel(name,presentation)}</dt><dd>{value==null?"결측값":typeof value==="object"?JSON.stringify(value):String(value)}</dd>
        </div>)}</dl>
      </details>
    </div>}
  </details>;
}
