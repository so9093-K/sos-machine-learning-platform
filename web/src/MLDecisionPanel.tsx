import { useJobPolling } from "./useJobPolling";
import { isTerminalJobStatus, cancelJob, latestJobSnapshot } from "./job-client";
import { useEffect, useRef, useState } from "react";
import { formatError, request, submitJob } from "./api";
import type {
  EvaluationRevision, Job, ModelRevision, ReusablePolicy, ScoringResult,
} from "./types";
import { policyConditionLabel, reviewedLabel } from "./analysis-history";
import { PolicyComparison, useAppliedPolicies } from "./PolicyComparison";
import { jobStatusLabel } from "./display-format";
import { EvaluationSummary } from "./EvaluationSummary";
import { PolicyRuleEditor, type PolicyMode } from "./PolicyRuleEditor";
import { producedThreshold } from "./ModelCreationEvidence";
import { readReusablePolicy, ReusablePolicyPicker, SelectedPolicyPreview } from "./ReusablePolicyPicker";

export type DecisionView = "policy" | "evaluation";
type Props = {
  scoring: ScoringResult;
  view: DecisionView;
  canRun: boolean;
  canCancel: boolean;
  initialFraction?: number; initialPolicyId?: string;
  onEvaluatePolicy: (id?:string)=>void; onHistoryRefresh:()=>void;
  onOpenResult: (kind: DecisionView | "scoring", id: string) => void;
};


/** null은 명시적 기준 미사용, undefined는 조회가 필요한 선택이다. */
function evaluationPolicyId(selection: string, loadedId: string | undefined, loading: boolean) {
  if (loading) return undefined;
  if (!selection) return null;
  return selection === loadedId ? selection : undefined;
}

/** Scoring Result를 변경하지 않고 정책·평가·개별 점수 설명을 재실행한다. */
export function MLDecisionPanel(props: Props) {
  // 예측값에는 임계값으로 나누는 판정이 없다.
  return props.scoring.score_direction === "predicted_quantity"
    ? <p className="muted">값 예측 결과에는 판정 기준과 평가를 적용하지 않습니다.</p> : <DecisionPanel {...props} />;
}

function DecisionPanel({ scoring, view, canRun, canCancel, onOpenResult, initialFraction, initialPolicyId, onEvaluatePolicy, onHistoryRefresh }: Props) {
  // produced는 모델 생산 기록의 임계값을 고정 임계값으로 제출하는 선택이다.
  const modelThreshold = scoring.score_direction === "higher_is_more_positive" ? scoring.score_summary.threshold : null;
  const defaultCriterion = typeof modelThreshold === "number" ? {threshold:modelThreshold, condition:"모델 분류 기준"} : null;
  const [mode, setMode] = useState<PolicyMode>(defaultCriterion && !initialFraction ? "produced" : "quantile");
  const [produced, setProduced] = useState<ReturnType<typeof producedThreshold>>(defaultCriterion);
  const [fixed, setFixed] = useState(typeof scoring.score_summary.score_mean === "number" ? Number(scoring.score_summary.score_mean.toPrecision(8)) : NaN);
  const [fraction, setFraction] = useState(initialFraction && initialFraction > 0 && initialFraction < 1 ? initialFraction : 0.05);
  const [policySubmitting, setPolicySubmitting] = useState(false);
  const [policyJob, setPolicyJob] = useState<Job | null>(null);
  const [selected, setSelected] = useState<ReusablePolicy | null>(null);
  const policy = selected?.policy;
  const selectionRevision=useRef(0);
  const [selection, setSelection] = useState(initialPolicyId ?? "");
  const [submitting, setSubmitting] = useState(false);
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
      .then(model => { if (alive) setProduced(producedThreshold(model) ?? defaultCriterion); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [scoring.model_revision_id, view]);

  const [policyReadError,setPolicyReadError]=useState("");
  const [evaluationReadError,setEvaluationReadError]=useState("");
  useJobPolling(policyJob?.id,{
    enabled:Boolean(policyJob&&!isTerminalJobStatus(policyJob.status)),intervalMs:1500,
    onSnapshot: next=>{setPolicyJob(current=>current?.id===next.id?latestJobSnapshot(current,next):current);setPolicyReadError("");},
    onReadError: e=>{setPolicyReadError(formatError(e));return true;},
  });
  useJobPolling(evaluationJob?.id,{
    enabled:Boolean(evaluationJob&&!isTerminalJobStatus(evaluationJob.status)),intervalMs:1500,
    onSnapshot: next=>{setEvaluationJob(current=>current?.id===next.id?latestJobSnapshot(current,next):current);setEvaluationReadError("");},
    onReadError: e=>{setEvaluationReadError(formatError(e));return true;},
  });
  useEffect(()=>setPolicyReadError(""),[policyJob?.id]);
  useEffect(()=>setEvaluationReadError(""),[evaluationJob?.id]);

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
    if (policyJob && isTerminalJobStatus(policyJob.status)) { void appliedPolicies.refresh(); onHistoryRefresh(); }
  }, [policyJob?.id, policyJob?.status]);

  useEffect(() => {
    if (evaluationJob && isTerminalJobStatus(evaluationJob.status)) {
      onHistoryRefresh();
      void appliedPolicies.refresh();
    }
  }, [evaluationJob?.id, evaluationJob?.status]);

  function choosePolicy(item:ReusablePolicy|null) {
    ++selectionRevision.current;
    setSelection(item?.policy.id??"");
    setSelected(item);
    setLoadingPolicy(false);
    setError("");
  }

  async function loadPolicyById(identifier: string) {
    if (!identifier) return;
    const revision=++selectionRevision.current;
    setSelection(identifier);
    setLoadingPolicy(true);
    setSelected(null);
    setError("");
    try {
      const loaded=await readReusablePolicy(scoring.id,identifier);
      if (revision===selectionRevision.current) setSelected(loaded);
    } catch (cause) {
      if(revision===selectionRevision.current)setError(formatError(cause));
    } finally {
      if(revision===selectionRevision.current)setLoadingPolicy(false);
    }
  }

  async function cancelPolicy() {
    if (!canCancel || !policyJob || isTerminalJobStatus(policyJob.status)) return;
    try {
      const updated = await cancelJob(policyJob.id);
      setPolicyJob(current => current?.id === updated.id ? latestJobSnapshot(current,updated) : current);
    } catch (e) { setError(formatError(e)); }
  }

  async function cancelEvaluation() {
    if (!canCancel || !evaluationJob || isTerminalJobStatus(evaluationJob.status)) return;
    try {
      const updated = await cancelJob(evaluationJob.id);
      setEvaluationJob(current => current?.id === updated.id ? latestJobSnapshot(current,updated) : current);
    } catch (e) { setError(formatError(e)); }
  }

  async function createPolicy() {
    if (!canRun || policySubmitting || (policyJob && !isTerminalJobStatus(policyJob.status))) return;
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

  const selectedPolicyId = evaluationPolicyId(selection, policy?.id, loadingPolicy);
  const evaluationBusy = submitting || (evaluationJob !== null && !isTerminalJobStatus(evaluationJob.status));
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

  const latestPolicy=appliedPolicies.items.find(item=>item.policy.id===policyJob?.result?.policy_revision_id);
  return <div className="decision-workspace" role="region" aria-label="판정 방식과 평가">
    <div className="decision-heading"><div><h3>{view === "policy" ? "판정 기준 설정" : labeled ? "모델 평가" : "검토량 산정"}</h3>
      <p className="muted">{view==="policy"?"점수 분포에서 검토 범위 결정":labeled?"실제 레이블과 모델 출력 비교":"기존 판정 기준을 현재 데이터에 적용"}</p></div>
      <span className="chip">{labeled?"레이블 포함":"레이블 미포함"}</span>
      {view==="policy"&&<button type="button" className="secondary" disabled={!canRun} onClick={()=>onEvaluatePolicy()}>기존 기준 적용 →</button>}</div>
    {error && <p role="alert">{error}</p>}
    {(policyReadError || evaluationReadError) && <p role="status" className="hint">작업 상태 연결 오류 · 재조회 중</p>}
    {view === "policy" && <>
    <PolicyRuleEditor scoring={scoring} mode={mode} setMode={setMode} fixed={fixed} setFixed={setFixed}
      fraction={fraction} setFraction={setFraction} produced={produced} disabled={policySubmitting || Boolean(policyJob && !isTerminalJobStatus(policyJob.status))} />
    <button className="primary-action" disabled={!canRun || policySubmitting || (policyJob !== null && !isTerminalJobStatus(policyJob.status)) ||
      (mode === "fixed" ? !Number.isFinite(fixed) : mode === "produced" ? !produced : !(fraction > 0 && fraction < 1))}
      onClick={() => void createPolicy()}>{policySubmitting ? "저장 요청 중…" : "판정 기준 저장"}</button>
    {policyJob && <p role="status">판정 기준 · {jobStatusLabel(policyJob.status)}
      {policyJob.cancel_requested && policyJob.status === "Running" && " · 취소 요청됨"}
    </p>}
    {canCancel && policyJob && !isTerminalJobStatus(policyJob.status) && !policyJob.cancel_requested &&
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
    <div className="decision-policy-picker"><div><strong>판정 기준</strong>
      {!selection&&labeled&&<p className="muted">{defaultCriterion ? "모델 기본 판정 기준" : "순위 평가 · 기준 미적용"}</p>}</div>
      <ReusablePolicyPicker scoringId={scoring.id} selectedId={selection} disabled={loadingPolicy||evaluationBusy}
        onSelect={choosePolicy} allowNone={labeled} onClear={()=>choosePolicy(null)}/>
    </div>
    {selection&&!selected&&(loadingPolicy?<p role="status">판정 기준 조회 중</p>:
      <button type="button" className="secondary" disabled={evaluationBusy} onClick={()=>void loadPolicyById(selection)}>다시 조회</button>)}
    {selected&&<SelectedPolicyPreview item={selected} scoring={scoring} evaluation={evaluation}
      onOpenSource={()=>onOpenResult("scoring",selected.policy.scoring_result_id)}/>}
    {!labeled&&sameScopeReview&&policy&&<button type="button" className="secondary" onClick={()=>onOpenResult("policy",policy.id)}>판정 결과 상세 →</button>}
    {!labeled&&!selection&&<p className="muted">순위와 분포는 분석 결과에서 확인할 수 있습니다.</p>}
    <button className="primary-action" disabled={!canEvaluate}
      onClick={() => void createEvaluation()}>{labeled?"평가 실행":"검토량 산정"}</button>
    </section>
    {evaluationJob && <p role="status">평가 작업 · {jobStatusLabel(evaluationJob.status)}
      {evaluationJob.cancel_requested && evaluationJob.status === "Running" && " · 취소 요청됨"}
    </p>}
    {canCancel && evaluationJob && !isTerminalJobStatus(evaluationJob.status) && !evaluationJob.cancel_requested &&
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
      onEvaluate={canRun&&labeled?(id)=>void loadPolicyById(id):undefined}
      evaluationBusy={evaluationBusy||loadingPolicy} />
    </>}
  </div>;
}
