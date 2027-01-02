/** 그래프를 끌어 시각이나 날짜를 고르는 공통 조작 영역. */
import type { PointerEvent, ReactNode } from "react";

/** 그래프 안쪽 좌우 여백. 시각 표시선·눈금과 같은 값을 사용한다. */
export const PLOT = { left: 42, right: 10 };

/** 그래프 위의 위치를 0~1 비율로 읽는다. 누른 채 움직이는 동안 이어서 전달한다. */
export function PlotPointer({ label, onMove, onHover, children }: {
  label: string; onMove: (ratio: number) => void; onHover?: (ratio: number | null) => void; children?: ReactNode;
}) {
  function ratio(event: PointerEvent<HTMLDivElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    return Math.min(1, Math.max(0, (event.clientX - box.left) / box.width));
  }
  return <div className="day-plot-pointer" title={label} style={{ left: PLOT.left, right: PLOT.right }}
    onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); onMove(ratio(event)); }}
    onPointerMove={event => { const at = ratio(event); onHover?.(at); if (event.buttons) onMove(at); }}
    onPointerLeave={() => onHover?.(null)}>{children}</div>;
}
