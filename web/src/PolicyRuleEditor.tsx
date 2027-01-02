import { ScoreDistribution, scoreText } from "./ScoreDistribution";
import { histogramBinOfScore, thresholdCountBounds, topFractionCount, scoreHistogram } from "./score-distribution";
import type { ScoringResult } from "./types";

export type PolicyMode = "fixed" | "quantile" | "produced";

/** 구간 집계로 확인할 수 있는 검토량만 미리 보여 준다. 저장 시 서버의 실제 판정 결과와 구분한다. */
export function PolicyRuleEditor({ scoring, mode, setMode, fixed, setFixed, fraction, setFraction, produced, disabled }: {
  scoring: ScoringResult; mode: PolicyMode; setMode: (mode: PolicyMode) => void;
  fixed: number; setFixed: (value: number) => void; fraction: number; setFraction: (value: number) => void;
  produced: { threshold: number; condition: string } | null; disabled: boolean;
}) {
  const histogram = scoreHistogram(scoring.score_summary, scoring.row_count);
  const threshold = mode === "fixed" ? fixed : mode === "produced" ? produced?.threshold : undefined;
  const validThreshold = typeof threshold === "number" && Number.isFinite(threshold);
  const validFraction = Number.isFinite(fraction) && fraction > 0 && fraction < 1;
  const target = validFraction ? topFractionCount(scoring.row_count, fraction) : null;
  // 분류 모델 기준의 건수는 분석할 때 집계돼 있다. 다른 경계만 구간 집계로 범위를 산정한다.
  const recorded = scoring.score_direction === "higher_is_more_positive" && threshold === scoring.score_summary.threshold
    ? scoring.score_summary.predicted_positive : undefined;
  const bounds = typeof recorded === "number" ? { low: recorded, high: recorded }
    : histogram && validThreshold ? thresholdCountBounds(histogram, threshold!) : null;
  const options: { mode: PolicyMode; label: string }[] = [{ mode: "quantile", label: "상위 비율" }, { mode: "fixed", label: "점수 경계" },
    ...(produced ? [{ mode: "produced" as const, label: "모델 기준" }] : [])];
  // 순위 목표의 구간별 건수는 실제 판정 임계값의 위치를 추정하지 않고 표시한다.
  const boundaryBin = histogram && validThreshold ? histogramBinOfScore(histogram.edges,threshold!) : -1;
  const low = histogram?.edges[0], high = histogram?.edges.at(-1);
  const readable = (n: number) => n.toLocaleString("ko-KR");
  return <section className={"policy-rule-editor"+(histogram?" has-distribution":"")} aria-label="검토량 미리보기">
    <div className="policy-rule-tabs" role="group" aria-label="판정 방식">{options.map(item =>
      <button key={item.mode} className="ghost" type="button" aria-pressed={mode === item.mode}
        disabled={disabled} onClick={() => setMode(item.mode)}>{item.label}</button>)}</div>
    <div className="policy-preview">
      <div className="policy-preview-number">
        <span>{mode === "quantile" ? "목표 검토량" : "예상 검토량"}</span>
        <strong>{mode === "quantile" ? target === null ? "—" : readable(target) + "건"
          : bounds ? bounds.low === bounds.high ? readable(bounds.low) + "건" : readable(bounds.low) + "–" + readable(bounds.high) + "건" : "—"}</strong>
        <small>전체 {readable(scoring.row_count)}건 · 미리보기</small>
      </div>
      <div className="policy-controls">
        {mode === "quantile" ? <>
          <div className="policy-quantity-fields">
          <label>목표 건수 <span className="policy-exact"><input type="number" step="1" min="1" max={Math.max(1,scoring.row_count-1)}
            aria-label="목표 검토 건수" disabled={disabled||scoring.row_count<2} value={target??""}
            onChange={e=>{const n=Number(e.target.value);setFraction(e.target.value!==""&&Number.isInteger(n)?n/scoring.row_count:NaN);}}/>건</span></label>
          <label>목표 비율 <span className="policy-exact"><input type="number" step="any" min="0.01" max="99.99"
            aria-label="검토 비율 (%)" disabled={disabled} value={Number.isFinite(fraction) ? Number((fraction * 100).toPrecision(12)) : ""}
            onChange={e => setFraction(e.target.value === "" ? NaN : Number(e.target.value) / 100)} />%</span></label>
          </div>
          <input type="range" min=".1" max="99.9" step=".1" aria-label="검토 비율 조절"
            disabled={disabled} value={validFraction ? Math.min(99.9, Math.max(.1, fraction * 100)) : 5}
            aria-valuetext={validFraction ? (fraction * 100).toPrecision(4) + "%" : "비율 미입력"}
            onChange={e => setFraction(Number(e.target.value) / 100)} />
          <div className="range-labels"><span>0.1%</span><span>99.9%</span></div>
          <div className="policy-presets">{[1, 5, 10, 20, 30].map(p => <button key={p} type="button" className="ghost"
            aria-pressed={fraction === p / 100} disabled={disabled} onClick={() => setFraction(p / 100)}>{p}%</button>)}</div>
        </> : mode === "fixed" ? <>
          <label>점수 임계값 <input type="number" step="any" aria-label="점수 임계값" disabled={disabled}
            value={Number.isFinite(fixed) ? fixed : ""} onChange={e => setFixed(e.target.value === "" ? NaN : Number(e.target.value))} /></label>
          {low !== undefined && high !== undefined && <><input type="range" min={low} max={high} step="any" aria-label="점수 임계값 조절"
            disabled={disabled} value={Number.isFinite(fixed) ? Math.min(high, Math.max(low, fixed)) : low}
            onChange={e => setFixed(Number(Number(e.target.value).toPrecision(10)))} />
            <div className="range-labels"><span>{scoreText(low)}</span><span>{scoreText(high)}</span></div></>}
        </> : produced && <p>{scoreText(produced.threshold)} 이상 · {produced.condition}</p>}
      </div>
    </div>
    {histogram && <div className="policy-distribution-preview">
      <ScoreDistribution histogram={histogram} label="점수 분포" axisLabel={scoring.score_direction==="higher_is_more_positive"?"클래스 점수":undefined}
        rankRange={mode==="quantile"&&target!==null?{start:0,count:target}:undefined}
        selectedBin={boundaryBin>=0?boundaryBin:undefined}
        highlightAbove={validThreshold?threshold:undefined}
        markers={validThreshold?[{label:"검토 경계",score:threshold!,kind:"threshold"}]:[]}/>
      {mode==="quantile"&&target!==null&&<span className="scoring-scope-legend"><i/> 목표 순위 범위</span>}
    </div>}
    <details className="score-meaning"><summary>검토량 산정 방식</summary>
      <p>{mode === "quantile" ? "목표 검토량: 전체 관측 수 × 선택 비율. 실제 검토량: 동점 및 임계값 보간을 반영한 판정 결과."
      : "예상 검토량: 점수 구간별 집계에서 산정한 범위. 실제 검토량: 임계값 적용 결과."}</p>
    </details>
  </section>;
}
