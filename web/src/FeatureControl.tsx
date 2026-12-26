import { useState, type CSSProperties } from "react";
import { activityFeatureLabel } from "./ActivityFeatureLabels";
import { featureUnit, formatFeatureValue } from "./feature-format";

type Range = { p10: number; p50: number; p90: number };
type Props = {
  name: string; value: string; dtype: string; range?: Range; reference?: string;
  changed: boolean; valid: boolean; onChange: (value: string) => void; onExact: () => void;
};

/** 학습 분위수는 편집의 참고점이다. 범위 밖의 입력도 정확한 값으로 편집할 수 있다. */
export function FeatureControl({ name, value, dtype, range, reference, changed, valid, onChange, onExact }: Props) {
  const label = activityFeatureLabel(name);
  const unit = featureUnit(name);
  const integer = /^U?Int/.test(dtype);
  const finite = value !== "null" && value.trim() !== "" && Number.isFinite(Number(value));
  const actual = finite ? Number(value) : null;
  const low = range ? integer ? Math.ceil(range.p10) : range.p10 : 0;
  const high = range ? integer ? Math.floor(range.p90) : range.p90 : 0;
  const span = high - low;
  const movable = !!range && Number.isFinite(span) && span > 0 && (integer ? Number.isSafeInteger(low) && Number.isSafeInteger(high) : true);
  const position = movable && actual !== null ? Math.max(0, Math.min(100, (actual - low) / span * 100)) : 0;
  const outside = range && actual !== null && (actual < range.p10 || actual > range.p90);
  const format = (v: number) => formatFeatureValue(name, v);
  const [editing, setEditing] = useState(false);
  return <div className={"feature-control" + (changed ? " is-changed" : "")}>
    <div className="feature-control-head">
      <span title={name}>{label}{changed && <small>수정됨</small>}</span>
      <div className="feature-control-edit">
      {changed && reference !== undefined && (value === "" || value === "null" || Number(value) !== Number(reference)) && <button type="button" className="ghost feature-reset"
        onClick={() => onChange(reference)} aria-label={label + " 학습 기준값 적용"} title="학습 기준값 적용">↶</button>}
      {editing ? <label className="feature-exact"><input type="number" step={integer ? 1 : "any"} autoFocus aria-label={label + " 정확한 값" + (unit ? " (" + unit + ")" : "")}
        value={value === "null" ? "" : value} aria-invalid={!valid}
        onChange={e => onChange(e.target.value)} onBlur={() => setEditing(false)}
        onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); } }} />{unit && <span>{unit}</span>}</label>
        : <button type="button" className="ghost feature-value" onClick={() => setEditing(true)}
          aria-label={label + " 정확한 값 편집"} title={actual === null ? undefined : String(actual) + (unit ? " " + unit : "")}>
          {actual !== null ? format(actual) : value === "null" ? "결측값" : "값 입력"} <span aria-hidden="true">✎</span>
        </button>}
        <button type="button" className="ghost feature-detail" onClick={onExact} aria-label={label + " 상세 편집"} title="상세 편집">⋯</button>
      </div>
    </div>
    {movable && actual !== null && <div className="feature-range">
      <div className="range-track">
        <span className="range-center" aria-hidden="true" style={{ left: Math.max(0, Math.min(100, (range!.p50 - low) / span * 100)) + "%" }} />
        <input type="range" min={low} max={high} step={integer ? 1 : "any"} value={actual === null ? (low + span / 2) : Math.min(high, Math.max(low, actual))}
          aria-label={label + " 학습 분위수 범위에서 조절"} aria-valuetext={actual === null ? "값 없음" : format(actual) + (outside ? " · 학습 구간 밖" : "")}
          onChange={e => onChange(e.target.value)} style={{ "--range-position": position + "%" } as CSSProperties} />
      </div>
      <div className="range-labels"><span title={String(range!.p10)}>P10 · {format(range!.p10)}</span><span title={String(range!.p50)}>P50 · {format(range!.p50)}</span><span title={String(range!.p90)}>P90 · {format(range!.p90)}</span></div>
    </div>}
    {(!valid || outside || !movable) && <div className="feature-control-foot">
      {!valid ? <span className="range-outside">유효한 입력값 필요</span> : outside ? <span className="range-outside">{actual! < range!.p10 ? "P10 미만" : "P90 초과"}</span>
        : range ? <span>학습 중간 구간 고정 · 직접 편집</span> : <span>{reference !== undefined ? "학습 기준 " + format(Number(reference)) : "직접 입력"}</span>}
    </div>}
  </div>;
}
