import { activityFeatureLabel } from "./ActivityFeatureLabels";
import { formatFeatureValue } from "./feature-format";
import { ScoreDistribution } from "./ScoreDistribution";
import { modelTrainingHistogram } from "./score-distribution";
import type { Experiment } from "./ModelLabPlayground";
import type { ModelRevision } from "./types";

export const formatPlaygroundScore = (value: number) => value.toFixed(6);
const featureValue = (name: string, value: number | null) => value === null ? "결측" : formatFeatureValue(name, value);

/** 같은 판본에서 실제 실행한 입력만 비교한다. 점수차는 원인이나 확률이 아니다. */
export function PlaygroundResult({ model, run, comparison, editing, onEdit }: {
  model: ModelRevision; run: Experiment; comparison?: Experiment;
  editing: boolean; onEdit: (feature?: string) => void;
}) {
  const delta = comparison ? run.score - comparison.score : null;
  const changed = comparison ? model.features.filter(name => run.features[name] !== comparison.features[name]) : [];
  const deltaText = delta === null ? null : delta === 0 ? "변화 없음" :
    (delta > 0 ? "+" : "") + (Math.abs(delta) < 0.0000005 ? delta.toExponential(2) : formatPlaygroundScore(delta));
  const summary = model.training_score_summary;
  const count = typeof summary.score_count === "number" ? summary.score_count : 0;
  const histogram = modelTrainingHistogram(model);
  const low = summary.score_min, high = summary.score_max;
  const within = typeof low === "number" && typeof high === "number" && count > 0 && model.creation_evidence_visible !== false
    ? run.score > high ? "학습 최대 점수 초과" : run.score < low ? "학습 최소 점수 미만" : "학습 점수 범위 안" : null;
  return <section className="pg-result" aria-label="모델 점수">
    <div className="pg-score" aria-live="polite">
      <span>{comparison ? "B · " : ""}이상 점수 · {run.label}</span>
      <strong>{formatPlaygroundScore(run.score)}</strong>
      {within && <span className="pg-position">{within}</span>}
      {comparison && <div className="pg-delta"><span>A · {comparison.label}<strong>{formatPlaygroundScore(comparison.score)}</strong></span>
        <span>B − A<strong>{delta !== null && delta > 0 ? "↑ " : delta !== null && delta < 0 ? "↓ " : ""}{deltaText}</strong></span></div>}
    </div>
    {editing && <p className="pg-pending-edit" role="status">입력 수정됨 · 마지막 계산 결과를 표시합니다.</p>}
    {histogram && <ScoreDistribution histogram={histogram} compact label="학습 점수 분포"
      markers={[{ label: comparison ? "B · 이번 점수" : "이번 점수", score: run.score },
        ...(comparison ? [{ label: "A · 비교 점수", score: comparison.score, kind: "comparison" as const }] : [])]} />}
    <p className="pg-score-caption">같은 모델에서 높을수록 학습 패턴과 다릅니다. 사고 확률이나 확정 판정은 아닙니다.</p>
    {comparison && changed.length > 0 && <div className="pg-changes">
      <h4>A와 B의 입력 차이 · {changed.length}개</h4>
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
