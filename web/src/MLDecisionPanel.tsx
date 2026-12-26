import { useEffect, useState } from "react";
import { WorkbenchSelect } from "./WorkbenchSelect";
import { scoreText } from "./ScoreDistribution";
import { formatError, request, submitJob } from "./api";
import type {
  DecisionPolicyRevision, EvaluationRevision, Job, ModelRevision, ScoringResult,
} from "./types";
import { appliedPolicyLabel, policyConditionLabel, reviewedLabel } from "./analysis-history";
import { PolicyComparison, useAppliedPolicies } from "./PolicyComparison";
import { formatRecordedAt, jobStatusLabel } from "./display-format";
import { EvaluationSummary } from "./EvaluationSummary";
import { PolicyRuleEditor, type PolicyMode } from "./PolicyRuleEditor";
import { producedThreshold } from "./ModelCreationEvidence";

export type DecisionView = "policy" | "evaluation" | "explanation";
type Props = {
  scoring: ScoringResult;
  view: Exclude<DecisionView, "explanation">;
  canRun: boolean;
  canCancel: boolean;
  initialFraction?: number; initialPolicyId?: string;
  onEvaluatePolicy: (id:string)=>void; onHistoryRefresh:()=>void;
  onOpenResult: (kind: DecisionView | "scoring", id: string) => void;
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
export function MLDecisionPanel({ scoring, view, canRun, canCancel, onOpenResult, initialFraction, initialPolicyId, onEvaluatePolicy, onHistoryRefresh }: Props) {
  // produced는 모델 생산 기록의 임계값을 고정 임계값으로 제출하는 선택이다.
  const [mode, setMode] = useState<PolicyMode>("quantile");
  const [produced, setProduced] = useState<ReturnType<typeof producedThreshold>>(null);
  const [fixed, setFixed] = useState(typeof scoring.score_summary.score_mean === "number" ? Number(scoring.score_summary.score_mean.toPrecision(8)) : NaN);
  const [fraction, setFraction] = useState(initialFraction && initialFraction > 0 && initialFraction < 1 ? initialFraction : 0.05);
  const [policySubmitting, setPolicySubmitting] = useState(false);
  const [policyJob, setPolicyJob] = useState<Job | null>(null);
  const [policy, setPolicy] = useState<DecisionPolicyRevision | null>(null);
  const [selection, setSelection] = useState(initialPolicyId ?? "");
  const [submitting, setSubmitting] = useState(false);
  const [policyIdDraft, setPolicyIdDraft] = useState("");
  const [loadingPolicy, setLoadingPolicy] = useState(false);
  const [evaluationJob, setEvaluationJob] = useState<Job | null>(null);
  const [evaluation, setEvaluation] = useState<EvaluationRevision | null>(null);
  const [error, setError] = useState("");
  const appliedPolicies = useAppliedPolicies(scoring.id);
  const labeled=Boolean(scoring.label_column);
  // 분석 결과에서 전달된 기준은 선택만 확정하고 평가 요청은 명시적으로 실행한다.
  useEffect(() => {
    if (view === "evaluation" && initialPolicyId) void loadPolicyById(initialPolicyId);
  }, [initialPolicyId,view]);

  // 생산 기록은 소유자·관리자만 볼 수 있다. 볼 수 없거나 조회하지 못하면 이 선택만 빠지고 다른 방식은 그대로 쓴다.
  useEffect(() => {
    let alive = true;
    if (view === "policy") void request<ModelRevision>(`/api/ml/models/${encodeURIComponent(scoring.model_revision_id)}`)
      .then(model => { if (alive) setProduced(producedThreshold(model)); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [scoring.model_revision_id, view]);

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
    if (policyJob && DONE.has(policyJob.status)) { void appliedPolicies.refresh(); onHistoryRefresh(); }
  }, [policyJob?.id, policyJob?.status]);

  useEffect(() => {
    if (evaluationJob && DONE.has(evaluationJob.status)) {
      onHistoryRefresh();
      void appliedPolicies.refresh();
    }
  }, [evaluationJob?.id, evaluationJob?.status]);

  async function loadPolicyById(identifier: string) {
    if (!identifier) return;
    setLoadingPolicy(true);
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

  async function createPolicy() {
    if (!canRun || policySubmitting || (policyJob && !DONE.has(policyJob.status))) return;
    setError(""); setPolicySubmitting(true);
    try {
      const job = await submitJob<Job>("/api/ml/policies/jobs", {
        scoring_result_id: scoring.id,
        mode: mode === "quantile" ? "quantile" : "fixed",
        threshold: mode === "fixed" ? fixed : mode === "produced" ? produced?.threshold ?? null : null,
        alert_fraction: mode === "quantile" ? fraction : null,
      });
      setPolicyJob(job);
    } catch (e) { setError(formatError(e)); }
    finally { setPolicySubmitting(false); }
  }

  const selectedPolicyId = evaluationPolicyId(selection, policyIdDraft, policy?.id, loadingPolicy);
  const evaluationBusy = submitting || (evaluationJob !== null && !DONE.has(evaluationJob.status));
  const sameScopeReview=policy?.scoring_result_id===scoring.id;
  const canEvaluate = canRun && !evaluationBusy && selectedPolicyId !== undefined &&
    (labeled || Boolean(selectedPolicyId && !sameScopeReview));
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

  const policyOptions = [
    {value:"",label:labeled?"판정 기준 미적용 · 순위 평가":"판정 기준 선택"},
    ...appliedPolicies.items.map(({policy:item})=>({value:item.id,label:appliedPolicyLabel(item,scoring.id)+" · "+formatRecordedAt(item.created_at)})),
  ];
  if (selection && selection!=="manual" && !policyOptions.some(item=>item.value===selection))
    policyOptions.push({value:selection,label:policy?appliedPolicyLabel(policy,scoring.id):"선택한 판정 기준"});
  policyOptions.push({value:"manual",label:"다른 결과의 기준 · ID"});
  const latestPolicy=appliedPolicies.items.find(item=>item.policy.id===policyJob?.result?.policy_revision_id);
  return <div className="decision-workspace" role="region" aria-label="판정 방식과 평가">
    <div className="decision-heading"><div><h3>{view === "policy" ? "판정 기준 설정" : labeled ? "모델 평가" : "검토량 산정"}</h3>
      <p className="muted">{view==="policy"?"점수 분포에서 검토 범위 결정":labeled?"실제 레이블과 모델 출력 비교":"기존 판정 기준을 현재 데이터에 적용"}</p></div>
      <span className="chip">{labeled?"레이블 포함":"레이블 미포함"}</span></div>
    {error && <p role="alert">{error}</p>}
    {view === "policy" && <>
    <PolicyRuleEditor scoring={scoring} mode={mode} setMode={setMode} fixed={fixed} setFixed={setFixed}
      fraction={fraction} setFraction={setFraction} produced={produced} disabled={policySubmitting || Boolean(policyJob && !DONE.has(policyJob.status))} />
    <button className="primary-action" disabled={!canRun || policySubmitting || (policyJob !== null && !DONE.has(policyJob.status)) ||
      (mode === "fixed" ? !Number.isFinite(fixed) : mode === "produced" ? !produced : !(fraction > 0 && fraction < 1))}
      onClick={() => void createPolicy()}>{policySubmitting ? "저장 요청 중…" : "판정 기준 저장"}</button>
    {policyJob && <p role="status">판정 기준 · {jobStatusLabel(policyJob.status)}
      {policyJob.cancel_requested && policyJob.status === "Running" && " · 취소 요청됨"}
    </p>}
    {canCancel && policyJob && !DONE.has(policyJob.status) && !policyJob.cancel_requested &&
      <button className="secondary" onClick={() => void cancelPolicy()}>판정 기준 생성 취소</button>}
    {policyJob?.status === "Failed" && <p role="alert">기준 생성 실패 · {policyJob.error ?? policyJob.error_code}</p>}
    {latestPolicy && <div className="decision-saved" role="status"><div><span>저장된 기준 · {policyConditionLabel(latestPolicy.policy)}</span>
      <strong>{reviewedLabel(latestPolicy.review)}</strong></div>
      {canRun&&labeled&&<button type="button" className="secondary" onClick={()=>onEvaluatePolicy(latestPolicy.policy.id)}>이 기준 평가 →</button>}</div>}
    <PolicyComparison scoring={scoring} policies={appliedPolicies} onOpenResult={onOpenResult}
      onEvaluate={canRun&&labeled?onEvaluatePolicy:undefined} />
    </>}
    {view === "evaluation" && <>
    <section className="decision-evaluation-editor" aria-label="평가 설정">
    <div className="decision-policy-picker"><span>판정 기준</span>
      <WorkbenchSelect label="평가용 판정 기준" disabled={loadingPolicy||evaluationBusy} value={selection} options={policyOptions}
        onChange={value=>{setSelection(value);setPolicyIdDraft("");setPolicy(null);setError("");
          if(value&&value!=="manual")void loadPolicyById(value);}} />
    </div>
    {selection === "manual" && <label>판정 기준 ID
      <input disabled={loadingPolicy || evaluationBusy} value={policyIdDraft}
        onChange={event => {
          setPolicyIdDraft(event.target.value);
          setPolicy(null);
          setError("");
        }} />
    </label>}
    {selection && !policy && (loadingPolicy ? <p role="status">판정 기준 조회 중…</p> : <>
      <p className="hint">판정 기준 조회 필요</p>
      <button type="button" className="secondary"
        disabled={evaluationBusy || (selection === "manual" && !policyIdDraft.trim())}
        onClick={() => void loadPolicyById(selection === "manual" ? policyIdDraft.trim() : selection)}>
        판정 기준 조회
      </button>
    </>)}
    {policy && <div className="decision-selected-policy"><div><span>판정 조건</span><strong>{policyConditionLabel(policy)}</strong></div>
      <div><span>점수 경계</span><strong>{scoreText(policy.threshold)}</strong></div>
      <div><span>산정 데이터</span><strong>{sameScopeReview?"현재 분석":"다른 분석"}</strong></div></div>}
    {!labeled&&sameScopeReview&&policy&&<div className="decision-saved"><div><span>실제 검토량 · 저장된 판정 결과</span>
      <strong>{reviewedLabel(policy.decision_summary)}</strong></div><button type="button" className="secondary" onClick={()=>onOpenResult("policy",policy.id)}>기준 상세 →</button></div>}
    {!labeled&&!selection&&<p className="muted">순위와 분포는 분석 결과에서 확인할 수 있습니다.</p>}
    <button className="primary-action" disabled={!canEvaluate}
      onClick={() => void createEvaluation()}>{labeled?"평가 실행":"검토량 산정"}</button>
    </section>
    {evaluationJob && <p role="status">평가 작업 · {jobStatusLabel(evaluationJob.status)}
      {evaluationJob.cancel_requested && evaluationJob.status === "Running" && " · 취소 요청됨"}
    </p>}
    {canCancel && evaluationJob && !DONE.has(evaluationJob.status) && !evaluationJob.cancel_requested &&
      <button className="secondary" onClick={() => void cancelEvaluation()}>평가 취소 요청</button>}
    {evaluationJob?.status === "Failed" && <p role="alert">평가 실패 · {evaluationJob.error ?? evaluationJob.error_code}</p>}
    {evaluation && <div className="decision-evaluation-result">
      <EvaluationSummary evaluation={evaluation} />
      {(evaluation.policy_revision_id ?? null) !== selectedPolicyId &&
        <p className="hint">이전 평가 결과 · 선택 기준 변경</p>}
      <details className="score-meaning"><summary>평가 지표 정보</summary><p>순위 지표 및 판정 지표는 평가 레이블 기준입니다. 평가에 사용한 점수에서 임계값을 산정한 경우 동일 데이터 평가로 해석합니다.</p></details>
      <button type="button" className="secondary"
        onClick={() => onOpenResult("evaluation", evaluation.id)}>평가 상세 →</button>
    </div>}
    <PolicyComparison scoring={scoring} policies={appliedPolicies} onOpenResult={onOpenResult}
      onEvaluate={canRun&&labeled?(id)=>{setSelection(id);setPolicyIdDraft("");void loadPolicyById(id);}:undefined}
      evaluationBusy={evaluationBusy||loadingPolicy} />
    </>}
  </div>;
}
