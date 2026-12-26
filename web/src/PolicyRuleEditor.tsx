import { ScoreDistribution, scoreText } from "./ScoreDistribution";
import { thresholdCountBounds, verifiedScoreHistogram } from "./score-distribution";
import type { ScoringResult } from "./types";

export type PolicyMode = "fixed" | "quantile" | "produced";

/** 구간 집계로 확인할 수 있는 검토량만 미리 보여 준다. 저장 시 서버의 실제 판정 결과와 구분한다. */
export function PolicyRuleEditor({ scoring, mode, setMode, fixed, setFixed, fraction, setFraction, produced, disabled }: {
  scoring: ScoringResult; mode: PolicyMode; setMode: (mode: PolicyMode) => void;
  fixed: number; setFixed: (value: number) => void; fraction: number; setFraction: (value: number) => void;
  produced: { threshold: number; condition: string } | null; disabled: boolean;
}) {
  const histogram = verifiedScoreHistogram(scoring.score_summary, scoring.row_count);
  const threshold = mode === "fixed" ? fixed : mode === "produced" ? produced?.threshold : undefined;
  const validThreshold = typeof threshold === "number" && Number.isFinite(threshold);
  const validFraction = Number.isFinite(fraction) && fraction > 0 && fraction < 1;
  const target = validFraction ? Math.round(scoring.row_count * fraction) : null;
  const bounds = histogram && validThreshold ? thresholdCountBounds(histogram, threshold!) : null;
  const options: { mode: PolicyMode; label: string }[] = [{ mode: "quantile", label: "상위 비율" }, { mode: "fixed", label: "점수 경계" },
    ...(produced ? [{ mode: "produced" as const, label: "모델 기준" }] : [])];
  let bin: number | undefined;
  if (histogram && mode === "quantile" && validFraction) {
    let cumulative = 0;
    for (let i = histogram.counts.length - 1; i >= 0; i--) {
      cumulative += histogram.counts[i];
      if (cumulative >= scoring.row_count * fraction) { bin = i; break; }
    }
  }
  const low = histogram?.edges[0], high = histogram?.edges.at(-1);
  const readable = (n: number) => n.toLocaleString("ko-KR");
  return <section className="policy-rule-editor" aria-label="검토량 미리보기">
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
          <label>검토 비율 <span className="policy-exact"><input type="number" step="any" min="0.01" max="99.99"
            aria-label="검토 비율 (%)" disabled={disabled} value={Number.isFinite(fraction) ? Number((fraction * 100).toPrecision(12)) : ""}
            onChange={e => setFraction(e.target.value === "" ? NaN : Number(e.target.value) / 100)} />%</span></label>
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
    {histogram && <ScoreDistribution histogram={histogram} label="점수 분포"
      selectedBin={bin} highlightAbove={validThreshold ? threshold : bin !== undefined ? histogram.edges[bin + 1] : undefined} markers={validThreshold ? [{ label: "검토 경계", score: threshold!, kind: "threshold" }] : []} />}
    <details className="score-meaning"><summary>검토량 산정 방식</summary>
      <p>{mode === "quantile" ? "목표 검토량: 전체 관측 수 × 선택 비율. 실제 검토량: 동점 및 임계값 보간을 반영한 판정 결과."
      : "예상 검토량: 점수 구간별 집계에서 산정한 범위. 실제 검토량: 임계값 적용 결과."}</p>
    </details>
  </section>;
}
