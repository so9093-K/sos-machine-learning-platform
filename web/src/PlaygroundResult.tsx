import { activityFeatureLabel } from "./ActivityFeatureLabels";
import { formatFeatureValue } from "./feature-format";
import { FeatureResultDetails } from "./FeatureResultDetails";
import { ModelScoreContext } from "./ModelScoreContext";
import type { Job, ModelRevision } from "./types";

export type PlaygroundComparison = {
  modelId: string;
  label: string;
  fields: Record<string, number | null>;
  score: number | null;
};
const featureValue = (name: string, value: number | null) => value === null ? "결측" : formatFeatureValue(name, value);
export const formatPlaygroundScore = (value: number) => value.toFixed(6);

/** 표시 반올림과 계산값의 일치를 구분하며 모델 반응의 이유는 추측하지 않는다. */
export function playgroundScoreChange(before: number, after: number): string {
  const delta = after - before;
  if (delta === 0) return "계산된 점수는 같습니다.";
  if (formatPlaygroundScore(before) === formatPlaygroundScore(after)) return "차이가 있지만 소수 6자리 표시에서는 같습니다.";
  return delta > 0 ? "변경한 입력에 모델이 더 높은 이상 점수를 매겼습니다."
    : "변경한 입력에 모델이 더 낮은 이상 점수를 매겼습니다.";
}

export function PlaygroundResult({ model, job, comparison, matchesInput, onEdit, onRestore, onAnalyze }: {
  model: ModelRevision; job: Job;
  comparison: PlaygroundComparison | null;
  matchesInput: boolean;
  onEdit: (feature?: string) => void;
  onRestore: (fields: Record<string, number | null>) => void;
  onAnalyze?: () => void;
}) {
  const score = job.result?.anomaly_score;
  if (job.status !== "Succeeded" || typeof score !== "number" || !Number.isFinite(score) ||
      job.spec.model_revision_id !== model.id) return null;
  const fields = job.spec.features as Record<string, number | null>;
  const anchor = comparison?.modelId === model.id ? comparison : null;
  const changed = anchor ? model.features.filter(name => fields[name] !== anchor.fields[name]) : [];
  const delta = anchor?.score == null ? null : score - anchor.score;
  return <section className="playground-result" aria-label="입력 변경과 모델 반응">
    <h4>{anchor ? changed.length ? `입력 ${changed.length}개를 바꾼 결과` : anchor.score === null ? "이번 입력의 점수" : "같은 입력의 점수 확인" : "이번 입력의 계산 결과"}</h4>
    {!matchesInput && <p className="result-stale" role="status">입력값을 편집 중입니다. 아래는 마지막으로 계산한 입력의 결과입니다.</p>}
    <div className="experiment-score-comparison" aria-live="polite">
      {anchor?.score != null && <div><span>{anchor.label}</span><strong>{formatPlaygroundScore(anchor.score)}</strong></div>}
      <div><span>이번 이상 점수</span><strong>{formatPlaygroundScore(score)}</strong></div>
      {delta !== null && <div><span>점수 차이</span><strong title={String(delta)}>
        {`${delta > 0 ? "+" : ""}${delta !== 0 && Math.abs(delta) < 0.0000005 ? delta.toExponential(2) : formatPlaygroundScore(delta)}`}</strong></div>}
    </div>
    {anchor?.score != null && <p className="experiment-finding">{changed.length === 0 && delta === 0
      ? "같은 모델과 입력으로 비교 대상과 같은 점수를 확인했습니다. 값을 바꾼 실험은 아직 하지 않았습니다."
      : changed.length === 0 ? "같은 입력인데 저장된 점수와 다릅니다. 원본 Job과 모델 판본의 계산 근거를 확인하세요."
      : playgroundScoreChange(anchor.score, score)}</p>}
    {anchor && anchor.score === null && <p className="experiment-finding">{changed.length
      ? "선택한 입력에서 값을 바꿨습니다. 원래 점수는 계산되지 않았습니다."
      : "선택한 입력의 첫 계산 결과입니다."}</p>}
    {anchor && changed.length > 0 && <div className="experiment-input-changes">
      <p>{anchor.label}에서 바꾼 입력 {changed.length}개</p>
      <ul>{changed.slice(0, 3).map(name => <li key={name}>
        <button type="button" className="ghost" onClick={() => onEdit(name)}>{activityFeatureLabel(name)}</button>
        <span>{featureValue(name, anchor.fields[name])} → <strong>{featureValue(name, fields[name])}</strong></span>
      </li>)}</ul>
      {changed.length > 3 && <FeatureResultDetails summary={`나머지 수정 항목 확인 · ${changed.length - 3}개`}
        columns={["비교 대상", "이번 입력"]} rows={changed.slice(3).map(name => ({ feature: name,
          values: [featureValue(name, anchor.fields[name]), featureValue(name, fields[name])],
        }))} />}
    </div>}
    <p className="experiment-finding">높은 점수는 학습 패턴과 더 다르게 관측됐다는 의미입니다. 같은 모델의 점수로 검토할 대상의 우선순위를 정할 수 있습니다.</p>
    {model.creation_evidence_visible !== false &&
      <ModelScoreContext model={model} score={score} comparisonScore={anchor?.score} />}
    <div className="experiment-next-actions">
      {onAnalyze && <button type="button" className="secondary" onClick={onAnalyze}>여러 관측 분석 →</button>}
      <button type="button" className="secondary" onClick={() => onEdit()}>수정 항목 선택</button>
      {anchor && changed.length > 0 && <button type="button" className="ghost" onClick={() => onRestore(anchor.fields)}>
        {anchor.label} 복원</button>}
    </div>
  </section>;
}
