import { useRef, useState, type CSSProperties } from "react";
import { activityFeatureLabel } from "./ActivityFeatureLabels";
import { featureUnit, formatFeatureValue } from "./feature-format";
import { featureSliderStops, nearestStop, type FeatureRange } from "./feature-scale";

type Props = {
  name: string; value: string; dtype: string; range?: FeatureRange; reference?: string;
  changed: boolean; valid: boolean; onChange: (value: string) => void; onExact: () => void;
};

/** 학습 분위수는 편집의 참고점이다. 범위 밖의 입력도 정확한 값으로 편집할 수 있다. */
export function FeatureControl({ name, value, dtype, range, reference, changed, valid, onChange, onExact }: Props) {
  const label = activityFeatureLabel(name);
  const unit = featureUnit(name);
  const integer = /^U?Int/.test(dtype);
  const finite = value !== "null" && value.trim() !== "" && Number.isFinite(Number(value));
  const actual = finite ? Number(value) : null;
  const stops = range ? featureSliderStops(range, integer) : [];
  const movable = stops.length > 1;
  const position = (v: number) => nearestStop(stops, v) / (stops.length - 1) * 100;
  const outside = range && actual !== null && (actual < range.p10 || actual > range.p90);
  const format = (v: number) => formatFeatureValue(name, v);
  const [editing, setEditing] = useState(false);
  const editButton = useRef<HTMLButtonElement>(null);
  return <div className={"feature-control" + (changed ? " is-changed" : "")}>
    <div className="feature-control-head">
      <span className="feature-control-label" title={name}>{label}{changed && <small>변경</small>}</span>
      <div className="feature-control-edit">
      {changed && reference !== undefined && (value === "" || value === "null" || Number(value) !== Number(reference)) && <button type="button" className="ghost feature-reset"
        onClick={() => onChange(reference)} aria-label={label + " 학습 기준값 적용"} title="학습 기준값 적용">기준값</button>}
      {editing ? <label className="feature-exact"><input type="number" step={integer ? 1 : "any"} autoFocus aria-label={label + " 정확한 값" + (unit ? " (" + unit + ")" : "")}
        value={value === "null" ? "" : value} aria-invalid={!valid}
        onChange={e => onChange(e.target.value)} onBlur={() => setEditing(false)}
        onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); setEditing(false); requestAnimationFrame(() => editButton.current?.focus()); } }} />{unit && <span>{unit}</span>}</label>
        : <button type="button" className="ghost feature-value" ref={editButton} onClick={() => setEditing(true)}
          aria-label={label + " 정확한 값 편집"} title={actual === null ? undefined : String(actual) + (unit ? " " + unit : "")}>
          {actual !== null ? format(actual) : value === "null" ? "결측값" : "값 입력"} <span aria-hidden="true" className="feature-edit-icon">✎</span>
        </button>}
        <button type="button" className="ghost feature-detail" onClick={onExact} aria-label={label + " 상세 편집"} title="상세 편집">상세</button>
      </div>
    </div>
    {movable && actual !== null && <div className="feature-range">
      <div className="range-track">
        <span className="range-center" aria-hidden="true" style={{ left: position(range!.p50) + "%" }} />
        <input type="range" min={0} max={stops.length - 1} step={1} value={nearestStop(stops, actual)}
          aria-label={label + " 학습 분위수 범위에서 조절"} aria-valuetext={format(actual) + (outside ? " · 학습 구간 밖" : "")}
          onChange={e => onChange(String(stops[Number(e.target.value)]))} style={{ "--range-position": position(actual) + "%" } as CSSProperties} />
      </div>
      <div className="feature-range-labels">
        <span title={String(range!.p10)}><small>P10</small><strong>{format(range!.p10)}</strong></span>
        <i style={{ flexGrow: position(range!.p50) }} />
        <span title={String(range!.p50)}><small>중앙값</small><strong>{format(range!.p50)}</strong></span>
        <i style={{ flexGrow: 100 - position(range!.p50) }} />
        <span title={String(range!.p90)}><small>P90</small><strong>{format(range!.p90)}</strong></span>
      </div>
    </div>}
    {(!valid || outside || !movable) && <div className="feature-control-foot">
      {!valid ? <span className="range-outside">입력값 오류</span> : outside ? <span className="range-outside">{actual! < range!.p10 ? "P10 미만" : "P90 초과"}</span>
        : range ? <span>고정 구간 · 직접 입력</span> : <span>{reference !== undefined ? "학습 기준 " + format(Number(reference)) : "직접 입력"}</span>}
    </div>}
  </div>;
}
