import {scoreScaleLabel} from "./display-format";
import { useId } from "react";
import { histogramBinOfScore, histogramBinStart } from "./score-distribution";

export const scoreText = (value: number) => value !== 0 && Math.abs(value) < 0.000001
  ? value.toExponential(3) : value.toLocaleString("ko-KR", { maximumFractionDigits: 6 });
const axisText = (value: number) => value !== 0 && Math.abs(value) < 0.0001
  ? value.toExponential(2) : value.toLocaleString("ko-KR", { maximumSignificantDigits: 4 });

export function ScoreMeaning({scale}:{scale?:unknown}={}) {
  return <details className="score-meaning"><summary>이상 점수 정보</summary>
    <p>{scoreScaleLabel(scale)?scoreScaleLabel(scale)+" · ":""}학습 패턴 대비 이례성의 상대적 지표. 동일 모델의 점수끼리 비교하며, 판정 기준을 적용해 검토 대상을 선별합니다.</p>
  </details>;
}
type Histogram = { edges: number[]; counts: number[] };
type Marker = { label: string; shortLabel?: string; score: number; kind?: "current" | "comparison" | "threshold" };

/** 동일 구간의 실제 집계와 선택 점수 위치. 마우스·키보드 모두 같은 구간을 선택한다. */
export function ScoreDistribution({ histogram, markers = [], selectedBin, onSelect, highlightAbove, label = "점수 분포", compact = false, directMarkers = false, showCurrentContext = true, showLegend = true, rankRange, axisLabel }: {
  histogram: Histogram; markers?: Marker[]; selectedBin?: number; highlightAbove?: number; onSelect?: (bin: number) => void;
  label?: string; compact?: boolean; directMarkers?: boolean; showCurrentContext?: boolean; showLegend?: boolean;
  rankRange?: {start:number;count:number};
  axisLabel?: string;
}) {
  const id = useId();
  const { edges, counts } = histogram;
  const maxCount = Math.max(...counts, 1);
  const left = edges[0], right = edges[edges.length - 1];
  const min = Math.min(left, ...markers.map(item => item.score));
  const max = Math.max(right, ...markers.map(item => item.score));
  const position = (score: number) => (score - min) / (max - min) * 100;
  const current = markers.find(mark => !mark.kind || mark.kind === "current");
  const currentBin = current ? histogramBinOfScore(edges, current.score) : -1;
  return <figure className={"score-distribution" + (compact ? " compact" : "") + (directMarkers ? " with-direct-markers" : "") + (rankRange?" with-rank-scope":"")} aria-labelledby={id}>
    <figcaption id={id}><strong>{label}</strong><small>{counts.reduce((sum, count) => sum + count, 0).toLocaleString("ko-KR")}건</small></figcaption>
    <div className="score-distribution-chart" aria-label={label}>
    {directMarkers && markers.length > 0 && <div className="score-direct-marker-band" data-count={markers.length} aria-hidden="true">
      {markers.map((marker,index) => <span key={index} className={"score-direct-marker " + (marker.kind ?? "current")}
        style={{left: `clamp(${marker.shortLabel ? 28 : 14}px, ${position(marker.score)}%, calc(100% - ${marker.shortLabel ? 28 : 14}px))`, top: (marker.kind === "comparison" ? 26 : 0) + "px"}}>
        {marker.shortLabel ?? (marker.kind === "comparison" ? "A" : markers.some(item=>item.kind==="comparison") ? "B" : "현재")}
      </span>)}
    </div>}
      {counts.map((count, i) => {
        const style = { left: position(edges[i]) + "%", width: (position(edges[i + 1]) - position(edges[i])) + "%" };
        const binStart=histogramBinStart(counts,i);
        const inRange=rankRange?Math.max(0,Math.min(binStart+count,rankRange.start+rankRange.count)-Math.max(binStart,rankRange.start)):0;
        const title = scoreText(edges[i]) + "–" + scoreText(edges[i + 1]) + " · " + count.toLocaleString("ko-KR") + "건" +
          (count && onSelect ? " · 순위 " + (binStart + 1).toLocaleString("ko-KR") + "부터" : "")+
          (rankRange?" · 탐색 "+inRange.toLocaleString("ko-KR")+"건":"");
        const bar = <span className={"score-bin-bar" + (!rankRange&&currentBin===i?" is-current-bin":"")} style={{ height: count / maxCount * 100 + "%" }}>
          {count>0&&inRange>0&&<i className="score-bin-scope" style={{height:inRange/count*100+"%"}}/>}
        </span>;
        return onSelect ? <button key={i} type="button" className="score-bin" style={style} title={title}
          aria-label={title} aria-pressed={selectedBin === i} disabled={!count} onClick={() => onSelect(i)}>{bar}</button>
          : <div key={i} className={"score-bin" + (selectedBin === i ? " is-highlighted" : highlightAbove !== undefined && edges[i] >= highlightAbove ? " is-tail" : "")} style={style} title={title}>{bar}</div>;
      })}
      {markers.map((mark, i) => <span key={i} aria-hidden="true" className={"score-marker " + (mark.kind ?? "current")}
        style={{ left: position(mark.score) + "%" }} />)}
    </div>
    <div className="score-distribution-axis"><span title={String(min)}>{axisText(min)}</span><span>{axisLabel ?? (directMarkers ? "높을수록 이례적 →" : "이상 점수")}</span><span title={String(max)}>{axisText(max)}</span></div>
    {showLegend && markers.length > 0 && <div className="score-distribution-markers">{markers.map((mark, i) =>
      <span key={i}><i className={mark.kind ?? "current"} />{mark.label} <strong>{scoreText(mark.score)}</strong></span>)}</div>}
    {compact && showCurrentContext && currentBin >= 0 && <div className="score-current-context"><span>현재 점수 구간</span>
      <strong title={String(edges[currentBin]) + "–" + String(edges[currentBin + 1])}>{scoreText(edges[currentBin])}–{scoreText(edges[currentBin + 1])}</strong>
      <span>{counts[currentBin].toLocaleString("ko-KR")}건</span></div>}
  </figure>;
}
