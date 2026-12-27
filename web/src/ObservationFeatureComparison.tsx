import { useMemo, useState } from "react";
import { Pencil } from "lucide-react";
import { featureLabel, formatFeaturePair, formatFeatureValue, modelFeatureContext, type FeaturePresentationContext } from "./feature-presentation";
import { changedFeatureNames, profileFeatureNames, trainingFeatureRanges, featureRangePosition, featureRangeRelation, referenceMedian, type TrainingFeatureRange } from "./feature-reference";
import type { ShapContribution, ShapContributionData } from "./explanation-contract";
import type { ModelRevision } from "./types";
import { scoreText } from "./ScoreDistribution";
import "./observation-features.css";

export type FeatureValues = Record<string, number | null | undefined>;
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const signed = (value: number) => (value > 0 ? "+" : value < 0 ? "−" : "") + scoreText(Math.abs(value));

/** 구간은 기록된 원본 수치만 배치한다. 범위 밖 마커는 경계에 표시하고 실제 값과 구별한다. */
export function FeatureRangePosition({ name, presentation, range, reference, current, comparison, hasComparison, comparisonLabel, showBounds, showQuantiles = true }: {
  name: string; presentation?: FeaturePresentationContext; range?: TrainingFeatureRange; reference: number | null;
  current: number | null | undefined; comparison?: number | null; hasComparison: boolean; comparisonLabel: string; showBounds: boolean; showQuantiles?:boolean;
}) {
  const valueLabel = (n: number) => formatFeatureValue(name,n,4,presentation);
  if (!range) return <div className="pgf-range-unavailable">
    <span>학습 중앙값</span><strong>{reference === null ? "기록 없음" : valueLabel(reference)}</strong>
  </div>;
  const position=(n:number)=>featureRangePosition(range,n);
  const relation=(n:number)=>featureRangeRelation(range,n);
  const bandStart=position(range.p10), bandEnd=position(range.p90);
  const marker = (n:number, kind:"current"|"compare") => <span
    className={"pgf-range-marker "+kind+(n<range.min?" outside-low":n>range.max?" outside-high":"")}
    style={{left:position(n)+"%"}} aria-hidden="true" />;
  const description = `분위수 기준 구간별 위치 (선형 눈금 아님). 학습 최소 ${valueLabel(range.min)}, P10 ${valueLabel(range.p10)}, 중앙값 ${valueLabel(range.p50)}, P90 ${valueLabel(range.p90)}, 학습 최대 ${valueLabel(range.max)}. 현재 ${finite(current) ? valueLabel(current)+", "+relation(current) : current===null?"결측값":"입력 확인"}`+
    (hasComparison ? `. ${comparisonLabel} ${finite(comparison) ? valueLabel(comparison)+", "+relation(comparison) : comparison===null?"결측값":"입력 확인"}` : "");
  return <div className="pgf-position">
    <div className="pgf-range-track" role="img" aria-label={description} title={description}>
      <span className="pgf-domain-line" />
      <span className="pgf-band" style={{left:bandStart+"%",width:(bandEnd-bandStart)+"%"}} />
      <span className="pgf-quantile-line" style={{left:bandStart+"%"}}/>
      <span className="pgf-quantile-line" style={{left:bandEnd+"%"}}/>
      <span className="pgf-median-line" style={{left:position(range.p50)+"%"}}/>
      {hasComparison && finite(comparison) && marker(comparison,"compare")}
      {finite(current) && marker(current,"current")}
    </div>
    {showBounds&&<div className="pgf-domain-labels"><span>최소 <strong>{valueLabel(range.min)}</strong></span>
      <span>최대 <strong>{valueLabel(range.max)}</strong></span></div>}
    {showQuantiles&&<div className="pgf-quantiles">
      <span>P10 <strong>{valueLabel(range.p10)}</strong></span>
      <span>P50 <strong>{valueLabel(range.p50)}</strong></span>
      <span>P90 <strong>{valueLabel(range.p90)}</strong></span>
    </div>}
    {finite(current) && (current<range.p10 || current>range.p90) &&
      <span className="pgf-range-relation">{relation(current)}</span>}
  </div>;
}
export function FeatureContributionBar({ item, maximum, presentation }: {item:ShapContribution; maximum:number;presentation?: FeaturePresentationContext}) {
  const value=item.shap_value, extent=maximum>0?Math.abs(value)/maximum*50:0;
  return <div className="pgf-impact">
    <div className="pgf-impact-label"><span>점수 기여도</span><strong className={value>0?"positive":value<0?"negative":""}>{signed(value)}</strong></div>
    <div className="pgf-impact-track" role="img" aria-label={featureLabel(item.feature,presentation)+" 점수 기여 "+signed(value)}>
      <span className="pgf-impact-zero" />
      {extent>0 && <span className={value>0?"positive":"negative"} style={{left:(value>0?50:50-extent)+"%",width:extent+"%"}}/>}
    </div>
    {item.missing_imputed && <small>결측 입력 · 대체값 {formatFeatureValue(item.feature,item.reference_median,4,presentation)}</small>}
  </div>;
}

export function ObservationFeatureComparison({ model, values, comparisonValues, comparisonLabel = "기준", draftChanges, attribution, onEdit }: {
  model:ModelRevision;
  values:FeatureValues;
  comparisonValues?:FeatureValues;
  comparisonLabel?:string;
  draftChanges?:readonly string[];
  attribution?:ShapContributionData|null;
  onEdit?:(feature?:string)=>void;
}) {
  const presentation=modelFeatureContext(model);
  const [filter,setFilter]=useState<"top"|"changed"|"all">("top");
  const [search,setSearch]=useState("");
  const [showBounds,setShowBounds]=useState(false);
  const ranges=trainingFeatureRanges(model);
  const sampled=ranges && (model.runtime.feature_training_profile as {method?:string})?.method==="sampled_linear_quantiles_v1";
  const byContribution=useMemo(()=>new Map(attribution?.values.map(item=>[item.feature,item])??[]),[attribution]);
  const changed=comparisonValues ? changedFeatureNames(model,values,comparisonValues)
    : model.features.filter(name=>draftChanges?.includes(name));
  const hasChangeFilter=Boolean(comparisonValues||changed.length);
  // 미입력은 순서 산정에만 중립적으로 취급하고 표시할 때 결측값과 구분한다.
  const ranked=profileFeatureNames(model,Object.fromEntries(model.features.map(name=>[name,finite(values[name])?values[name] as number:null])),model.features.length);
  const significant=attribution?.values.some(item=>item.shap_value!==0) === true;
  const beforeRank=[...changed,...ranked.filter(name=>!changed.includes(name)&&values[name]!==undefined),
    ...ranked.filter(name=>!changed.includes(name)&&values[name]===undefined)];
  const order=significant ? [...attribution!.values].sort((a,b)=>Math.abs(b.shap_value)-Math.abs(a.shap_value)).map(item=>item.feature)
    : beforeRank;
  const activeFilter=filter==="changed" && !hasChangeFilter?"top":filter;
  const term=search.trim().toLocaleLowerCase();
  const names=(activeFilter==="all"?model.features:activeFilter==="changed"?changed:order)
    .filter(name=>!term || [name,featureLabel(name,presentation)].some(value=>value.toLocaleLowerCase().includes(term)));
  const shown=activeFilter==="top"&&!term?names.slice(0,6):names;
  const maximum=Math.max(0,...(attribution?.values.map(item=>Math.abs(item.shap_value))??[]));
  const label=(name:string,value:number|null|undefined)=>finite(value)?formatFeatureValue(name,value,4,presentation):value===null?"결측값":"—";
  return <section className={"pgf-comparison"+(attribution?" has-impact":"")} aria-label={attribution?"특성별 학습 데이터 및 점수 비교":"현재 입력 특성과 학습 데이터 비교"}>
    {attribution && <div className="pgf-attribution-summary">
      <div><span>학습 중앙값 입력 점수</span><strong>{scoreText(attribution.baseline)}</strong></div>
      <span aria-hidden="true">+</span><div><span>전체 특성 기여 합</span><strong>{signed(attribution.sum)}</strong></div>
      <span aria-hidden="true">=</span><div><span>현재 점수</span><strong>{scoreText(attribution.score)}</strong></div>
    </div>}
    <div className="pgf-header">
      <div className="pgf-filter" role="group" aria-label="비교할 특성">
        <button type="button" className="ghost" aria-pressed={activeFilter==="top"} onClick={()=>{setFilter("top");setSearch("");}}>
          {significant?"주요 기여":changed.length?"입력 변화":ranges||Array.isArray(model.runtime.feature_reference_medians)?"학습 기준 대비":"관측 특성"}</button>
        {hasChangeFilter && <button type="button" className="ghost" aria-pressed={activeFilter==="changed"}
          onClick={()=>{setFilter("changed");setSearch("");}}>변경 {changed.length}</button>}
        <button type="button" className="ghost" aria-pressed={activeFilter==="all"} onClick={()=>{setFilter("all");setSearch("");}}>전체 {model.features.length}</button>
      </div>
      {ranges&&<button type="button" className="ghost pgf-details-toggle" aria-pressed={showBounds} onClick={()=>setShowBounds(value=>!value)}>범위 상세</button>}
    </div>
    {activeFilter==="all" && <input type="search" aria-label="비교 특성 검색" placeholder="특성 검색" value={search} onChange={event=>setSearch(event.target.value)}/>}
    <div className="pgf-legends">
      {ranges ? <span><i className="pgf-legend-band"/>학습 중앙 80%{sampled?" (표본)":""}</span> : <span>학습 중앙값</span>}
      <span><i className="pgf-legend-current"/>현재</span>
      {comparisonValues && <span><i className="pgf-legend-compare"/>{comparisonLabel}</span>}
      {attribution && <span><i className="pgf-legend-negative"/>기여도 감소 <i className="pgf-legend-positive"/>증가</span>}
    </div>

    {attribution && !significant && <div className="pgf-zero-note" role="status">전체 특성 기여도 0 · 학습 중앙값 입력 점수와 동일</div>}
    <div className={"pgf-rows"+(activeFilter!=="top"?" expanded":"")}>
      {shown.map(name=>{
        const value=values[name], range=ranges?.[name], item=byContribution.get(name);
        const prior=comparisonValues?.[name];
        const changedRow=changed.includes(name);
        const pair=comparisonValues&&value!==undefined&&prior!==undefined
          ? formatFeaturePair(name,prior,value,presentation):null;
        return <article className="pgf-row" key={name}>
          <div className="pgf-row-heading">
            {onEdit ? <button type="button" className="ghost pgf-feature-name" onClick={()=>onEdit(name)} title={name}>
              <strong>{featureLabel(name,presentation)}</strong><Pencil size={13} aria-hidden="true"/><span className="sr-only"> 편집</span></button>
              : <span className="pgf-feature-name" title={name}><strong>{featureLabel(name,presentation)}</strong></span>}
            <div className="pgf-values" title={value===undefined?"미입력 또는 유효하지 않은 값":String(value)}>
              {comparisonValues && changedRow && <span className="pgf-prior-value">{pair?pair[0]:label(name,prior)} →</span>}
              <strong className={value===undefined?"pgf-unentered":undefined}>{pair?pair[1]:label(name,value)}</strong>
            </div>
          </div>
          <div className="pgf-row-graphics">
            <FeatureRangePosition presentation={presentation} name={name} range={range} reference={item?.reference_median??referenceMedian(model,name)}
              current={value} comparison={prior} hasComparison={Boolean(comparisonValues)} comparisonLabel={comparisonLabel} showBounds={showBounds} />
            {item && <FeatureContributionBar presentation={presentation} item={item} maximum={maximum}/>}
          </div>
        </article>;
      })}
      {!shown.length && <p className="pgf-caption">표시할 특성 없음</p>}
    </div>
    {activeFilter==="top" && names.length>shown.length && <button type="button" className="ghost pgf-more"
      onClick={()=>setFilter("all")}>전체 특성 비교 · {names.length}개</button>}
  </section>;
}
