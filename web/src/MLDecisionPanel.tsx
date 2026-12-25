import { useEffect, useState } from "react";
import { formatError, request, submitJob } from "./api";
import { usePagedJobs } from "./usePagedJobs";
import type {
  DecisionPolicyRevision, EvaluationRevision, ExplanationResult, Job, ScoringResult,
} from "./types";
import { jobConditionLabel, policyConditionLabel, reviewedLabel } from "./analysis-history";
import { formatRecordedAt, jobStatusLabel } from "./display-format";
import { EvaluationSummary } from "./EvaluationSummary";

export type DecisionView = "policy" | "evaluation" | "explanation";
type Props = {
  scoring: ScoringResult;
  view: DecisionView;
  canRun: boolean;
  canCancel: boolean;
  onOpenResult: (kind: DecisionView, id: string) => void;
};

const DONE = new Set(["Succeeded", "Failed", "Cancelled"]);

/** null은 명시적 기준 미사용, undefined는 조회가 필요한 선택이다. */
export function evaluationPolicyId(selection: string, draft: string, loadedId: string | undefined, loading: boolean) {
  if (loading) return undefined;
  if (!selection) return null;
  const id = selection === "manual" ? draft.trim() : selection;
  return id && id === loadedId ? id : undefined;
}

/** Scoring Result를 변경하지 않고 정책·평가·개별 점수 설명을 재실행한다. */
export function MLDecisionPanel({ scoring, view, canRun, canCancel, onOpenResult }: Props) {
  const [mode, setMode] = useState<"fixed" | "quantile">("quantile");
  const [fixed, setFixed] = useState(0.5);
  const [fraction, setFraction] = useState(0.05);
  const [rowIndex, setRowIndex] = useState(0);
  const [policyJob, setPolicyJob] = useState<Job | null>(null);
  const [policy, setPolicy] = useState<DecisionPolicyRevision | null>(null);
  const [selection, setSelection] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [policyIdDraft, setPolicyIdDraft] = useState("");
  const [loadingPolicy, setLoadingPolicy] = useState(false);
  const [evaluationJob, setEvaluationJob] = useState<Job | null>(null);
  const [evaluation, setEvaluation] = useState<EvaluationRevision | null>(null);
  const [explanationJob, setExplanationJob] = useState<Job | null>(null);
  const [explanation, setExplanation] = useState<ExplanationResult | null>(null);
  const [error, setError] = useState("");
  const policyHistory = usePagedJobs("ml_policy");
  const evaluationHistory = usePagedJobs("ml_evaluate");
  const explanationHistory = usePagedJobs("ml_explain");

  useEffect(() => {
    let alive = true;
    const reads = view === "policy" ? [policyHistory.refresh()] :
      view === "evaluation" ? [evaluationHistory.refresh(), policyHistory.refresh()] :
      [explanationHistory.refresh()];
    void Promise.all(reads).catch(e => { if (alive) setError(formatError(e)); });
    return () => { alive = false; };
  }, [scoring.id, view]);

  // 사용자가 별도 작업을 시작하는 동안에도 각 Job의 상태를 독립적으로 갱신한다.
  useEffect(() => {
    if (!policyJob || DONE.has(policyJob.status)) return;
    let active = true;
    const timer = setInterval(() => {
      void request<Job>(`/api/jobs/${policyJob.id}`)
        .then(j => { if (active) setPolicyJob(j); })
        .catch(e => { if (active) setError(formatError(e)); });
    }, 1500);
    return () => { active = false; clearInterval(timer); };
  }, [policyJob?.id, policyJob?.status]);

  useEffect(() => {
    let alive = true;
    const id = policyJob?.result?.policy_revision_id;
    if (policyJob?.status === "Succeeded" && typeof id === "string") {
      void request<DecisionPolicyRevision>(`/api/ml/policies/${id}`)
        .then(x => { if (alive) setPolicy(x); })
        .catch(e => { if (alive) setError(formatError(e)); });
    }
    return () => { alive = false; };
  }, [policyJob?.status, policyJob?.result?.policy_revision_id]);

  useEffect(() => {
    if (!evaluationJob || DONE.has(evaluationJob.status)) return;
    let active = true;
    const timer = setInterval(() => {
      void request<Job>(`/api/jobs/${evaluationJob.id}`)
        .then(j => { if (active) setEvaluationJob(j); })
        .catch(e => { if (active) setError(formatError(e)); });
    }, 1500);
    return () => { active = false; clearInterval(timer); };
  }, [evaluationJob?.id, evaluationJob?.status]);

  useEffect(() => {
    let alive = true;
    const id = evaluationJob?.result?.evaluation_revision_id;
    if (evaluationJob?.status === "Succeeded" && typeof id === "string") {
      void request<EvaluationRevision>(`/api/ml/evaluations/${id}`)
        .then(x => { if (alive) setEvaluation(x); })
        .catch(e => { if (alive) setError(formatError(e)); });
    }
    return () => { alive = false; };
  }, [evaluationJob?.status, evaluationJob?.result?.evaluation_revision_id]);

  useEffect(() => {
    if (!explanationJob || DONE.has(explanationJob.status)) return;
    let active = true;
    const timer = setInterval(() => {
      void request<Job>(`/api/jobs/${explanationJob.id}`)
        .then(j => { if (active) setExplanationJob(j); })
        .catch(e => { if (active) setError(formatError(e)); });
    }, 1500);
    return () => { active = false; clearInterval(timer); };
  }, [explanationJob?.id, explanationJob?.status]);

  useEffect(() => {
    let alive = true;
    const id = explanationJob?.result?.explanation_result_id;
    if (explanationJob?.status === "Succeeded" && typeof id === "string") {
      void request<ExplanationResult>(`/api/ml/explanations/${id}`)
        .then(x => { if (alive) setExplanation(x); })
        .catch(e => { if (alive) setError(formatError(e)); });
    }
    return () => { alive = false; };
  }, [explanationJob?.status, explanationJob?.result?.explanation_result_id]);

  useEffect(() => {
    if (policyJob && DONE.has(policyJob.status)) {
      void policyHistory.refresh().catch(e => setError(formatError(e)));
    }
  }, [policyJob?.id, policyJob?.status]);

  useEffect(() => {
    if (evaluationJob && DONE.has(evaluationJob.status)) {
      void evaluationHistory.refresh().catch(e => setError(formatError(e)));
    }
  }, [evaluationJob?.id, evaluationJob?.status]);

  useEffect(() => {
    if (explanationJob && DONE.has(explanationJob.status)) {
      void explanationHistory.refresh().catch(e => setError(formatError(e)));
    }
  }, [explanationJob?.id, explanationJob?.status]);

  async function restorePolicy(id: string) {
    try {
      setPolicy(null);
      setEvaluation(null);
      setEvaluationJob(null);
      setPolicyJob(await request<Job>(`/api/jobs/${encodeURIComponent(id)}`));
    } catch (e) { setError(formatError(e)); }
  }

  async function loadPolicyById(identifier: string) {
    if (!identifier) return;
    setLoadingPolicy(true);
    setPolicyJob(null);
    setPolicy(null);
    setError("");
    try {
      const loaded = await request<DecisionPolicyRevision>(
        `/api/ml/policies/${encodeURIComponent(identifier)}`,
      );
      if (loaded.id !== identifier) throw new Error("선택한 판정 기준과 조회 결과가 다릅니다.");
      setPolicy(loaded);
    } catch (e) { setError(formatError(e)); }
    finally { setLoadingPolicy(false); }
  }

  async function restoreEvaluation(id: string) {
    try {
      setEvaluation(null);
      setEvaluationJob(await request<Job>(
        `/api/jobs/${encodeURIComponent(id)}`,
      ));
    } catch (e) { setError(formatError(e)); }
  }

  async function restoreExplanation(id: string) {
    try {
      setExplanation(null);
      setExplanationJob(await request<Job>(
        `/api/jobs/${encodeURIComponent(id)}`,
      ));
    } catch (e) { setError(formatError(e)); }
  }

  async function cancelPolicy() {
    if (!canCancel || !policyJob || DONE.has(policyJob.status)) return;
    try {
      const updated = await request<Job>(
        `/api/jobs/${encodeURIComponent(policyJob.id)}/cancel`,
        { method: "POST" },
      );
      setPolicyJob(current => current?.id === updated.id ? updated : current);
    } catch (e) { setError(formatError(e)); }
  }

  async function cancelEvaluation() {
    if (!canCancel || !evaluationJob || DONE.has(evaluationJob.status)) return;
    try {
      const updated = await request<Job>(
        `/api/jobs/${encodeURIComponent(evaluationJob.id)}/cancel`,
        { method: "POST" },
      );
      setEvaluationJob(current => current?.id === updated.id ? updated : current);
    } catch (e) { setError(formatError(e)); }
  }

  async function cancelExplanation() {
    if (!canCancel || !explanationJob || DONE.has(explanationJob.status)) return;
    try {
      const updated = await request<Job>(
        `/api/jobs/${encodeURIComponent(explanationJob.id)}/cancel`,
        { method: "POST" },
      );
      setExplanationJob(current => current?.id === updated.id ? updated : current);
    } catch (e) { setError(formatError(e)); }
  }

  async function createPolicy() {
    setError("");
    setPolicy(null);
    setEvaluation(null);
    setEvaluationJob(null);
    try {
      const job = await submitJob<Job>("/api/ml/policies/jobs", {
        scoring_result_id: scoring.id,
        mode,
        threshold: mode === "fixed" ? fixed : null,
        alert_fraction: mode === "quantile" ? fraction : null,
      });
      setPolicyJob(job);
    } catch (e) { setError(formatError(e)); }
  }

  const selectedPolicyId = evaluationPolicyId(selection, policyIdDraft, policy?.id, loadingPolicy);
  const evaluationBusy = submitting || (evaluationJob !== null && !DONE.has(evaluationJob.status));
  const canEvaluate = canRun && !evaluationBusy && selectedPolicyId !== undefined;
  async function createEvaluation() {
    if (!canEvaluate || selectedPolicyId === undefined) return;
    setSubmitting(true);
    setError("");
    setEvaluation(null);
    try {
      setEvaluationJob(await submitJob<Job>("/api/ml/evaluations/jobs", {
        scoring_result_id: scoring.id,
        policy_revision_id: selectedPolicyId,
      }));
    } catch (e) { setError(formatError(e)); }
    finally { setSubmitting(false); }
  }

  async function createExplanation() {
    setError("");
    setExplanation(null);
    try {
      setExplanationJob(await submitJob<Job>("/api/ml/explanations/jobs", {
        scoring_result_id: scoring.id, row_index: rowIndex,
      }));
    } catch (e) { setError(formatError(e)); }
  }

  const metric = (v: unknown) =>
    typeof v === "number" && Number.isFinite(v) ? v.toFixed(5) : "미정의";
  const details = explanation?.output;
  const sensitivities = Array.isArray(details?.feature_sensitivities)
    ? details.feature_sensitivities as Array<Record<string, unknown>> : [];
  return <div className="steps" role="region" aria-label="판정 방식과 평가">
    <h3>{view === "policy" ? "판정 기준 설정" : view === "evaluation" ? "모델 평가" : "개별 이상 점수 설명"}</h3>
    {error && <p role="alert">{error}</p>}
    {view === "policy" && <>
    <p className="hint">상위 비율을 선택하면 현재 점수로 경계를 정합니다. 같은 데이터에서 측정한 성능은 독립적인 검증 결과로 볼 수 없습니다.</p>
    <div className="form-row">
      <label>판정 방식
        <select aria-label="판정 방식" value={mode}
          onChange={e => setMode(e.target.value as "fixed" | "quantile")}>
          <option value="fixed">고정 임계값</option>
          <option value="quantile">현재 점수 결과의 상위 분위수</option>
        </select>
      </label>
      {mode === "fixed" ? <label>고정 점수 경계
        <input type="number" step="any" aria-label="고정 점수 경계" value={fixed}
          onChange={e => setFixed(Number(e.target.value))} />
      </label> : <label>상위 경보 비율
        <input type="number" step="0.01" min="0.01" max="0.99" aria-label="상위 경보 비율"
          value={fraction} onChange={e => setFraction(Number(e.target.value))} />
      </label>}
    </div>
    <button className="primary-action" disabled={!canRun || (policyJob !== null && !DONE.has(policyJob.status)) ||
      (mode === "fixed" ? !Number.isFinite(fixed) : !(fraction > 0 && fraction < 1))}
      onClick={() => void createPolicy()}>판정 기준 생성</button>
    {policyJob && <p role="status">판정 기준 생성 · {jobStatusLabel(policyJob.status)}
      {policyJob.cancel_requested && policyJob.status === "Running" && " · 취소 요청됨"}
    </p>}
    {canCancel && policyJob && !DONE.has(policyJob.status) && !policyJob.cancel_requested &&
      <button className="secondary" onClick={() => void cancelPolicy()}>기준 생성 취소 요청</button>}
    {policyJob?.status === "Failed" && <p role="alert">기준 생성 실패 · {policyJob.error ?? policyJob.error_code}</p>}
    <div className="job-list">
      <strong>판정 기준 이력</strong>
      {policyHistory.items.filter(job => job.spec.scoring_result_id === scoring.id)
        .map(job => <button key={job.id} className="secondary"
          onClick={() => void restorePolicy(job.id)}>
          {policyConditionLabel(job.spec)} · {formatRecordedAt(job.created_at)} · {jobStatusLabel(job.status)}
        </button>)}
      {policyHistory.nextCursor && <button className="secondary"
        onClick={() => void policyHistory.loadMore().catch(e => setError(formatError(e)))}>
        이전 판정 기준 조회
      </button>}
    </div>
    {policy && <div className="result">
      <p>{policyConditionLabel(policy)} · 적용 임계값 {metric(policy.threshold)} · 실제 검토 대상
        {" "}{reviewedLabel(policy.decision_summary)}</p>
      {policy.mode === "quantile" && <p className="hint">상위 비율은 목표입니다. 점수에 동점이 있으면 실제 검토 비율과 다를 수 있습니다.</p>}
      <button type="button" className="secondary"
        onClick={() => onOpenResult("policy", policy.id)}>판정 기준 상세 →</button>
    </div>}
    </>}
    {view === "evaluation" && <>
    <label>판정 기준
      <select aria-label="평가용 판정 기준" disabled={loadingPolicy || evaluationBusy} value={selection}
        onChange={event => {
          const value = event.target.value;
          setSelection(value);
          setPolicyIdDraft("");
          setPolicy(null);
          setError("");
          if (value && value !== "manual") void loadPolicyById(value);
        }}>
        <option value="">기준 없음 · 정답 레이블이 있으면 순위 지표만 평가</option>
        {policyHistory.items.filter(job =>
          job.status === "Succeeded" && job.spec.scoring_result_id === scoring.id &&
          typeof job.result?.policy_revision_id === "string"
        ).map(job => <option key={job.id} value={String(job.result?.policy_revision_id)}>
          {policyConditionLabel(job.spec)} · {formatRecordedAt(job.created_at)}
        </option>)}
        <option value="manual">다른 판정 기준 · ID 직접 입력</option>
      </select>
    </label>
    {selection === "manual" && <label>판정 기준 ID
      <input disabled={loadingPolicy || evaluationBusy} value={policyIdDraft}
        onChange={event => {
          setPolicyIdDraft(event.target.value);
          setPolicy(null);
          setError("");
        }} />
    </label>}
    {selection && !policy && (loadingPolicy ? <p role="status">판정 기준 조회 중…</p> : <>
      <p className="hint">판정 기준을 확인한 후 평가할 수 있습니다. 기준 없이 평가하려면 ‘기준 없음’을 선택하세요.</p>
      <button type="button" className="secondary"
        disabled={evaluationBusy || (selection === "manual" && !policyIdDraft.trim())}
        onClick={() => void loadPolicyById(selection === "manual" ? policyIdDraft.trim() : selection)}>
        판정 기준 조회
      </button>
    </>)}
    {policyHistory.nextCursor && <button type="button" className="secondary"
      onClick={() => void policyHistory.loadMore().catch(e => setError(formatError(e)))}>
      이전 판정 기준 조회
    </button>}
    {policy && <p className="hint">{policyConditionLabel(policy)} · 점수 경계 {metric(policy.threshold)} · 적용 가능 여부는 제출 시 확인합니다.</p>}
    <button className="primary-action" disabled={!canEvaluate}
      onClick={() => void createEvaluation()}>평가 실행</button>
    {evaluationJob && <p role="status">평가 작업 · {jobStatusLabel(evaluationJob.status)}
      {evaluationJob.cancel_requested && evaluationJob.status === "Running" && " · 취소 요청됨"}
    </p>}
    {canCancel && evaluationJob && !DONE.has(evaluationJob.status) && !evaluationJob.cancel_requested &&
      <button className="secondary" onClick={() => void cancelEvaluation()}>평가 취소 요청</button>}
    {evaluationJob?.status === "Failed" && <p role="alert">평가 실패 · {evaluationJob.error ?? evaluationJob.error_code}</p>}
    <div className="job-list">
      <strong>이 점수의 평가 이력</strong>
      {evaluationHistory.items.filter(job => job.spec.scoring_result_id === scoring.id)
        .map(job => <button key={job.id} className="secondary"
          disabled={evaluationBusy} onClick={() => void restoreEvaluation(job.id)}>
          {jobConditionLabel(job, policyHistory.items)} · {formatRecordedAt(job.created_at)} · {jobStatusLabel(job.status)}
        </button>)}
      {evaluationHistory.nextCursor && <button className="secondary"
        onClick={() => void evaluationHistory.loadMore().catch(e => setError(formatError(e)))}>
        이전 평가 조회
      </button>}
    </div>
    {evaluation && <div className="result">
      <EvaluationSummary evaluation={evaluation} />
      {(evaluation.policy_revision_id ?? null) !== selectedPolicyId &&
        <p className="hint">이전 평가 결과입니다. 현재 선택한 판정 기준과 다를 수 있습니다.</p>}
      <p className="hint">동일 평가 점수에서 임계값을 선택하고 평가한 지표는 독립 검증셋 성능을 보증하지 않습니다. 레이블이 없거나 정의할 수 없는 경우에는 미정의로 표시합니다.</p>
      <button type="button" className="secondary"
        onClick={() => onOpenResult("evaluation", evaluation.id)}>평가 상세 →</button>
    </div>}
    </>}
    {view === "explanation" && <>
    <label>결과 내 행 번호
      <input type="number" aria-label="설명할 행 번호" min="0"
        max={Math.max(0, scoring.row_count - 1)} value={rowIndex}
        onChange={e => setRowIndex(Number(e.target.value))} />
    </label>
    <button disabled={!canRun || !Number.isInteger(rowIndex) || rowIndex < 0 ||
      rowIndex >= scoring.row_count || (explanationJob !== null && !DONE.has(explanationJob.status))}
      onClick={() => void createExplanation()}>점수 민감도 설명 실행</button>
    {explanationJob && <p role="status">설명 작업 · {jobStatusLabel(explanationJob.status)}
      {explanationJob.cancel_requested && explanationJob.status === "Running" && " · 취소 요청됨"}
    </p>}
    {canCancel && explanationJob && !DONE.has(explanationJob.status) && !explanationJob.cancel_requested &&
      <button className="secondary" onClick={() => void cancelExplanation()}>설명 취소 요청</button>}
    {explanationJob?.status === "Failed" && <p role="alert">설명 실패 · {explanationJob.error ?? explanationJob.error_code}</p>}
    <div className="job-list">
      <strong>이 점수의 설명 이력</strong>
      {explanationHistory.items.filter(job => job.spec.scoring_result_id === scoring.id)
        .map(job => <button key={job.id} className="secondary"
          onClick={() => void restoreExplanation(job.id)}>
          설명 {formatRecordedAt(job.created_at)} · {jobStatusLabel(job.status)}
        </button>)}
      {explanationHistory.nextCursor && <button className="secondary"
        onClick={() => void explanationHistory.loadMore().catch(e => setError(formatError(e)))}>
        이전 설명 조회
      </button>}
    </div>
    {explanation && <div className="result">
      <p>설명 결과 · 기준 이상 점수 {metric(details?.score)}</p>
      <table>
        <caption>Feature를 학습 참조 중앙값으로 바꾸었을 때의 점수 변화</caption>
        <thead><tr><th>Feature</th><th>실제값</th><th>참조 중앙값</th>
          <th>이상 점수 변화</th></tr></thead>
        <tbody>{sensitivities.map((x, i) => <tr key={i}>
          <th>{String(x.feature)}</th><td>{metric(x.actual_value)}</td>
          <td>{metric(x.reference_median)}</td>
          <td>{metric(x.anomaly_score_delta)}</td>
        </tr>)}</tbody>
      </table>
      <p className="hint">이 결과는 Feature 치환에 대한 모델의 국소 민감도입니다. SHAP·LIME이나 가법적 기여도, 실제 이상 발생 원인의 증명이 아닙니다.</p>
      <button type="button" className="secondary"
        onClick={() => onOpenResult("explanation", explanation.id)}>설명 결과 상세 →</button>
    </div>}
    </>}
  </div>;
}
