/** 고른 날짜의 지역별 최대 수요. 지역을 고르면 아래 곡선과 예측 설명이 그 지역의 값으로 바뀐다. */
import type { ModelRevision } from "./types";
import { quantity, signed } from "./demand-quantity";

/** values와 altered는 [지역][시각]의 예측값이며 계산하기 전에는 null이다. */
export function DemandRegions({ model, names, values, altered, region, onSelect }: {
  model: ModelRevision; names: readonly string[]; values: number[][] | null; altered: number[][] | null; region: number; onSelect: (region: number) => void;
}) {
  const { label, unit, hourly } = quantity(model);
  return <div className="demand-regions" role="group" aria-label="지역">
    <p>지역별 최대 {label}({unit})</p>
    <div>{names.map((name, index) => {
      const before = values && Math.max(...values[index]), after = altered && Math.max(...altered[index]);
      const change = before && after ? (after / before - 1) * 100 : null;
      return <button key={name} type="button" className="ghost" aria-pressed={index === region} disabled={before === null} onClick={() => onSelect(index)}>
        <span>{name}</span><strong>{before === null ? "—" : hourly(after ?? before)}</strong>
        <small>{change === null ? "" : signed(change, Math.abs(change).toFixed(1) + "%")}</small></button>;
    })}</div>
  </div>;
}
