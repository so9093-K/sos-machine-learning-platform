import { featureLabel, featureUnit, formatFeatureValue, type FeaturePresentationContext } from "./feature-presentation";
import type { CSSProperties } from "react";
import { featureSliderStops, nearestStop, type FeatureRange } from "./feature-scale";

type Props = {
  name: string; presentation?: FeaturePresentationContext; value: string; dtype: string; range?: FeatureRange; reference?: string;
  onChange: (value: string) => void; showIdentity?: boolean;
};

/** 현재 행의 보조 조절기. 숫자 입력 자체는 행에서 한 번만 제공한다.
 * 학습 분위수는 편집 참고점이며 모델 입력의 허용 범위를 의미하지 않는다.
 */
export function FeatureReferenceControl({ name, value, dtype, range, reference, onChange, showIdentity = true, presentation }: Props) {
  const label = featureLabel(name,presentation);
  const unit = featureUnit(name,presentation);
  const actual = value.trim() !== "" && value !== "null" && Number.isFinite(Number(value)) ? Number(value) : null;
  const stops = range ? featureSliderStops(range, /^U?Int/.test(dtype)) : [];
  const movable = stops.length > 1;
  const position = (v: number) => nearestStop(stops, v) / (stops.length - 1) * 100;
  const outside = range && actual !== null && (actual < range.p10 || actual > range.p90);
  const format = (v: number) => formatFeatureValue(name, v,4,presentation);
  return <div className="feature-reference">
    <div className="feature-reference-heading">
      {showIdentity ? <span>{name} · {dtype}{unit ? " · " + unit : ""}</span> : <span>학습 참고 범위</span>}
      {reference !== undefined && <button type="button" className="ghost"
        onClick={() => onChange(reference)}>학습 중앙값 적용 · {format(Number(reference))}</button>}
    </div>
    {range && <div className="feature-reference-values">
      <span>P10 <strong title={String(range.p10)}>{format(range.p10)}</strong></span>
      <span>P50 <strong title={String(range.p50)}>{format(range.p50)}</strong></span>
      <span>P90 <strong title={String(range.p90)}>{format(range.p90)}</strong></span>
    </div>}
    {movable && actual !== null && <div className="feature-range">
      <div className="range-track">
        <span className="range-center" aria-hidden="true" style={{ left: position(range!.p50) + "%" }} />
        <input type="range" min={0} max={stops.length - 1} step={1} value={nearestStop(stops, actual)}
          aria-label={label + " 학습 분위수 참고 조절"} aria-valuetext={format(actual) + (outside ? " · 학습 구간 밖" : "")}
          onChange={e => onChange(String(stops[Number(e.target.value)]))} style={{ "--range-position": position(actual) + "%" } as CSSProperties} />
      </div>
    </div>}
    {outside && <small className="muted">학습 참고 구간 밖</small>}
    {!range && reference === undefined && <small className="muted">이 특성의 학습 참고값이 제공되지 않았습니다.</small>}
  </div>;
}
