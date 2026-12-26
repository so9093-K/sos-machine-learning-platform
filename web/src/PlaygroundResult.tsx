import { activityFeatureLabel } from "./ActivityFeatureLabels";
import { formatFeatureValue } from "./feature-format";
import { ModelScoreContext } from "./ModelScoreContext";
import type { Experiment } from "./ModelLabPlayground";
import type { ModelRevision } from "./types";

export const formatPlaygroundScore = (value: number) => value.toFixed(6);
const featureValue = (name: string, value: number | null) => value === null ? "결측" : formatFeatureValue(name, value);

/** 같은 모델에서 얻은 출력만 비교한다. 값의 변화는 사건 원인이나 확률이 아니다. */
export function PlaygroundResult({ model, run, comparison, experiments, editing, onEdit }: {
  model: ModelRevision; run: Experiment; comparison?: Experiment; experiments: Experiment[];
  editing: boolean; onEdit: (feature?: string) => void;
}) {
  const delta = comparison ? run.score - comparison.score : null;
  const changed = comparison ? model.features.filter(name => run.features[name] !== comparison.features[name]) : [];
  const deltaText = delta === null ? null : delta === 0 ? "변화 없음" :
    (delta > 0 ? "+" : "") + (Math.abs(delta) < 0.0000005 ? delta.toExponential(2) : formatPlaygroundScore(delta));
  const recent = experiments.slice(-12);
  const lo = Math.min(...recent.map(item => item.score)), hi = Math.max(...recent.map(item => item.score));
  const points = recent.map((item, index) => ({
    x: 10 + (index / Math.max(1, recent.length - 1)) * 240,
    y: hi === lo ? 24 : 40 - (item.score - lo) / (hi - lo) * 30, item
  }));
  const hasDistribution = model.creation_evidence_visible !== false && Boolean(model.training_score_summary?.histogram);
  return <section className="pg-result" aria-label="모델 점수">
    <div className="pg-score" aria-live="polite">
      <span>이상 점수 · {run.label}</span>
      <strong>{formatPlaygroundScore(run.score)}</strong>
      {comparison && <div className="pg-delta"><span>{comparison.label} {formatPlaygroundScore(comparison.score)}</span>
        <strong>{delta !== null && delta > 0 ? "↑ " : delta !== null && delta < 0 ? "↓ " : ""}{deltaText}</strong></div>}
    </div>
    {recent.length > 1 && <div className="pg-trend">
      <div><span>최근 체험 점수 변화</span><span>{formatPlaygroundScore(lo)} ~ {formatPlaygroundScore(hi)}</span></div>
      <svg viewBox="0 0 260 50" role="img" aria-label={recent.map(item => item.label + " " + formatPlaygroundScore(item.score)).join(", ")}>
        <polyline fill="none" stroke="currentColor" strokeWidth="1.5"
          points={points.map(point => point.x + "," + point.y).join(" ")} />
        {points.map(point => <circle key={point.item.id} cx={point.x} cy={point.y} r={point.item.id === run.id ? 4 : 2.5}
          fill={point.item.id === run.id ? "currentColor" : "var(--sos-panel)"} stroke="currentColor" strokeWidth="1.3">
          <title>{point.item.label} · {formatPlaygroundScore(point.item.score)}</title>
        </circle>)}
      </svg>
    </div>}
    {editing && <p className="hint" role="status">입력을 수정했습니다. 표시된 점수는 마지막으로 실행한 입력의 결과입니다.</p>}
    <p className="hint">같은 모델에서 높을수록 학습 패턴과 다릅니다. 사고 확률이나 확정 판정은 아닙니다.</p>
    {hasDistribution && <details className="pg-distribution"><summary>학습 점수 분포에서 위치 보기</summary>
      <ModelScoreContext model={model} score={run.score} comparisonScore={comparison?.score} />
    </details>}
    {comparison && changed.length > 0 && <div className="pg-changes">
      <h4>차이가 있는 입력 · {changed.length}개</h4>
      {changed.slice(0, 3).map(name => <div key={name}>
        <button type="button" className="ghost" onClick={() => onEdit(name)}>{activityFeatureLabel(name)}</button>
        <span>{featureValue(name, comparison.features[name])} → <strong>{featureValue(name, run.features[name])}</strong></span>
      </div>)}
      {changed.length > 3 && <details><summary>나머지 {changed.length - 3}개 보기</summary>
        {changed.slice(3).map(name => <div key={name}><button type="button" className="ghost" onClick={() => onEdit(name)}>{activityFeatureLabel(name)}</button>
          <span>{featureValue(name, comparison.features[name])} → {featureValue(name, run.features[name])}</span></div>)}
      </details>}
    </div>}
  </section>;
}
