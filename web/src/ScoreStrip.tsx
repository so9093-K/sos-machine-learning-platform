/** 시간 순서로 놓인 점수 그래프에서 비교할 기록 하나를 고르는 띠. 버튼은 이웃한 기록으로, 그래프는 가리킨 위치로 옮긴다. */
import { useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { EChartsCoreOption } from "echarts";
import { DataChart } from "./DataChart";
import { PlotPointer } from "./PlotPointer";

/** position과 nearest는 그래프 안쪽의 0~1 위치와 기록 순번을 서로 바꾼다. 가리키는 동안 label은 그 기록의 내용을 보인다. */
export function ScoreStrip({ title, step, target, option, index, count, position, nearest, label, onSelect, leading = false }: {
  title: string; step: string; target: string; option: EChartsCoreOption; index: number; count: number;
  position: number; nearest: (ratio: number) => number; label: (index: number) => string; onSelect: (index: number) => void;
  /** 비교 화면의 맨 위에 놓여 위쪽 구분선이 필요 없는 띠. */
  leading?: boolean;
}) {
  const [hovered, setHovered] = useState<number | null>(null);
  return <div className={leading ? "day-strip group-strip" : "day-strip"}>
    <div className="day-strip-heading"><span>{title}</span>
      <div><button type="button" className="ghost" aria-label={"이전 " + step} disabled={index <= 0} onClick={() => onSelect(index - 1)}><ChevronLeft size={16} aria-hidden="true" /></button>
        <strong>{label(hovered ?? index)}</strong>
        <button type="button" className="ghost" aria-label={"다음 " + step} disabled={index >= count - 1} onClick={() => onSelect(index + 1)}><ChevronRight size={16} aria-hidden="true" /></button></div>
    </div>
    <div className="day-strip-plot"><DataChart option={option} ariaLabel={title} />
      <PlotPointer label={target + " 선택"} onMove={ratio => onSelect(nearest(ratio))} onHover={ratio => setHovered(ratio === null ? null : nearest(ratio))}>
        <i className="day-strip-selected" style={{ left: position * 100 + "%" }} />
      </PlotPointer></div>
  </div>;
}
