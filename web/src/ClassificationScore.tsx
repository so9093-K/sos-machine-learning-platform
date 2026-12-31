import { scoreText } from "./ScoreDistribution";

/** 대상 클래스 점수와 실제 모델 기준은 동일 척도에 둔다. 범위 밖 기준을 1로 잘못 표시하지 않는다. */
export function ClassificationScore({score,threshold,target,prior,priorLabel="이전"}:{
  score:number;threshold:number;target:string;prior?:number;priorLabel?:string
}) {
  const hasThreshold=Number.isFinite(threshold);
  const inRange=hasThreshold&&threshold>=0&&threshold<=1;
  const distance=score-threshold;
  const thresholdText=threshold>1?"1 초과":scoreText(threshold);
  return <div className="classification-axis-card" aria-label={target+" 점수와 모델 기준"}>
    <div className="classification-axis-heading"><span>{target} 점수</span><strong title={String(score)}>{scoreText(score)}</strong></div>
    <div className="classification-axis-track" aria-hidden="true">
      {inRange&&<div className="classification-axis-zone" style={{left:(threshold*100)+"%"}}/>}
      {inRange&&<span className="classification-axis-marker threshold" style={{left:(threshold*100)+"%"}}/>}
      {prior!==undefined&&<span className="classification-axis-marker prior" style={{left:(prior*100)+"%"}}/>}
      <span className="classification-axis-marker current" style={{left:(score*100)+"%"}}/>
    </div>
    <div className="classification-axis-labels" aria-hidden="true"><span>0</span><span>1</span></div>
    <div className="classification-axis-legend">
      <span><i className="current"/> 현재 {scoreText(score)}</span>
      {prior!==undefined&&<span><i className="prior"/> {priorLabel} {scoreText(prior)}</span>}
      {hasThreshold&&<span title={String(threshold)}><i className="threshold"/> 모델 기준 {thresholdText}</span>}
    </div>
    {inRange&&<p className="muted">기준 대비 <strong title={String(distance)}>{distance>0?"+":""}{scoreText(distance)}</strong></p>}
    {hasThreshold&&threshold>1&&<p className="muted">현재 모델 기준은 점수 범위보다 높습니다.</p>}
  </div>;
}
