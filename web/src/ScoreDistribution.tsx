import { useId } from "react";
import { histogramBinStart } from "./score-distribution";

export const scoreText = (value: number) => value.toLocaleString("ko-KR", { maximumFractionDigits: 6 });
type Histogram = { edges: number[]; counts: number[] };
type Marker = { label: string; score: number; kind?: "current" | "comparison" | "threshold" };

/** 동일 구간의 실제 집계와 선택 점수 위치. 마우스·키보드 모두 같은 구간을 선택한다. */
export function ScoreDistribution({ histogram, markers = [], selectedBin, onSelect, highlightAbove, label = "점수 분포", compact = false }: {
  histogram: Histogram; markers?: Marker[]; selectedBin?: number; highlightAbove?: number; onSelect?: (bin: number) => void;
  label?: string; compact?: boolean;
}) {
  const id = useId();
  const { edges, counts } = histogram;
  const maxCount = Math.max(...counts, 1);
  const left = edges[0], right = edges[edges.length - 1];
  const min = Math.min(left, ...markers.map(item => item.score));
  const max = Math.max(right, ...markers.map(item => item.score));
  const position = (score: number) => (score - min) / (max - min) * 100;
  return <figure className={"score-distribution" + (compact ? " compact" : "")} aria-labelledby={id}>
    <figcaption id={id}><strong>{label}</strong><small>{counts.reduce((sum, count) => sum + count, 0).toLocaleString("ko-KR")}건</small></figcaption>
    <div className="score-distribution-chart" aria-label={label}>
      {counts.map((count, i) => {
        const style = { left: position(edges[i]) + "%", width: (position(edges[i + 1]) - position(edges[i])) + "%" };
        const title = scoreText(edges[i]) + "–" + scoreText(edges[i + 1]) + " · " + count.toLocaleString("ko-KR") + "건" +
          (count && onSelect ? " · 순위 " + (histogramBinStart(counts, i) + 1).toLocaleString("ko-KR") + "부터" : "");
        const bar = <span className="score-bin-bar" style={{ height: count / maxCount * 100 + "%" }} />;
        return onSelect ? <button key={i} type="button" className="score-bin" style={style} title={title}
          aria-label={title} aria-pressed={selectedBin === i} disabled={!count} onClick={() => onSelect(i)}>{bar}</button>
          : <div key={i} className={"score-bin" + (selectedBin === i ? " is-highlighted" : highlightAbove !== undefined && edges[i] >= highlightAbove ? " is-tail" : "")} style={style} title={title}>{bar}</div>;
      })}
      {markers.map((mark, i) => <span key={i} aria-hidden="true" className={"score-marker " + (mark.kind ?? "current")}
        style={{ left: position(mark.score) + "%" }} />)}
    </div>
    <div className="score-distribution-axis"><span>{scoreText(min)}</span><span>이상 점수 →</span><span>{scoreText(max)}</span></div>
    {markers.length > 0 && <div className="score-distribution-markers">{markers.map((mark, i) =>
      <span key={i}><i className={mark.kind ?? "current"} />{mark.label} <strong>{scoreText(mark.score)}</strong></span>)}</div>}
  </figure>;
}
