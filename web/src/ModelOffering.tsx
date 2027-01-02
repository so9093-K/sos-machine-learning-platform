import { useEffect, useId, useRef, useState } from "react";
import { formatError, request } from "./api";
import { formatRecordedAt } from "./display-format";
import { PublishedEvaluationsEditor } from "./PublishedEvaluations";
import { PublishedRecordsEditor } from "./PublishedRecords";
import type { ModelOfferingState, ModelRevision } from "./types";

/** 모델 판본의 제공 상태를 조회한다. 제공한 적이 없으면 offered=false로 응답한다. */
export function useModelOffering(modelId: string | null, refreshKey = 0) {
  const [state, setState] = useState<{ id: string; value: ModelOfferingState | null; error: string } | null>(null);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    if (!modelId) return;
    let active = true;
    setLoading(true);
    void request<ModelOfferingState>(`/api/ml/models/${encodeURIComponent(modelId)}/offering`)
      .then(value => { if (active) setState({ id: modelId, value, error: "" }); })
      .catch(cause => { if (active) setState(previous => ({ id: modelId,
        value: previous?.id === modelId ? previous.value : null, error: formatError(cause) })); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [modelId, revision, refreshKey]);
  const current = modelId && state?.id === modelId ? state : null;
  return {
    offering: current?.value ?? null,
    error: current?.error ?? "",
    loading,
    accept: (value: ModelOfferingState) => {
      if (modelId) setState({ id: modelId, value, error: "" });
    },
    reload: () => setRevision(value => value + 1),
  };
}

/** 서버의 신규 사용 판정(model_use.use_blocked)과 같다. 활성이고 판본·그룹이 보관되지 않아야 한다. */
export function modelAvailableForNewWork(model: ModelRevision): boolean {
  return model.new_work_block_reason === null;
}

/** 서버의 신규 적용 규칙과 같다. 새 사용이 가능해야 하고, 소유자·관리자가 아니면 제공 중이어야 한다. */
export function canApplyModel(offering: ModelOfferingState) {
  return offering.can_apply;
}

function OfferingEditor({ model, offering, disabled, statusError, onSaved, onRetry }: {
  model: ModelRevision; offering: ModelOfferingState; disabled: boolean; statusError: boolean;
  onSaved: (value: ModelOfferingState) => void; onRetry: () => void;
}) {
  const [title, setTitle] = useState(offering.title ?? model.display_name ?? "");
  const [description, setDescription] = useState(offering.description ?? "");
  const [operation, setOperation] = useState<"save" | "withdraw" | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [confirmWithdrawal, setConfirmWithdrawal] = useState(false);
  const mounted = useRef(true);
  const busy = useRef(false);
  const withdrawalTrigger = useRef<HTMLButtonElement>(null);
  const fieldId = useId();
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => { setDescription(offering.description ?? ""); }, [offering.description]);
  useEffect(() => { setTitle(offering.title ?? model.display_name ?? ""); }, [offering.title, model.display_name]);
  useEffect(() => { if (!offering.offered) setConfirmWithdrawal(false); }, [offering.offered]);
  // 조회에 성공해야 새 상태 객체가 오며, 실패한 재조회는 이전 객체를 유지한다.
  // 새로 확인한 서버 상태가 있으면 이전 요청의 확인 실패는 더 이상 현재 상황이 아니다.
  useEffect(() => { setError(""); }, [offering]);
  const length = Array.from(description.trim()).length;
  const validTitle = Array.from(title.trim()).length > 0 && Array.from(title.trim()).length <= 80;
  const eligible = modelAvailableForNewWork(model);
  const verb = offering.offered ? "저장" : "제공";
  async function change(action: "save" | "withdraw") {
    if (disabled || busy.current || (action === "save" && (!eligible || !validTitle || length < 1 || length > 1000)) ||
      (action === "withdraw" && (!offering.offered || !confirmWithdrawal))) return;
    busy.current = true; setOperation(action); setError(""); setNotice("");
    try {
      const next = await request<ModelOfferingState>(`/api/ml/models/${encodeURIComponent(model.id)}/offering`, {
        method: action === "save" ? "PUT" : "DELETE",
        ...(action === "save" ? { headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: title.trim(), description: description.trim() }) } : {}),
      });
      if (!mounted.current) return;
      setConfirmWithdrawal(false);
      onSaved(next);
      setNotice(next.offered ? "제공 상태를 저장했습니다."
        : "제공 중단 완료 · 기존 결과 유지");
    } catch (cause) {
      if (mounted.current) setError(`저장 요청 확인 실패 · ${formatError(cause)} · 제공 상태를 다시 조회해 접수 여부를 확인하세요.`);
    } finally {
      busy.current = false;
      if (mounted.current) setOperation(null);
    }
  }
  const form = <form onSubmit={event => { event.preventDefault(); void change("save"); }}>
    <label htmlFor={`${fieldId}-title`}>모델 이름</label>
    <input id={`${fieldId}-title`} value={title} required maxLength={80}
      aria-describedby={`${fieldId}-title-guide`} disabled={disabled || Boolean(operation)}
      onChange={event => setTitle(event.target.value)} />
    <p id={`${fieldId}-title-guide`} className="md-caption">모델 이용자에게 표시되는 이름 · 저장 시 제공</p>
    <label htmlFor={fieldId}>모델 사용 안내</label>
    <p id={`${fieldId}-guide`} className="md-caption">사용 목적, 적용할 데이터 및 환경, 주의사항 · 모델 이용자에게 표시</p>
    <textarea id={fieldId} value={description} rows={5} required
      aria-describedby={`${fieldId}-guide ${fieldId}-length`}
      disabled={disabled || Boolean(operation)} onChange={event => setDescription(event.target.value)} />
    <span id={`${fieldId}-length`} className="hint">{length.toLocaleString("ko-KR")} / 1,000자
      {length > 1000 ? " · 1,000자 이하로 줄여야 합니다" : ""}</span>
    {!eligible && <p className="hint">삭제됐거나 삭제 중인 버전, 보관된 버전 또는 보관된 모델 그룹의 버전은 제공할 수 없습니다.</p>}
    <div className="model-offering-submit">
      <button type="submit" disabled={disabled || Boolean(operation) || !eligible || !validTitle || length < 1 || length > 1000}>
        {operation === "save" ? "제공 상태 저장 중…" : offering.offered ? "제공 정보 저장"
          : offering.withdrawn_at ? "모델 다시 제공" : "모델 제공"}
      </button>
      {eligible && length < 1 && <span className="md-caption">사용 안내 입력 후 {verb}</span>}
    </div>
  </form>;
  return <div className="model-offering-management">
    {offering.offered
      ? <details><summary>모델 제공 정보 수정</summary>{form}</details>
      : <><h4>{offering.withdrawn_at ? "모델 다시 제공" : "모델 제공 등록"}</h4>{form}</>}
    {offering.offered && <div className="model-offering-withdraw">
      <button ref={withdrawalTrigger} type="button" className="secondary" disabled={disabled || Boolean(operation)}
        aria-expanded={confirmWithdrawal} aria-controls={`${fieldId}-confirmation`}
        onClick={() => setConfirmWithdrawal(value => !value)}>모델 제공 중단</button>
      {confirmWithdrawal ? <div id={`${fieldId}-confirmation`} className="notice-blocked" role="group" aria-labelledby={`${fieldId}-withdraw`}>
        <h4 id={`${fieldId}-withdraw`}>모델 제공 중단 확인</h4>
        <p>대상 버전 · {model.id}</p>
        <p>다른 사용자의 신규 모델 적용 중단 · 기존 결과 유지 · 다시 제공 가능</p>
        <button type="button" disabled={disabled || Boolean(operation)} onClick={() => void change("withdraw")}>
          {operation === "withdraw" ? "제공 중단 중…" : "제공 중단 확인"}</button>
        <button type="button" className="secondary" disabled={Boolean(operation)} onClick={() => {
          setConfirmWithdrawal(false); withdrawalTrigger.current?.focus();
        }}>취소</button>
      </div> : null}
    </div>}
    {/* 상태 조회도 실패했으면 패널의 다시 조회 버튼 하나만 둔다. */}
    {error && <div role="alert" className="model-offering-failure"><p>{error}</p>
      {!statusError && <button type="button" className="secondary" disabled={disabled || Boolean(operation)}
        onClick={onRetry}>제공 상태 다시 조회</button>}</div>}
    {notice && <p role="status">{notice}</p>}
  </div>;
}

/** 모델 상세에서 제공 상태와 명시적 제공 관리를 보인다. */
export function ModelOfferingPanel({ model, offering, error, loading, canManage, onRetry, onSaved, onOpenCatalog }: {
  model: ModelRevision;
  offering: ModelOfferingState | null;
  error: string;
  loading: boolean;
  canManage: boolean;
  onRetry: () => void;
  onSaved: (value: ModelOfferingState) => void;
  onOpenCatalog: () => void;
}) {
  const [evaluationEditorLoaded, setEvaluationEditorLoaded] = useState(false);
  const [recordEditorLoaded, setRecordEditorLoaded] = useState(false);
  if (!offering && error) return <section className="md-offering" role="alert">
    <h3>모델 제공</h3><p>제공 상태 조회 실패 · {error}</p>
    <button type="button" className="secondary" onClick={onRetry}>다시 조회</button>
  </section>;
  if (!offering) return <p className="muted" role="status">모델 제공 상태 조회 중</p>;
  const editable = canManage && model.lifecycle_state === "Active";
  return <section className="md-offering" aria-label="모델 제공 관리">
    <div className="md-section-title"><div><h3>모델 제공</h3>
      <p>{offering.offered ? "모델 이용자 대상 제공 중"
        : offering.withdrawn_at ? "제공 중단 · 기존 결과 유지" : "소유자 및 관리자 전용"}</p></div>
      <span className="md-tag">{offering.offered ? "제공 중" : offering.withdrawn_at ? "중단" : "미제공"}</span></div>
    {offering.offered_at && offering.offered && <p className="md-caption">제공 시작 · {formatRecordedAt(offering.offered_at)}</p>}
    {offering.withdrawn_at && !offering.offered && <p className="md-caption">제공 중단 · {formatRecordedAt(offering.withdrawn_at)}</p>}
    {loading && <p role="status" className="muted">제공 상태 조회 중</p>}
    {error && <div role="alert"><p>제공 상태 조회 실패 · {error}</p><button type="button" className="secondary" disabled={loading} onClick={onRetry}>다시 조회</button></div>}
    {editable && <OfferingEditor key={model.id} model={model} offering={offering}
      disabled={loading || Boolean(error)} statusError={Boolean(error)} onSaved={onSaved} onRetry={onRetry} />}
    {editable && <details className="md-disclosure" onToggle={event => { if (event.currentTarget.open) setEvaluationEditorLoaded(true); }}>
      <summary>모델 평가 공유 설정 · {offering.published_evaluations?.length ?? 0}건</summary>
      {evaluationEditorLoaded && <PublishedEvaluationsEditor key={model.id} modelId={model.id} offering={offering} onSaved={onSaved}/>}
    </details>}
    {editable && <details className="md-disclosure" onToggle={event => { if (event.currentTarget.open) setRecordEditorLoaded(true); }}>
      <summary>Playground 공개 기록 설정 · {offering.published_records?.length ?? 0}건</summary>
      {recordEditorLoaded && <PublishedRecordsEditor key={model.id} modelId={model.id} offering={offering} onSaved={onSaved}/>}
    </details>}
    {offering.offered && !loading && !error && <button type="button" className="secondary md-fit" onClick={onOpenCatalog}>모델 목록 →</button>}
  </section>;
}
