import type { ModelRevision } from "./types";

export type TrainingFeatureRange = { min: number; p10: number; p50: number; p90: number; max: number };
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** 실제 학습 때 기록한 분위수만 쓴다. 중앙값만 있는 판본에서 분포를 추정하지 않는다. */
export function trainingFeatureRanges(model: ModelRevision): Record<string, TrainingFeatureRange> | null {
  const profile = model.runtime.feature_training_profile as {
    method?: unknown; input_space?: unknown; row_count?: unknown; sample_rows?: unknown; features?: Record<string, TrainingFeatureRange>;
  } | undefined;
  const quantitiesVisible = model.creation_evidence_visible !== false;
  if (!profile || !["linear_quantiles_v1", "sampled_linear_quantiles_v1"].includes(String(profile.method)) || profile.input_space !== "model_input_after_preprocessing" || !profile.features) return null;
  if (quantitiesVisible && (!finite(profile.row_count) || !Number.isInteger(profile.row_count) || profile.row_count < 1)) return null;
  if (quantitiesVisible && profile.method === "sampled_linear_quantiles_v1" &&
      (!finite(profile.row_count) || !finite(profile.sample_rows) || !Number.isInteger(profile.sample_rows) ||
       profile.sample_rows < 1 || profile.sample_rows >= profile.row_count)) return null;
  if (!model.features.every(name => {
    const row = profile.features?.[name];
    return row && [row.min, row.p10, row.p50, row.p90, row.max].every(finite) &&
    row.min <= row.p10 && row.p10 <= row.p50 && row.p50 <= row.p90 && row.p90 <= row.max;
  })) return null;
  return profile.features;
}

export function referenceMedian(model: ModelRevision, name: string): number | null {
  const values = model.runtime.feature_reference_medians;
  const value = Array.isArray(values) ? values[model.features.indexOf(name)] : null;
  return finite(value) ? value : null;
}

/** 학습 기록의 구간별 표시 좌표. 실제 백분위수나 선형 축이 아니다.
 * 같은 값의 분위수는 한 위치로 합치고, 관측 범위 밖의 값은 가장자리로 제한한다.
 */
export function featureRangePosition(range: TrainingFeatureRange, value: number): number {
  const anchors = [
    {value:range.min,position:2},{value:range.p10,position:18},{value:range.p50,position:50},
    {value:range.p90,position:82},{value:range.max,position:98},
  ];
  const knots = anchors.reduce<Array<{value:number;positions:number[]}>>((all,anchor)=>{
    const previous=all[all.length-1];
    if(previous?.value===anchor.value) previous.positions.push(anchor.position);
    else all.push({value:anchor.value,positions:[anchor.position]});
    return all;
  },[]).map(k=>({value:k.value,position:k.positions.reduce((sum,p)=>sum+p,0)/k.positions.length}));
  if(value<range.min)return 2;
  if(value>range.max)return 98;
  const exact=knots.find(k=>k.value===value);
  if(exact)return exact.position;
  const index=knots.findIndex(k=>k.value>value);
  if(index<=0)return 50;
  const low=knots[index-1],high=knots[index];
  const span=high.value-low.value;
  const ratio=Number.isFinite(span)?(value-low.value)/span:(value/2-low.value/2)/(high.value/2-low.value/2);
  return low.position+(high.position-low.position)*Math.max(0,Math.min(1,ratio));
}

export function featureRangeRelation(range:TrainingFeatureRange,value:number):string {
  return value<range.min?"최솟값 미만":value>range.max?"최댓값 초과":
    value<range.p10?"P10 미만":value>range.p90?"P90 초과":"P10–P90 구간";
}

/** 구간 밖 여부와 학습 기준 대비 차이로 고른다. 관측값 자체로 차이를 나누지 않는다. */
export function profileFeatureNames(model: ModelRevision, values: Record<string, number | null>, limit = 6): string[] {
  const ranges = trainingFeatureRanges(model);
  const priority = (name: string) => model.features.indexOf(name);
  const ranked = model.features.map(name => {
    const value = values[name];
    const median = ranges?.[name].p50 ?? referenceMedian(model, name);
    const range = ranges?.[name];
    const valid = finite(value) && median !== null;
    const difference = valid ? Math.abs(value - median) : 0;
    // 고정 구간에서는 학습 중앙값 대비 변화율을 쓴다. 큰 관측값이 자기 차이를 축소하지 않게 한다.
    const scale = range && range.p90 > range.p10 ? range.p90 - range.p10 : Math.abs(median ?? 0);
    return { name, outside: Boolean(range && valid && (value < range.p10 || value > range.p90)),
      // 폭도 중앙값도 0이면 배수는 정의되지 않는다. 0에서 벗어난 값끼리는 기존 표시 순서를 쓴다.
      zeroReferenceChange: scale === 0 && difference > 0,
      distance: scale > 0 ? difference / scale : 0 };
  });
  return ranked.sort((a, b) => {
    if (a.outside !== b.outside) return a.outside ? -1 : 1;
    if (a.zeroReferenceChange !== b.zeroReferenceChange) return a.zeroReferenceChange ? -1 : 1;
    if (a.distance !== b.distance) return a.distance > b.distance ? -1 : 1;
    return priority(a.name) - priority(b.name);
  }).slice(0, limit).map(item => item.name);
}


/** 두 관측의 변경을 학습 참고 폭과 비교한다. 다른 단위의 원시 차이로 순위를 정하지 않는다. */
export function changedFeatureNames(model:ModelRevision,current:Record<string,number|null|undefined>,
  prior:Record<string,number|null|undefined>) {
  const ranges=trainingFeatureRanges(model);
  const weight=(name:string)=>{
    const a=current[name], b=prior[name];
    if(!finite(a)||!finite(b))return Infinity;
    const range=ranges?.[name], median=referenceMedian(model,name);
    const scale=range&&range.p90>range.p10?range.p90-range.p10:Math.abs(median??0);
    return scale>0?Math.abs(a-b)/scale:median===null?0:Infinity;
  };
  return model.features.filter(name=>current[name]!==prior[name]).sort((a,b)=>{
    const left=weight(a),right=weight(b);
    return left===right?0:left>right?-1:1;
  });
}
