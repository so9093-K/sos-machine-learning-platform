import { useEffect, useRef, useState } from "react";
import { formatError, jsonPost, request } from "./api";
import { formatRecordedAt } from "./display-format";
import { modelAvailableForNewWork } from "./ModelOffering";
import type { ModelRevision, ServingEndpoint } from "./types";

const FAILED = new Set(["DEPLOY_FAILED", "UNHEALTHY"]);

/** 선택 판본과 Endpoint 활성·전환 판본을 대조한다. 다른 판본의 ready를 재사용하지 않는다. */
export function modelServingStatus(endpoint: ServingEndpoint, modelId: string): string {
  if (endpoint.desired_state === "stopped") return "중단됨";
  const active = endpoint.active_model_revision_id === modelId;
  const pending = endpoint.pending_model_revision_id === modelId;
  if (active && endpoint.ready) return endpoint.runtime.reachable
    ? "모델 실행 준비 완료" : "모델 준비 완료 · 운영 상태 조회 실패";
  const application = active ? endpoint.runtime.active : pending ? endpoint.runtime.pending : null;
  if (FAILED.has(application?.status ?? "")) return "이 버전 배포 실패";
  if (!endpoint.runtime.reachable) return "모델 준비 전 · 운영 상태 조회 실패";
  return pending ? "새 버전 배포 준비 중" : active ? "모델 복구 중" : "서비스 연결 확인 중";
}

/** 준비 중에는 짧게 확인하고, 명시적 실패는 복구 확인 간격을 늦춘다. */
export function modelServingPollMs(items: ServingEndpoint[]): number {
  const delays = items.filter(item => item.desired_state === "serving").flatMap(item => {
    if (!item.runtime.reachable) return [10000];
    const pendingFailed = FAILED.has(item.runtime.pending?.status ?? "");
    const activeFailed = FAILED.has(item.runtime.active?.status ?? "");
    if (item.pending_model_revision_id && !pendingFailed) return [5000];
    if (pendingFailed || activeFailed) return [30000];
    return item.ready ? [] : [5000];
  });
  return delays.length ? Math.min(...delays) : 30000;
}

/** 기존 Serving API로 판본의 배포를 확인하고 명시적 최초 배포를 요청한다. */
export function ModelServingPanel({ model, canManage = false, onOpenServing, revision = 0 }: {
  model: ModelRevision; canManage?: boolean; onOpenServing?: () => void; revision?: number;
}) {
  const [state, setState] = useState<{ items: ServingEndpoint[] | null; error: string; loading: boolean; checkedAt: string | null }>({ items: null, error: "", loading: true, checkedAt: null });
  const [retry, setRetry] = useState(0);
  const [page, setPage] = useState(0);
  const [name, setName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [notice, setNotice] = useState("");
  const busy = useRef(false);
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const items = await request<ServingEndpoint[]>(`/api/serving/endpoints?model_revision_id=${encodeURIComponent(model.id)}`);
        if (!active) return;
        setState({ items, error: "", loading: false, checkedAt: new Date().toISOString() });
        const delay = modelServingPollMs(items);
        timer = setTimeout(() => void load(), delay);
      } catch (cause) {
        if (!active) return;
        setState(previous => ({ ...previous, error: formatError(cause), loading: false }));
        timer = setTimeout(() => void load(), 10000);
      }
    }
    setState(previous => ({ ...previous, loading: true }));
    void load();
    return () => { active = false; clearTimeout(timer); };
  }, [model.id, revision, retry]);
  const pageCount = Math.max(1, Math.ceil((state.items?.length ?? 0) / 5));
  const currentPage = Math.min(page, pageCount - 1);
  const eligible = modelAvailableForNewWork(model);
  async function deploy(event: React.FormEvent) {
    event.preventDefault();
    if (busy.current || !eligible || !canManage || state.loading || state.error) return;
    busy.current = true; setSubmitting(true); setSubmitError(""); setNotice("");
    try {
      const endpoint = await jsonPost<ServingEndpoint>("/api/serving/endpoints", { name: name.trim(), model_revision_id: model.id });
      if (!mounted.current) return;
      setNotice(`${endpoint.name} · 배포 요청 접수. 현재 모델 준비 상태는 위 목록에서 확인하세요.`);
      setName("");
    } catch (cause) {
      if (mounted.current) setSubmitError(`${formatError(cause)} 배포 상태를 다시 확인한 뒤 재시도하세요.`);
    } finally {
      busy.current = false;
      if (mounted.current) { setSubmitting(false); setRetry(value => value + 1); }
    }
  }
  return <section className="model-serving" aria-label="모델 온라인 배포">
    <div className="panel-head"><h3>온라인 배포</h3>
      <button type="button" className="secondary" disabled={state.loading || submitting}
        onClick={() => setRetry(value => value + 1)}>배포 상태 다시 조회</button></div>
    <p className="hint">현재 모델의 온라인 추론 배포 및 서비스 상태</p>
    <p className="hint">모델 실행 준비 상태입니다. 실제 추론에는 모델 사용 권한, API 호출 권한, 입력 조건이 적용됩니다.</p>
    {state.checkedAt && <p className="hint">마지막 확인 <time dateTime={state.checkedAt}>{formatRecordedAt(state.checkedAt)}</time> · 정상·중단 상태도 30초마다 갱신</p>}
    {state.loading && <p role="status">배포 상태 조회 중…</p>}
    {state.error && <p role="alert">배포 상태 조회 실패 · {state.error}{state.items ? " · 표시는 마지막 확인 기록입니다." : ""}</p>}
    {!state.loading && !state.error && state.items?.length === 0 && <p>조회 가능한 이 버전의 온라인 배포 기록이 없습니다.</p>}
    {state.items && <ul className="model-serving-list">{state.items.slice(currentPage * 5, (currentPage + 1) * 5).map(endpoint => <li key={endpoint.id}>
      <strong>{endpoint.name}</strong><span>{modelServingStatus(endpoint, model.id)}</span>
      {endpoint.manageable && (endpoint.active_model_revision_id === model.id
        ? endpoint.runtime.active : endpoint.runtime.pending)?.status_reason && <small>{
        (endpoint.active_model_revision_id === model.id ? endpoint.runtime.active : endpoint.runtime.pending)?.status_reason}</small>}
    </li>)}</ul>}
    {pageCount > 1 && <div className="feature-result-pages">
      <span>{currentPage + 1} / {pageCount} · 한 번에 5개</span>
      <button type="button" className="secondary" disabled={currentPage === 0}
        onClick={() => setPage(currentPage - 1)}>이전 추론 서비스</button>
      <button type="button" className="secondary" disabled={currentPage + 1 === pageCount}
        onClick={() => setPage(currentPage + 1)}>다음 추론 서비스</button>
    </div>}
    {canManage && onOpenServing && <button type="button" className="secondary" onClick={onOpenServing}>추론 서비스 관리 →</button>}
    {canManage && <details className="model-deployment-form"><summary>새 추론 서비스 배포</summary>
      <p>대상 · {model.id}</p>
      <p className="hint">배포에는 실행 자원이 필요하며 모델 공유 설정은 유지됩니다.</p>
      {!eligible && <p>삭제됐거나 삭제 중인 버전, 보관된 버전 또는 보관된 모델 그룹의 버전은 배포할 수 없습니다.</p>}
      <form onSubmit={event => void deploy(event)}>
        <label>서비스 이름<input required minLength={2} maxLength={63} pattern="[a-z0-9][a-z0-9-]*[a-z0-9]"
          value={name} disabled={submitting} onChange={event => setName(event.target.value)}
          placeholder="예: activity-service" /></label>
        <p className="hint">영문 소문자·숫자·하이픈, 2–63자 · 처음과 끝은 영문 또는 숫자</p>
        <button type="submit" disabled={!eligible || submitting || state.loading || Boolean(state.error)}>
          {submitting ? "배포 요청 중…" : "서비스 배포"}</button>
      </form>
    </details>}
    {submitError && <p role="alert">{submitError}</p>}
    {notice && <p role="status">{notice}</p>}
  </section>;
}
