/** 주소를 고치면서 분류 모델의 점수와 영향을 준 글자를 바로 보는 Playground. 모델·입력 출처는 ModelExperience가 관리한다. */
import { useEffect, useState, type CSSProperties } from "react";
import { ArrowRight, Check, Play, RotateCcw } from "lucide-react";
import { AddressExamples, START_ADDRESS } from "./AddressExamples";
import { AddressField, AddressText } from "./AddressText";
import { addressParts, addressSegments, alignImpacts } from "./address-parts";
import { useDirectScoring, valuesKey, type DirectResult } from "./direct-scoring";
import { sourceLabel } from "./playground-input-contract";
import { ScoreExplanation } from "./ScoreExplanation";
import type { ModelLabPlaygroundProps } from "./ModelLabPlayground";

/** 가장 진한 색에 해당하는 글자별 기여도(log-odds). 주소를 바꿔도 같은 색이 같은 크기를 뜻하게 고정한다. */
const IMPACT_SCALE = .8;
const TRAIL_DELAY_MS = 900, TRAIL_LIMIT = 12, SEGMENT_LIMIT = 10;
type Step = { url: string; score: number };
/** 점수에 따라 이어지는 색의 막대. 분류 기준 앞뒤에서 색이 갑자기 바뀌지 않는다. */
const scoreBar = (score: number): CSSProperties => ({ width: score * 100 + "%",
  background: "color-mix(in oklab,var(--sos-chart-negative) " + score * 100 + "%,var(--sos-chart-positive))" });

export function ClassificationPlayground({ model, canRun, canCancel, canInfer, endpoint, selection, sourcePicker, onRecheckEndpoint,
  onBackToAnalysis, onAnalyze, onBusyChange, onLatestRun, onActiveOrigin }: ModelLabPlaygroundProps) {
  const name = model.features[0], source = selection.input;
  const initial = source?.fields[name] ?? (selection.mode === "reference" ? START_ADDRESS : "");
  const classification = model.runtime.classification;
  const threshold = classification?.threshold ?? NaN, labels = classification?.labels ?? ["", ""];
  const [input, setInput] = useState(initial);
  const [trail, setTrail] = useState<Step[]>([]);
  const [focus, setFocus] = useState<number | null>(null);
  const valid = addressParts(input) !== null;
  const scoring = useDirectScoring({ model, endpoint, canInfer, canRun, canCancel, onRecheckEndpoint, onBusyChange }, valid ? { [name]: input } : null);
  const { current, latest, live, calculating } = scoring;
  useEffect(() => { onActiveOrigin?.(source ?? null); }, [source, onActiveOrigin]);
  useEffect(() => {
    setInput(initial);
    if (source?.originalScore == null) return;
    const features = { [name]: initial };
    scoring.remember({ key: valuesKey(model, features), features, score: source.originalScore, predicted: source.predictedClass, stored: true });
  }, [selection.id]);
  useEffect(() => {
    onLatestRun(current ? { modelRevisionId: model.id, features: current.features, score: current.score } : null);
    if (!current) return;
    // 입력하는 도중의 주소가 아니라 잠시 멈춘 주소만 남긴다.
    const timer = window.setTimeout(() => setTrail(previous => previous.some(step => step.url === input) ? previous
      : [{ url: input, score: current.score }, ...previous].slice(0, TRAIL_LIMIT)), TRAIL_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [current]);

  // 새 결과가 오기 전에는 마지막 결과를 유지해 글자를 고치는 동안 화면이 깜빡이지 않게 한다.
  const shown: DirectResult | null = valid ? current ?? (live && !scoring.error ? latest : null) : null;
  const explanation = shown?.explanation, analysed = shown ? String(shown.features[name]) : "";
  const impacts = explanation ? alignImpacts(input, analysed, explanation.characters) : [];
  const parts = explanation && addressSegments(analysed, explanation.characters, SEGMENT_LIMIT);
  const focused = current && focus !== null ? parts?.segments[focus] : undefined;
  const predicted = shown ? shown.predicted ?? (shown.score >= threshold ? 1 : 0) : null;
  const datasetId = source && "scoreReference" in source ? source.scoreReference.dataset_id : source && "datasetId" in source ? source.datasetId : undefined;

  return <div className="address-lab">
    <section className="address-editor" aria-label="주소 실험">
      <div className="address-editor-heading"><h3>주소</h3>
        {source && <span className="muted">{sourceLabel(source)}</span>}
        <div>{source && "scoreReference" in source && !source.scoreReference.recordsOnly && <button type="button" className="ghost"
          onClick={() => onBackToAnalysis(source.scoreReference.id, source.rowIndex)}>원본 분석 <ArrowRight size={14} aria-hidden="true" /></button>}
          <button type="button" className="ghost" disabled={input === initial || calculating} onClick={() => setInput(initial)}><RotateCcw size={14} aria-hidden="true" /> 복원</button>
          <button type="button" className="ghost" onClick={() => onAnalyze(datasetId)}>데이터 분석 <ArrowRight size={14} aria-hidden="true" /></button></div></div>
      <AddressField value={input} impacts={impacts} scale={IMPACT_SCALE} focus={focused ? [focused.from, focused.to] : null} invalid={input !== "" && !valid} disabled={calculating}
        onChange={setInput} onSubmit={live ? undefined : () => void scoring.calculate()} />
      <div className="address-score" data-empty={!shown || undefined}>
        <div className="address-score-value" aria-live="polite"><span>{labels[1]} 점수</span><strong title={shown ? String(shown.score) : undefined}>{shown ? shown.score.toFixed(3) : "—"}</strong>
          {predicted !== null && <em>분류 · {labels[predicted]}</em>}</div>
        {explanation && parts && shown ? <ScoreExplanation baseline={explanation.baseline} parts={parts} score={shown.score} threshold={threshold} target={labels[1]} onFocus={setFocus} /> : <>
        <div className="address-score-track" aria-hidden="true">
          {threshold <= 1 && <i className="address-score-threshold" style={{ left: threshold * 100 + "%" }} />}
          {shown && <b style={scoreBar(shown.score)} />}
        </div>
        <div className="address-score-notes"><span>0</span>{threshold <= 1 && <span>{labels[1]} 분류 기준 {threshold.toFixed(3)}</span>}</div></>}
      </div>
      <div className="address-editor-actions">
        {input !== "" && !valid && <span className="muted">입력 형식 · http:// 또는 https:// 주소</span>}
        {scoring.error && <p role="alert">{scoring.error}</p>}
        <div>{current?.job && <span className="muted"><Check size={14} aria-hidden="true" /> 저장됨</span>}
          {scoring.cancel && <button type="button" className="ghost" onClick={scoring.cancel}>취소</button>}
          {live ? current && !current.job && <button type="button" className="ghost" disabled={calculating} title="입력과 결과를 작업 이력에 저장"
            onClick={() => void scoring.calculate()}>{calculating ? "저장 중" : "실험 저장"}</button>
            : <button type="button" disabled={!valid || calculating || Boolean(current && !current.stored)} onClick={() => void scoring.calculate()}>
              <Play size={14} aria-hidden="true" /> {calculating ? "계산 중" : "점수 계산"}</button>}</div>
      </div>
    </section>
    <div className="address-lists">
      <AddressExamples model={model} selected={input} disabled={calculating} onPick={setInput}>
        {sourcePicker(calculating, source ? sourceLabel(source) : "직접 입력", source ? "observation" : "manual")}</AddressExamples>
      <section className="address-trail" aria-label="실험 기록">
        <h3>실험 기록</h3>
        {trail.length > 0 ? <ol>{trail.map(step => <li key={step.url}><button type="button" className="ghost address-option" aria-pressed={step.url === input}
          disabled={calculating} onClick={() => setInput(step.url)}>
          <AddressText value={step.url} /><span className="address-step-score"><i aria-hidden="true"><b style={scoreBar(step.score)} /></i>
            <strong>{step.score.toFixed(3)}</strong></span></button></li>)}</ol>
          : <p className="muted">점수를 계산한 주소</p>}
      </section>
    </div>
  </div>;
}
