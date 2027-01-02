/** 평소 기록과 고른 기록을 나란히 놓고, 고른 기록의 값을 그 자리에서 고치며 이상 점수와 예측 설명의 변화를 보는 실험. */
import { useMemo, useState, type CSSProperties } from "react";
import { ArrowRight, Play, RotateCcw } from "lucide-react";
import "./record-experiment.css";
import { useDirectScoring, type DirectScoringContext } from "./direct-scoring";
import { featureLabel, formatFeatureValue, isBinaryFeature, type FeaturePresentationContext } from "./feature-presentation";
import { contributionSteps, editedFeatures, numericFeatures, valueAt, valueRatio, type LinkedTotal, type NumericFeatures, type ValueScale } from "./record-experiment";
import type { ScoringObservations } from "./types";

type Row = ScoringObservations["items"][number];
const STEPS = 1000;
const multiplier = (value: number) => "\u00d7" + (2 ** value).toFixed(2);
/** 흐리게 표시할 작은 기여도. 같은 숫자는 같은 굵기가 되도록 ×0.99~×1.01로 적히는 값이다. */
const isSmall = (value: number) => Math.abs(Math.round(2 ** value * 100) - 100) <= 1;

/** 점수가 start에서 end로 움직인 구간. 위치는 log2(점수) 눈금이라 길이가 같으면 배수도 같다. */
function ContributionStep({ step: { start, end } = { start: 0, end: 0 }, at }: { step?: { start: number; end: number }; at: (value: number) => number }) {
  const left = at(Math.min(start, end));
  return <div aria-hidden="true">{start !== end && <i className={end > start ? "raises" : undefined}
    style={{ left: left + "%", width: at(Math.max(start, end)) - left + "%" }} />}</div>;
}

/** different는 두 기록의 차이가 큰 특성이며, 나머지를 흐리게 표시해 달라진 값을 먼저 읽게 한다.
 *  고른 기록이 바뀌면 key로 새로 시작한다. totals는 막대로 견줄 수 없어 머리글에 숫자로 두는 특성이고, links에 있으면 항목을 고칠 때 함께 바뀐다. */
export function RecordExperiment({ context, usual, record, sections, totals = [], links = [], scale, label, different, note, presentation, disabled, onOpenInput }: {
  context: DirectScoringContext; usual: { title: string; record: Row } | null; record: { title: string; record: Row };
  sections: readonly { title: string; names: readonly string[] }[]; totals?: readonly string[]; links?: readonly LinkedTotal[];
  scale: (name: string) => ValueScale; label?: (name: string, section: string) => string; different: readonly string[];
  note: string; presentation?: FeaturePresentationContext; disabled: boolean;
  onOpenInput: (record: Row, edited: NumericFeatures | null) => void;
}) {
  const { model } = context;
  const original = useMemo(() => numericFeatures(model, record.record.features), [model, record.record]);
  const typical = useMemo(() => usual && numericFeatures(model, usual.record.features), [model, usual?.record]);
  const [edits, setEdits] = useState<Record<string, number>>({});
  const features = useMemo(() => editedFeatures(original, edits, links), [original, edits, links]);
  const changed = Object.keys(edits).length > 0;
  // 평소 기록이 있으면 고치기 전에도 기록 점수의 예측 설명을 계산한다.
  const explained = typical !== null && model.algorithm === "isolation_forest";
  const scoring = useDirectScoring(context, changed || explained ? features : null, explained ? typical : null);
  const recorded = record.record.anomaly_score ?? null, usualScore = usual?.record.anomaly_score ?? null;
  // 새 점수가 오기 전에는 마지막 점수를 유지해 막대를 끄는 동안 숫자가 사라지지 않게 한다.
  const edited = changed ? scoring.current?.score ?? (scoring.live && !scoring.error ? scoring.latest?.score ?? recorded : null) : null;
  const score = changed ? edited : recorded;
  const integer = (name: string) => (model.runtime.feature_dtypes?.[model.features.indexOf(name)] ?? "").includes("Int");
  const text = (values: NumericFeatures, name: string) => {
    const value = values[name];
    return typeof value === "number" ? formatFeatureValue(name, value, Math.abs(value) < .1 ? 1 : 3, presentation) : "결측";
  };
  function change(name: string, value: number) {
    setEdits(previous => {
      const { [name]: _, ...rest } = previous;
      return value === original[name] ? rest : { ...rest, [name]: value };
    });
  }
  const track = usualScore !== null && recorded !== null && Math.abs(recorded - usualScore) > .01 ? { from: usualScore, to: recorded } : null;
  const at = track && score !== null ? Math.min(1, Math.max(0, (score - track.from) / (track.to - track.from))) : null;

  const contributions = scoring.current?.contributions ?? (scoring.error ? undefined : scoring.latest?.contributions);
  const shown = explained && scoring.live;
  const walk = contributions && contributionSteps(contributions.baseline, contributions.features,
    [...new Set([...totals, ...sections.flatMap(section => section.names), ...model.features])]);
  // 기록 점수까지를 항상 포함해 값을 고치는 동안 눈금이 움직이지 않게 한다.
  const reached = walk ? [walk.end, ...Object.values(walk.steps).flatMap(step => [step.start, step.end]), ...(recorded ? [Math.log2(recorded)] : [])] : [0];
  const low = Math.min(...reached), high = Math.max(...reached, (contributions?.baseline ?? 0) + .5), margin = (high - low) * .04;
  const along = (value: number) => (value - low + margin) / (high - low + 2 * margin) * 100;
  const lines = walk ? { "--usual": along(contributions!.baseline) + "%", "--score": along(walk.end) + "%" } as CSSProperties : undefined;

  return <div className="record-experiment" data-edited={changed || undefined} data-explained={shown || undefined} style={shown ? lines : undefined}>
    <div className="record-head">
      <span />
      <div className="day-panel-usual">{usual && <><h4>{usual.title}</h4><dl><div><dt>이상 점수</dt><dd>{usualScore?.toFixed(3) ?? "—"}</dd></div>
        {typical && totals.map(name => <div key={name}><dt>{featureLabel(name, presentation)}</dt><dd>{text(typical, name)}</dd></div>)}</dl></>}</div>
      <span />
      <div className="day-panel-event" aria-live="polite"><h4>{record.title}</h4><dl>
        <div><dt>이상 점수</dt><dd>{changed && recorded !== null && <s>{recorded.toFixed(3)}</s>}<strong>{score?.toFixed(3) ?? "—"}</strong></dd></div>
        {totals.map(name => <div key={name}><dt>{featureLabel(name, presentation)}</dt><dd>{text(features, name)}</dd></div>)}</dl></div>
      {shown && <div className="record-contribution-heading"><h4>예측 설명 <small>평소 대비 배수</small></h4><dl>
        <div><dt>이상 점수</dt><dd>{walk ? multiplier(walk.end - contributions!.baseline) : "—"}</dd></div>
        {totals.map(name => <div key={name}><dt>{featureLabel(name, presentation)}</dt><dd>{walk ? multiplier(contributions!.features[name] ?? 0) : "—"}</dd></div>)}</dl></div>}
      {track && <div className="record-track" aria-hidden="true"><i style={{ left: (at ?? 1) * 100 + "%" }} data-pending={at === null || undefined} /></div>}
      {shown && walk && totals.length > 0 && <div className="record-contribution record-contribution-totals">
        <ContributionStep step={{ start: contributions!.baseline, end: walk.steps[totals[totals.length - 1]].end }} at={along} /></div>}
    </div>
    {sections.map(section => <div className="record-section" key={section.title} role="group" aria-label={section.title}>
      <h5>{section.title}</h5>
      {section.names.map(name => {
        const title = label ? label(name, section.title) : featureLabel(name, presentation), full = featureLabel(name, presentation);
        const value = features[name] ?? 0, usualValue = typical?.[name] ?? null, range = scale(name), isEdited = name in edits;
        return <div className="record-row" key={name} data-similar={different.length > 0 && !different.includes(name) && !isEdited || undefined} data-edited={isEdited || undefined}>
          <span>{title}</span>
          <div className="record-value record-value-usual" data-empty={!usualValue || undefined}>{typical && <>
            <div><i style={{ width: valueRatio(usualValue ?? 0, range) * 100 + "%" }} /></div><strong>{text(typical, name)}</strong></>}</div>
          {isEdited ? <button type="button" className="ghost" disabled={disabled} title="기록 값 복원" aria-label={full + " 기록 값 복원"}
            onClick={() => change(name, original[name] ?? 0)}><RotateCcw size={14} aria-hidden="true" /></button>
            : usualValue !== null && usualValue !== original[name] ? <button type="button" className="ghost" disabled={disabled} title="평소 값 적용" aria-label={full + " 평소 값 적용"}
              onClick={() => change(name, usualValue)}><ArrowRight size={14} aria-hidden="true" /></button> : <span />}
          <div className="record-value record-value-event" data-empty={!value || undefined}>
            <div><i style={{ width: valueRatio(value, range) * 100 + "%" }} />
              <input type="range" min={0} max={isBinaryFeature(name, presentation) ? 1 : STEPS} step={1} disabled={disabled}
                value={isBinaryFeature(name, presentation) ? value : Math.round(valueRatio(value, range) * STEPS)} aria-label={full} aria-valuetext={text(features, name)}
                onChange={event => change(name, isBinaryFeature(name, presentation) ? Number(event.target.value) : valueAt(Number(event.target.value) / STEPS, range, integer(name)))} /></div>
            <strong>{text(features, name)}</strong></div>
          {shown && <div className="record-contribution">{walk && <><ContributionStep step={walk.steps[name]} at={along} />
            <strong data-small={isSmall(contributions!.features[name] ?? 0) || undefined}>{multiplier(contributions!.features[name] ?? 0)}</strong></>}</div>}
        </div>;
      })}
    </div>)}
    <div className="record-actions"><small>{note}</small>
      <div>{scoring.error && <span role="alert">{scoring.error}</span>}
        {changed && <button type="button" className="ghost" disabled={disabled} onClick={() => setEdits({})}><RotateCcw size={14} aria-hidden="true" /> 전체 복원</button>}
        {scoring.cancel && <button type="button" className="ghost" onClick={scoring.cancel}>취소</button>}
        {changed && !scoring.live && <button type="button" disabled={disabled || scoring.calculating || scoring.current !== null} onClick={() => void scoring.calculate()}>
          <Play size={14} aria-hidden="true" /> {scoring.calculating ? "계산 중" : "점수 계산"}</button>}
        <button type="button" className="secondary" disabled={disabled} onClick={() => onOpenInput(record.record, changed ? features : null)}>전체 입력 <ArrowRight size={14} aria-hidden="true" /></button></div></div>
  </div>;
}
