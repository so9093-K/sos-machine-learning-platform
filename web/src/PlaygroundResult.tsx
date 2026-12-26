import { activityFeatureLabel, formatFeaturePair } from "./feature-presentation";
import { ScoreDistribution, scoreText } from "./ScoreDistribution";
import { modelTrainingHistogram } from "./score-distribution";
import type { Experiment } from "./ModelLabPlayground";
import type { ModelRevision } from "./types";

export const formatPlaygroundScore = scoreText;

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
    ? run.score > high ? "학습 최대 점수 초과" : run.score < low ? "학습 최소 점수 미만" : null : null;
  return <section className="pg-result" aria-label="모델 점수">
    <div className="pg-score" aria-live="polite">
      <span>{comparison ? "B · " : ""}이상 점수 · {run.label}</span>
      <strong>{formatPlaygroundScore(run.score)}</strong>
      {run.inputLabel && run.inputLabel !== run.label && <small className="pg-result-origin">{run.inputLabel}</small>}
      {within && <span className="pg-position">{within}</span>}
      {comparison && <div className="pg-delta"><span>A · {comparison.label}<strong>{formatPlaygroundScore(comparison.score)}</strong></span>
        <span>점수 변화<strong>{delta !== null && delta > 0 ? "↑ " : delta !== null && delta < 0 ? "↓ " : ""}{deltaText}</strong></span></div>}
    </div>
    {editing && <p className="pg-pending-edit" role="status">입력 변경 · 이전 계산 결과</p>}
    {histogram && <ScoreDistribution histogram={histogram} compact label="학습 점수 분포"
      markers={[{ label: comparison ? "B · 이번 점수" : "이번 점수", score: run.score },
        ...(comparison ? [{ label: "A · 비교 점수", score: comparison.score, kind: "comparison" as const }] : [])]} />}
    <p className="pg-score-interpretation">점수가 클수록 학습 패턴과 다른 관측으로 평가됩니다. 같은 모델로 계산한 관측끼리 검토 순서를 정하는 데 활용할 수 있습니다.</p>
    {comparison && changed.length > 0 && <div className="pg-changes">
      <h4>입력 비교 · {changed.length}개 변경</h4>
      {changed.slice(0, 3).map(name => {
        const [a, b] = formatFeaturePair(name, comparison.features[name], run.features[name]);
        return <div key={name}><button type="button" className="ghost" onClick={() => onEdit(name)}>{activityFeatureLabel(name)}</button>
          <span title={String(comparison.features[name]) + " → " + String(run.features[name])}>{a} → <strong>{b}</strong></span></div>;
      })}
      {changed.length > 3 && <details><summary>전체 변경 항목 · {changed.length}개</summary>
        {changed.slice(3).map(name => {
          const [a, b] = formatFeaturePair(name, comparison.features[name], run.features[name]);
          return <div key={name}><button type="button" className="ghost" onClick={() => onEdit(name)}>{activityFeatureLabel(name)}</button>
            <span title={String(comparison.features[name]) + " → " + String(run.features[name])}>{a} → <strong>{b}</strong></span></div>;
        })}
      </details>}
    </div>}
  </section>;
}
