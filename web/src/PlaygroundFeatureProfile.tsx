import { useEffect, useState } from "react";
import { ChevronDown, Pencil } from "lucide-react";
import { featureLabel, formatFeaturePair, formatFeatureValue, isBinaryFeature, type FeaturePresentationContext } from "./feature-presentation";
import { featureRangePosition, featureRangeRelation, referenceMedian, trainingFeatureRanges, type TrainingFeatureRange } from "./feature-reference";
import { FeatureRangePosition, FeatureContributionBar, ObservationFeatureComparison, type FeatureValues } from "./ObservationFeatureComparison";
import type { ShapContributionData } from "./explanation-contract";
import type { ModelRevision } from "./types";
import "./playground-feature-profile.css";

type Props = {
  model: ModelRevision;
  presentation?: FeaturePresentationContext;
  values: FeatureValues;
  interests: readonly string[];
  activeInterest?: string;
  onInterestFocus: (name:string)=>void;
  comparisonValues?: FeatureValues;
  comparisonLabel?: string;
  currentLabel?: string;
  draftChanges?: readonly string[];
  attribution?: ShapContributionData | null;
  onEdit?: (name?:string)=>void;
};
const finite=(n:unknown):n is number=>typeof n==="number"&&Number.isFinite(n);
const formatValue=(name:string,value:number|null|undefined,presentation?: FeaturePresentationContext)=>finite(value)?formatFeatureValue(name,value,4,presentation):value===null?"결측값":"입력 대기";

type Point={x:number;y:number};
const FRAME={width:420,height:312,cx:210,cy:156,radius:103,labelRadius:117,innerRadius:12};
function direction(index:number,count:number):Point {
  const angle=2*Math.PI*index/count-Math.PI/2;
  return {x:Math.cos(angle),y:Math.sin(angle)};
}
function radial(axis:Point,radius:number):Point {
  return {x:FRAME.cx+axis.x*radius,y:FRAME.cy+axis.y*radius};
}
function coord(axis:Point,position:number):Point {
  return radial(axis,FRAME.innerRadius+(FRAME.radius-FRAME.innerRadius)*position/100);
}
const pointText=(p:Point)=>p.x.toFixed(2)+","+p.y.toFixed(2);
function polygonPath(points:Point[]) {return "M"+points.map(pointText).join("L")+"Z";}

/** 결측 축에는 실제 값도 선분도 없다. 관측치를 0으로 바꾸거나 결측을 건너 연결하지 않는다. */
function seriesPath(points:(Point|null)[]):string {
  if(points.every((p):p is Point=>p!==null))return polygonPath(points);
  return points.map((point,index)=>{
    const next=points[(index+1)%points.length];
    return point&&next?"M"+pointText(point)+"L"+pointText(next):"";
  }).join("");
}

function Radar({names,ranges,values,comparisonValues,comparisonLabel,currentLabel,active,onSelect,sampled,presentation}:{
  names:string[];ranges:Record<string,TrainingFeatureRange>;values:FeatureValues;comparisonValues?:FeatureValues;
  comparisonLabel:string;currentLabel:string;active?:string;onSelect:(name:string)=>void;sampled:boolean;presentation?: FeaturePresentationContext;
}) {
  const valueText=(name:string,value:number|null|undefined)=>formatValue(name,value,presentation);
  const axes=names.map((_,index)=>direction(index,names.length));
  // 축이 조밀할 때도 전체 선택은 유지한다. 이름은 아래의 선택 목록에서 탐색한다.
  const dense=names.length>8;
  const reference=(key:"p10"|"p50"|"p90")=>names.map((name,index)=>coord(axes[index],featureRangePosition(ranges[name],ranges[name][key])));
  const marks=(source:FeatureValues)=>names.map((name,index)=>{
    const value=source[name];
    return finite(value)?coord(axes[index],featureRangePosition(ranges[name],value)):null;
  });
  const current=marks(values), prior=comparisonValues?marks(comparisonValues):undefined;
  const inner=reference("p10"), outer=reference("p90"), median=reference("p50");
  const marker=(point:Point,name:string,index:number,source:FeatureValues,comparison:boolean)=>{
    const value=source[name] as number, range=ranges[name];
    const outside=value<range.min||value>range.max;
    const beyondBand=value<range.p10||value>range.p90;
    const kind=comparison?"comparison":"current";
    if(outside){
      // 아래·위 범위를 다른 축의 위치와 섞지 않도록 해당 축의 경계에 삼각형을 표시한다.
      const axis=axes[index], sign=value>range.max?1:-1;
      const tip={x:point.x+axis.x*5*sign,y:point.y+axis.y*5*sign};
      const base={x:point.x-axis.x*4*sign,y:point.y-axis.y*4*sign};
      return <polygon key={name} className={"feature-profile-marker "+kind+" outside"}
        points={[tip,{x:base.x-axis.y*4,y:base.y+axis.x*4},{x:base.x+axis.y*4,y:base.y-axis.x*4}].map(pointText).join(" ")}/>;
    }
    return comparison?<rect key={name} x={point.x-3} y={point.y-3} width={6} height={6}
      transform={`rotate(45 ${point.x} ${point.y})`} className={"feature-profile-marker comparison"+(beyondBand?" beyond-band":"")}/>:
      <circle key={name} cx={point.x} cy={point.y} r={active===name?4.5:3.5} className={"feature-profile-marker current"+(beyondBand?" beyond-band":"")}/>;
  };
  return <figure className="feature-profile-figure" aria-label="관심 특성의 학습 기준 대비 위치">
    <div className="feature-profile-canvas">
      <svg viewBox={`0 0 ${FRAME.width} ${FRAME.height}`} aria-hidden="true" focusable="false">
        {[0,25,50,75,100].map(position=><path key={position} d={polygonPath(axes.map(axis=>coord(axis,position)))} className="feature-profile-grid"/>)}
        {axes.map((axis,index)=>{
          const end=coord(axis,100);
          return <line key={names[index]} x1={FRAME.cx} y1={FRAME.cy} x2={end.x} y2={end.y} className={"feature-profile-spoke"+(active===names[index]?" active":"")}/>;
        })}
        <path d={polygonPath(outer)+polygonPath(inner)} fillRule="evenodd" className="feature-profile-band"/>
        <path d={polygonPath(median)} className="feature-profile-median"/>
        {prior&&<path d={seriesPath(prior)} className="feature-profile-series comparison"/>}
        <path d={seriesPath(current)} className="feature-profile-series current"/>
        {prior?.map((point,index)=>point&&marker(point,names[index],index,comparisonValues!,true))}
        {current.map((point,index)=>point&&marker(point,names[index],index,values,false))}
      </svg>
      {names.map((name,index)=>{
        if(dense&&name!==active)return null;
        const axis=axes[index], point=radial(axis,FRAME.labelRadius);
        const x=Math.abs(axis.x)<.12?"center":axis.x<0?"left":"right";
        const y=Math.abs(axis.x)<.12?(axis.y<0?"top":"bottom"):"middle";
        const value=values[name]; const label=featureLabel(name,presentation);
        const description=finite(value)?valueText(name,value)+", "+featureRangeRelation(ranges[name],value):valueText(name,value);
        return <button key={name} type="button" className={`ghost feature-profile-axis ${x} ${y}${finite(value)&&(value<ranges[name].p10||value>ranges[name].p90)?" beyond-band":""}`}
          style={{left:point.x/FRAME.width*100+"%",top:point.y/FRAME.height*100+"%"}}
          aria-pressed={active===name} aria-label={label+" · "+description+" · 특성 상세"} title={label+" · "+description}
          onClick={()=>onSelect(name)}>{label}</button>;
      })}
    </div>
    {dense&&<div className="feature-profile-choices" role="group" aria-label="레이더 특성 선택">
      {names.map(name=><button type="button" className="ghost" key={name} aria-pressed={active===name} onClick={()=>onSelect(name)}
        title={valueText(name,values[name])}>{featureLabel(name,presentation)}</button>)}
    </div>}
    <figcaption className="feature-profile-legend">
      <span><i className="band"/>학습 중앙 80%{sampled?" (표본)":""}</span>
      <span><i className="median"/>중앙값</span>
      <span><i className="current"/>{currentLabel}</span>
      {comparisonValues&&<span><i className="comparison"/>{comparisonLabel}</span>}
      {names.some(name=>finite(values[name])&&(values[name]!<ranges[name].p10||values[name]!>ranges[name].p90))&&
        <span><i className="outside"/>학습 참고 범위 밖</span>}
      {current.some(p=>p===null)&&<span>입력 대기·결측 포함</span>}
    </figcaption>
  </figure>;
}

/** 관심 축은 입력과 동일한 모델 특성 및 선택 순서를 사용한다. 원시 값과 설명은 기존 상세 표현을 공유한다. */
export function PlaygroundFeatureProfile({model,presentation,values,interests,activeInterest,onInterestFocus,
  comparisonValues,comparisonLabel="기준",currentLabel="현재",draftChanges,attribution,onEdit}:Props) {
  const valueText=(name:string,value:number|null|undefined)=>formatValue(name,value,presentation);
  const [details,setDetails]=useState(false);
  const [view,setView]=useState<"radar"|"ranges"|null>(null);
  useEffect(()=>{if(attribution)setDetails(true);},[attribution]);
  const ranges=trainingFeatureRanges(model);
  const names=interests.filter(name=>model.features.includes(name));
  const active=activeInterest&&names.includes(activeInterest)?activeInterest:names[0];
  const sampled=model.runtime.feature_training_profile?.method==="sampled_linear_quantiles_v1";
  const radarNames=names.filter(name=>!isBinaryFeature(name,presentation));
  const binaryNames=names.filter(name=>isBinaryFeature(name,presentation));
  const canPlot=!!ranges&&radarNames.length>=3;
  // 복잡한 다축 패턴의 기본 화면은 정확한 값 비교에 적합한 범위 보기다.
  const activeView=canPlot?(view??(radarNames.length>8?"ranges":"radar")):"ranges";
  const current=active?values[active]:undefined, prior=active?comparisonValues?.[active]:undefined;
  const pair=active&&comparisonValues&&current!==undefined&&prior!==undefined?formatFeaturePair(active,prior,current,presentation):null;
  const contribution=attribution?.values.find(item=>item.feature===active);
  const maximum=Math.max(0,...(attribution?.values.map(item=>Math.abs(item.shap_value))??[]));
  return <section className="feature-profile" aria-label="특성 프로필">
    {canPlot&&<div className="feature-profile-view" role="group" aria-label="특성 프로필 보기">
      <button type="button" className="ghost" aria-pressed={activeView==="radar"} onClick={()=>setView("radar")}>레이더</button>
      <button type="button" className="ghost" aria-pressed={activeView==="ranges"} onClick={()=>setView("ranges")}>범위 비교</button>
    </div>}
    {activeView==="radar"&&ranges?<Radar presentation={presentation} names={radarNames} ranges={ranges} values={values} comparisonValues={comparisonValues}
      currentLabel={currentLabel} comparisonLabel={comparisonLabel} sampled={sampled}
      active={active} onSelect={onInterestFocus}/>:
      <div className="feature-profile-range-list" role="group" aria-label="관심 특성 범위 비교">
        {!names.length&&<p className="muted">관심 특성 선택</p>}
        {!ranges&&names.length>0&&<span className="muted">학습 범위 미제공</span>}
        {ranges&&names.length>0&&<div className="feature-profile-legend"><span><i className="band"/>학습 중앙 80%{sampled?" (표본)":""}</span>
          <span><i className="current"/>{currentLabel}</span>{comparisonValues&&<span><i className="comparison"/>{comparisonLabel}</span>}</div>}
        {names.map(name=><div key={name} className="feature-profile-range-row" data-active={active===name||undefined}>
          <button type="button" className="ghost" aria-pressed={active===name} onClick={()=>onInterestFocus(name)}>
            <span>{featureLabel(name,presentation)}</span><span className="feature-profile-row-values">
              {comparisonValues&&<small>{valueText(name,comparisonValues[name])} → </small>}
              <strong>{valueText(name,values[name])}</strong></span>
          </button>
          {ranges&&!isBinaryFeature(name,presentation)&&<FeatureRangePosition presentation={presentation} name={name} range={ranges[name]} reference={referenceMedian(model,name)}
            current={values[name]} comparison={comparisonValues?.[name]} hasComparison={!!comparisonValues}
            comparisonLabel={comparisonLabel} showBounds={false} showQuantiles={false}/>}
        </div>)}
      </div>}
    {activeView==="radar"&&binaryNames.length>0&&<div className="feature-profile-range-list" aria-label="상태 신호 비교">
      <small className="muted">상태 신호</small>
      {binaryNames.map(name=><div key={name} className="feature-profile-range-row" data-active={active===name||undefined}>
        <button type="button" className="ghost" aria-pressed={active===name} onClick={()=>onInterestFocus(name)}>
          <span>{featureLabel(name,presentation)}</span><span className="feature-profile-row-values">
            {comparisonValues&&<small>{valueText(name,comparisonValues[name])} → </small>}<strong>{valueText(name,values[name])}</strong></span>
        </button>
      </div>)}
    </div>}
    {active&&<div className="feature-profile-focus" aria-label="선택한 특성 상세">
      <div className="feature-profile-focus-heading"><strong title={active}>{featureLabel(active,presentation)}</strong>
        {onEdit&&<button type="button" className="ghost" aria-label={featureLabel(active,presentation)+" 입력 편집"} onClick={()=>onEdit(active)}>
          <Pencil size={14} aria-hidden="true"/> 입력 편집</button>}</div>
      <div className="feature-profile-focus-values">
        <div><span>{currentLabel}</span><strong title={String(current??"")}>{pair?pair[1]:valueText(active,current)}</strong></div>
        {comparisonValues&&<div><span>{comparisonLabel}</span><strong title={String(prior??"")}>{pair?pair[0]:valueText(active,prior)}</strong></div>}
        {ranges&&!isBinaryFeature(active,presentation)&&finite(current)&&<div className="feature-profile-relation"><span>학습 범위{sampled?" · 표본":""}</span><strong>{featureRangeRelation(ranges[active],current)}</strong></div>}
      </div>
      {!isBinaryFeature(active,presentation)&&<FeatureRangePosition presentation={presentation} name={active} range={ranges?.[active]} reference={referenceMedian(model,active)}
        current={current} comparison={prior} hasComparison={!!comparisonValues} comparisonLabel={comparisonLabel}
        showBounds={false}/>}
      {contribution&&<FeatureContributionBar presentation={presentation} item={contribution} maximum={maximum}/>}
    </div>}
    <button type="button" className="ghost feature-profile-detail-toggle" aria-expanded={details} onClick={()=>setDetails(value=>!value)}>
      <ChevronDown size={15} aria-hidden="true" className={details?"":"collapsed"}/>
      {attribution?"특성별 기여도":"특성 상세"} <span>{model.features.length}개</span>
    </button>
    {details&&<ObservationFeatureComparison model={model} values={values} comparisonValues={comparisonValues}
      comparisonLabel={comparisonLabel} draftChanges={draftChanges} attribution={attribution} onEdit={onEdit}/>}
  </section>;
}
