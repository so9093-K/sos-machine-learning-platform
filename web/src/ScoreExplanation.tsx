/** 분류 점수가 정해진 과정. 기본값에서 시작해 주소의 구간마다 점수가 움직인 만큼을 이어 표시한다.
 *  선형 모델의 실제 계산이므로 마지막 위치는 근사가 아니라 모델의 점수와 같다. */
import type { CSSProperties } from "react";
import "./score-explanation.css";
import type { AddressSegments } from "./address-parts";

/** 주소를 바꿔도 같은 길이가 같은 크기를 뜻하도록 고정한 눈금(log-odds). 벗어나는 값이 있을 때만 넓힌다. */
const RANGE = [-5, 9] as const;
const TICKS = [.001, .01, .1, .5, .9, .99, .999, .9999];
const MAIN_TICKS = new Set([.01, .5, .99]);
const logOdds = (score: number) => Math.log(score / (1 - score));
const scoreAt = (value: number) => 1 / (1 + Math.exp(-value));
const signed = (value: number) => (value < 0 ? "\u2212" : "+") + Math.abs(value).toFixed(2);

/** onFocus는 가리킨 구간의 순번을 전달한다. 가리킨 채 주소가 바뀌면 같은 행의 새 구간을 가리키도록 위치 대신 순번을 쓴다. */
export function ScoreExplanation({ baseline, parts: { segments, rest }, score, threshold, target, onFocus }: {
  baseline: number; parts: AddressSegments; score: number; threshold: number; target: string;
  onFocus: (index: number | null) => void;
}) {
  let total = baseline;
  const steps = [...segments.map(({ text, value }) => ({ label: text, value, joined: false })),
    ...(rest ? [{ label: "나머지 " + rest.count + "개 구간", value: rest.value, joined: true }] : [])]
    .map(step => { const start = total; total += step.value; return { ...step, start, end: total }; });
  const reached = [baseline, ...steps.map(step => step.end)];
  const min = Math.min(RANGE[0], ...reached), max = Math.max(RANGE[1], ...reached);
  const at = (value: number) => (value - min) / (max - min) * 100 + "%";
  const limit = threshold > 0 && threshold < 1 ? logOdds(threshold) : null;
  const shownLimit = limit !== null && limit > min && limit < max ? limit : null;

  return <section className="score-explanation" aria-label="예측 설명">
    <div className="score-explanation-heading"><h4>예측 설명</h4><small>구간별 기여도 · 로그 오즈</small>
      <div className="address-impact-legend"><span><i className="raises" />점수 증가</span><span><i />점수 감소</span></div></div>
    <div className="score-explanation-plot">
      <div className="score-explanation-scale" aria-hidden="true">
        {TICKS.map(tick => ({ tick, value: logOdds(tick) })).filter(({ value }) => value >= min && value <= max).map(({ tick, value }) =>
          <i key={tick} style={{ left: at(value) }} data-minor={!MAIN_TICKS.has(tick) || undefined}><span>{tick}</span></i>)}
        {shownLimit !== null && <b style={{ left: at(shownLimit) }}><span>{target} 분류 기준 {threshold.toFixed(3)}</span></b>}
      </div>
      <ol onPointerLeave={() => onFocus(null)}>
        <li className="score-explanation-end"><span>기본값</span><div><em style={{ left: at(baseline) }} /></div><strong>{scoreAt(baseline).toFixed(3)}</strong></li>
        {steps.map((step, index) => <li key={index} onPointerEnter={() => onFocus(index)} onPointerLeave={() => onFocus(null)}>
          <span title={step.label} data-rest={step.joined || undefined}>{step.label}</span>
          <div><i className={step.value > 0 ? "raises" : undefined} style={{ left: at(Math.min(step.start, step.end)),
            width: Math.abs(step.value) / (max - min) * 100 + "%", "--end": step.value > 0 ? "100%" : "0%" } as CSSProperties} /></div>
          <strong>{signed(step.value)}</strong></li>)}
        <li className="score-explanation-end"><span>{target} 점수</span><div><em style={{ left: at(total) }} /></div><strong>{score.toFixed(3)}</strong></li>
      </ol>
    </div>
  </section>;
}
