import { useEffect, useState } from "react";
import { modelEvaluationLabel } from "./analysis-history";
import { formatError, request } from "./api";
import { formatRecordedAt } from "./display-format";
import type { ModelEvaluation, ModelEvaluationPage, ModelOfferingState, PublishedEvaluation } from "./types";

const percent = (value: unknown) => typeof value === "number" && Number.isFinite(value)
  ? `${(value * 100).toLocaleString("ko-KR", Math.abs(value) > 0 && Math.abs(value) < 0.01
    ? { maximumSignificantDigits: 3 } : { maximumFractionDigits: 2 })}%` : "—";
const count = (value: unknown) => typeof value === "number" && Number.isFinite(value)
  ? value.toLocaleString("ko-KR") : "—";
const decimal = (value: unknown) => typeof value === "number" && Number.isFinite(value)
  ? value.toLocaleString("ko-KR", { maximumSignificantDigits: 6 }) : "—";

/** 판정 기준을 검토량 관점의 문장으로 보인다. */
function policyLabel(policy: PublishedEvaluation["policy"]): string {
  if (!policy) return "판정 기준 미적용 · 순위 평가";
  return policy.mode === "quantile" && typeof policy.alert_fraction === "number"
    ? `점수 상위 ${percent(policy.alert_fraction)} 검토` : `점수 ${decimal(policy.threshold)} 이상 검토`;
}

/** 평가가 실제 기록한 값만 동일한 열로 비교한다. */
export function EvaluationMetricHeaders() {
  return <><th scope="col">검토 대상</th><th scope="col">정밀도</th><th scope="col">재현율</th>
    <th scope="col">AP</th><th scope="col">ROC-AUC</th></>;
}

export function EvaluationMetricCells({ decision, ranking }: {
  decision: Record<string, unknown>; ranking?: Record<string, unknown> | null;
}) {
  const reviewed = count(decision.predicted_positive ?? decision.predicted_anomalies);
  const total = count(decision.score_count);
  return <>
    <td><strong>{reviewed === "—" ? reviewed : reviewed + "건"}</strong>
      {total !== "—" && <small>{reviewed === "—" ? "평가 " + total + "건" : total + "건 중 " + percent(decision.alert_rate)}</small>}
      {(count(decision.true_positives) !== "—" || count(decision.false_negatives) !== "—") &&
       <small>정탐 {count(decision.true_positives)} · 미탐 {count(decision.false_negatives)}</small>}</td>
    <td>{percent(decision.precision)}</td><td>{percent(decision.recall)}</td>
    <td>{decimal(ranking?.average_precision)}</td><td>{decimal(ranking?.roc_auc)}</td>
  </>;
}

/** 공급자 평가별 설명과 시각을 보존한다. 동일 설명은 데이터 동일성의 근거가 아니다. */
export function PublishedEvaluations({ items }: { items: PublishedEvaluation[] }) {
  if (!items.length) return <p className="muted">모델 평가 없음</p>;
  return <div className="published-evaluations md-eval-list">
    <div className="table-scroll md-eval-scroll" tabIndex={0} role="region" aria-label="모델 평가 비교표">
      <table className="md-eval-table"><thead><tr>
        <th scope="col">평가 데이터 · 조건</th><th scope="col">판정 기준</th><EvaluationMetricHeaders />
      </tr></thead>
        <tbody>{items.map(item => <tr key={item.evaluation_revision_id}>
          <td className="md-eval-subject">{Array.from(item.note).length > 120
            ? <details className="md-note-expansion"><summary><span className="md-eval-note">{item.note}</span></summary></details>
            : <strong className="md-eval-note">{item.note}</strong>}
            <small>{formatRecordedAt(item.evaluated_at)}{item.label_coverage === "none" ? " · 레이블 없음" : ""}</small></td>
          <td>{policyLabel(item.policy)}</td><EvaluationMetricCells decision={item.decision_metrics} ranking={item.ranking_metrics} />
        </tr>)}</tbody>
      </table>
    </div>
    <p className="md-caption">— 미계산 또는 미정의 · 데이터와 판정 조건에 따른 결과</p>
  </div>;
}

type Draft = Record<string, { selected: boolean; note: string }>;

/** 모델 소유 계정이 자기 평가 중 공개할 평가와 기준 데이터 설명을 정한다. */
export function PublishedEvaluationsEditor({ modelId, offering, onSaved }: {
  modelId: string; offering: ModelOfferingState; onSaved: (value: ModelOfferingState) => void;
}) {
  const [evaluations, setEvaluations] = useState<ModelEvaluation[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [draft, setDraft] = useState<Draft>({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  useEffect(() => {
    let active = true;
    void request<ModelEvaluationPage>(`/api/ml/models/${encodeURIComponent(modelId)}/evaluations?limit=50`)
      .then(page => { if (active) setEvaluations(page.items); })
      .catch(cause => { if (active) setLoadError(formatError(cause)); });
    return () => { active = false; };
  }, [modelId]);
  useEffect(() => {
    setDraft(Object.fromEntries((offering.published_evaluations ?? []).map(item =>
      [item.evaluation_revision_id, { selected: true, note: item.note }])));
  }, [offering.published_evaluations]);
  const chosen = Object.entries(draft).filter(([, value]) => value.selected);
  const missingNote = chosen.some(([, value]) => !value.note.trim());
  async function save() {
    setSaving(true); setSaveError("");
    try {
      const value = await request<ModelOfferingState>(
        `/api/ml/models/${encodeURIComponent(modelId)}/offering/evaluations`, {
          method: "PUT", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ evaluations: chosen.map(([id, value]) =>
            ({ evaluation_revision_id: id, note: value.note.trim() })) }),
        });
      onSaved(value);
    } catch (cause) { setSaveError(formatError(cause)); }
    finally { setSaving(false); }
  }
  if (loadError) return <p role="alert">평가 목록을 불러오지 못했습니다. {loadError}</p>;
  if (!evaluations) return <p role="status" className="hint">평가 목록 조회 중</p>;
  if (!evaluations.length) return <p className="hint">이 모델의 평가 기록 없음</p>;
  return <div className="published-evaluations-editor">
    <p className="hint">선택한 평가의 지표와 데이터·조건 설명을 모델 이용자에게 제공합니다. 원본 데이터는 공유되지 않습니다.</p>
    <ul className="public-source-parts">{evaluations.map(item => {
      const value = draft[item.id] ?? { selected: false, note: "" };
      const metrics = item.decision_metrics as Record<string, unknown>;
      return <li key={item.id}>
        <div>
          <label className="public-source-consent">
            <input type="checkbox" checked={value.selected}
              onChange={event => setDraft(current => ({ ...current, [item.id]: { ...value, selected: event.target.checked } }))} />
            {modelEvaluationLabel(item)} · {formatRecordedAt(item.created_at)}
          </label>
          <p className="hint">판정 기준 점수 {decimal(metrics.threshold)} · 검토 대상 {percent(metrics.alert_rate)} · 정밀도 {percent(metrics.precision)} · 재현율 {percent(metrics.recall)}
            · AP {decimal((item.ranking_metrics as Record<string, unknown> | null)?.average_precision)}</p>
          {value.selected && <label>기준 데이터 설명
            <input value={value.note} maxLength={300} placeholder="예: CIC-IDS2017 정정판 수요일(DoS) · 레이블 0/1 · 공격 시도 제외"
              onChange={event => setDraft(current => ({ ...current, [item.id]: { ...value, note: event.target.value } }))} />
          </label>}
        </div>
      </li>;
    })}</ul>
    {saveError && <p role="alert">{saveError}</p>}
    <button type="button" disabled={saving || missingNote || chosen.length > 10} onClick={() => void save()}>
      {saving ? "저장 중…" : `평가 공유 저장 (${chosen.length}개)`}</button>
    {missingNote && <p className="hint">공유 평가의 데이터 설명 필수</p>}
  </div>;
}
