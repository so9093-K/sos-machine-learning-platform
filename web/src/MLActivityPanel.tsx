import { WorkbenchSelect } from "./WorkbenchSelect";
import { useEffect, useState } from "react";
import { formatError, request } from "./api";
import { usePagedJobs } from "./usePagedJobs";
import type { MLResourceKind, WorkspaceTab } from "./PlatformNavigation";
import type { AnalysisTopic, Dataset, Job, JobSummary } from "./types";
import { jobConditionLabel, jobModelId, useEvaluationPolicies, useModelNames } from "./analysis-history";
import { formatRecordedAt, jobStatusLabel } from "./display-format";

type Kind = "scoring" | "policy" | "evaluation" | "explanation" | "playground";
const operations: Record<Kind, {
  label: string; tab: WorkspaceTab; resource?: MLResourceKind; field: string;
}> = {
  scoring: { label: "점수 계산", tab: "scoring", resource: "scoring", field: "scoring_result_id" },
  policy: { label: "판정 기준", tab: "policies", resource: "policy", field: "policy_revision_id" },
  evaluation: { label: "평가", tab: "evaluations", resource: "evaluation", field: "evaluation_revision_id" },
  explanation: { label: "설명", tab: "explanations", resource: "explanation", field: "explanation_result_id" },
  playground: { label: "단일 입력 실험", tab: "playground", field: "" },
};
type Activity = { id: string; kind: Kind; status: string; created: string;
  datasetId: string | null; modelId: string | null; condition: string | null; resultId: string | null; error: string | null; errorCode: string | null;
  cancelRequested: boolean };
const kindByJob: Record<string, Kind> = { ml_score: "scoring", ml_policy: "policy", ml_evaluate: "evaluation", ml_explain: "explanation", ml_playground: "playground" };
function toActivity(job: JobSummary | Job, kind: Kind, policies: ReturnType<typeof useEvaluationPolicies>): Activity {
  const value = job.result?.[operations[kind].field];
  return { id: job.id, kind, status: job.status, created: job.created_at,
    datasetId: job.dataset_id ?? null, modelId: jobModelId(job), condition: jobConditionLabel(job, policies),
    resultId: typeof value === "string" ? value : null,
    error: job.error ?? null, errorCode: job.error_code ?? null,
    cancelRequested: job.cancel_requested === true };
}

type JobDetail = {
  status: string;
  cancel_requested?: boolean;
  error?: string | null;
  error_code?: string | null;
  spec?: unknown;
  attempts?: unknown;
};
function ActivityJobDetails({ job, canCancel, onChanged }: {
  job: Activity;
  canCancel: boolean;
  onChanged: () => void;
}) {
  const [detail, setDetail] = useState<JobDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  async function loadDetails() {
    if (loading) return;
    setLoading(true);
    setError("");
    try {
      const result = await request<JobDetail>(
        `/api/jobs/${encodeURIComponent(job.id)}`);
      setDetail(result);
    } catch (e) { setError(formatError(e)); }
    finally { setLoading(false); }
  }
  async function cancel() {
    if (!canCancel || !detail || !["Queued", "Running"].includes(detail.status) ||
      detail.cancel_requested || cancelling) return;
    setCancelling(true);
    setError("");
    try {
      const updated = await request<JobDetail>(
        `/api/jobs/${encodeURIComponent(job.id)}/cancel`,
        { method: "POST" },
      );
      setDetail(updated);
      setNotice("취소 요청이 접수됐습니다. 실제 종료 상태는 다시 조회해 확인하세요.");
      onChanged();
    } catch (e) { setError(formatError(e)); }
    finally { setCancelling(false); }
  }
  useEffect(() => { void loadDetails(); }, []);
  return <details className="ml-activity-details" open onToggle={event => {
    if (event.currentTarget.open && !detail && !loading && !error) void loadDetails();
  }}>
    <summary>실행 상세</summary>
    {loading && <p role="status">실행 상세 조회 중…</p>}
    {error && <div><p role="alert">{error}</p>
      <button className="secondary" onClick={() => void loadDetails()}>다시 조회</button></div>}
    {notice && <p role="status">{notice}</p>}
    {detail && <>
      <p className="hint">마지막 상세 조회 상태: {jobStatusLabel(detail.status)}
        {detail.cancel_requested ? " · 취소 요청 중" : ""}
        {detail.error_code ? ` · 오류 코드 ${detail.error_code}` : ""}</p>
      {detail.error && <p role="alert">{detail.error}</p>}
      <pre>{JSON.stringify({ spec: detail.spec ?? "제공되지 않음",
        attempts: detail.attempts ?? "상세 API에 실행 시도 정보 없음" }, null, 2)}</pre>
      <div className="ml-activity-actions">
        {canCancel && ["Queued", "Running"].includes(detail.status) &&
          !detail.cancel_requested && <button className="secondary"
            disabled={cancelling || loading} onClick={() => void cancel()}>
            {cancelling ? "취소 요청 중…" : "작업 취소 요청"}
          </button>}
        <button className="secondary" disabled={loading}
          onClick={() => void loadDetails()}>상태 다시 조회</button>
      </div>
    </>}
  </details>;
}

/** 조회된 Job 페이지에 있는 활동만 보여준다. 전체 Job 수나 완료 진행률을 추정하지 않는다. */
export function MLActivityPanel({ compact = false, canCancel = false, datasets = [], topics, onNavigate,
  onOpenResource, onViewAll, selectedJobId, onSelectJob }: {
  compact?: boolean;
  canCancel?: boolean;
  datasets?: Dataset[];
  topics: readonly AnalysisTopic[] | null;
  onNavigate: (tab: WorkspaceTab) => void;
  onOpenResource: (kind: MLResourceKind, id: string) => void;
  onViewAll?: () => void;
  selectedJobId?: string;
  onSelectJob?: (id: string) => void;
}) {
  // 서버의 복수 종류 필터·공통 커서를 사용해 하나의 시간순 이력을 조회한다.
  const history = usePagedJobs("ml_score", "ml_policy", "ml_evaluate", "ml_explain", "ml_playground");
  const [filter, setFilter] = useState<Kind | "all">("all");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [directJob, setDirectJob] = useState<Job | null>(null);
  const [directError, setDirectError] = useState("");
  async function refresh() {
    setLoading(true);
    try { await history.refresh(); setError(""); }
    catch (e) { setError(formatError(e)); }
    finally { setLoading(false); }
  }
  useEffect(() => { void refresh(); }, []);
  const selectedInPage = history.items.some(job => job.id === selectedJobId);
  useEffect(() => {
    let active = true;
    setDirectJob(null); setDirectError("");
    if (!selectedJobId || selectedInPage) return;
    void request<Job>(`/api/jobs/${encodeURIComponent(selectedJobId)}`).then(job => {
      if (!active) return;
      if (job.id !== selectedJobId || !kindByJob[job.kind]) throw new Error("모델 작업을 찾을 수 없습니다.");
      setDirectJob(job);
    }).catch(e => { if (active) setDirectError(formatError(e)); });
    return () => { active = false; };
  }, [selectedJobId, selectedInPage]);
  const merged = directJob && !history.items.some(job=>job.id===directJob.id) ? [directJob,...history.items] : history.items;
  const policies = useEvaluationPolicies(merged.filter(job => job.kind === "ml_evaluate"));
  const items = merged.flatMap(job => kindByJob[job.kind] ? [toActivity(job, kindByJob[job.kind], policies)] : [])
    .filter(job => filter === "all" || filter === job.kind)
    .sort((a,b)=>b.created.localeCompare(a.created) || b.id.localeCompare(a.id))
    .slice(0, compact ? 4 : undefined);
  const modelName = useModelNames(items.map(job => job.modelId), topics);
  const matches = items.filter(job => (statusFilter === "all" || statusFilter === job.status) &&
    [operations[job.kind].label, job.condition, datasets.find(d => d.id === job.datasetId)?.name,
      modelName(job.modelId), job.id].some(value => value?.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())));

  // 작업 이력 화면에서는 위의 종류 탭이 제목 역할을 하므로 같은 제목을 반복하지 않는다.
  return <section className="panel ml-activity" aria-labelledby={compact ? "recent-ml-heading" : undefined}
    aria-label={compact ? undefined : "모델 적용 작업"}>
    <div className="panel-head"><div>
      <h3 id={compact ? "recent-ml-heading" : undefined}>{compact ? "최근 모델 적용 작업" : "모델 작업"}</h3>
    </div>
      {compact
        ? <button className="secondary" onClick={onViewAll ?? (() => onNavigate("ml-jobs"))}>작업 이력 →</button>
        : <button className="secondary" disabled={loading} onClick={() => void refresh()}>
          {loading ? "조회 중…" : "다시 조회"}</button>}
    </div>
    {!compact && <div className="activity-toolbar">
      <input type="search" aria-label="모델 작업 검색" value={search} placeholder="데이터·모델·조건 검색"
        onChange={event => setSearch(event.target.value)} />
      <WorkbenchSelect label="작업 유형" value={filter}
        options={[{ value: "all", label: "전체 작업 유형" }, ...(Object.keys(operations) as Kind[]).map(kind => ({value:kind,label:operations[kind].label}))]}
        onChange={value => setFilter(value as Kind | "all")} />
      <WorkbenchSelect label="작업 상태" value={statusFilter}
        options={[{value:"all",label:"전체 상태"}, ...["Queued","Running","Succeeded","Failed","Cancelled"].map(value => ({value,label:jobStatusLabel(value)}))]}
        onChange={setStatusFilter}/>
      <span className="muted">{matches.length}건 · 조회된 목록</span>
    </div>}
    {loading && <p role="status" className="hint">조회 가능한 ML 작업 이력을 확인하는 중입니다.</p>}
    {error && <p className="hint" role="alert">{error}</p>}
    {directError && <p className="hint" role="alert">{directError}</p>}
    <div className="ml-activity-list">
      {matches.map(job => <article className={"ml-activity-row" + (selectedJobId === job.id ? " is-selected" : "")} key={job.kind + ":" + job.id}>
        <div className="ml-activity-title">
          <strong>{operations[job.kind].label}{job.condition && ` · ${job.condition}`}
            {job.datasetId && <span> · {datasets.find(d => d.id === job.datasetId)?.name ??
              "Dataset " + job.datasetId.slice(0, 8)}</span>}</strong>
          <span className="ml-activity-meta" title={"Job " + job.id}>
            {[modelName(job.modelId), formatRecordedAt(job.created)].filter(Boolean).join(" · ")}</span>
          {job.status === "Failed" && <span className="ml-activity-error" title={job.errorCode ?? undefined}>
            {job.error ?? job.errorCode ?? "작업 실패"}</span>}
        </div>
        <span className={`status ${job.status.toLowerCase()}`}>
          {jobStatusLabel(job.status)}{job.cancelRequested ? " · 취소 요청 중" : ""}
        </span>
        <div className="ml-activity-actions">
          {job.resultId && operations[job.kind].resource && <button className="secondary"
            onClick={() => onOpenResource(operations[job.kind].resource!, job.resultId!)}>
            결과 보기 →
          </button>}
          {!compact && onSelectJob && <button className="secondary" aria-pressed={selectedJobId === job.id}
            onClick={() => onSelectJob(job.id)}>작업 상세</button>}
          {compact && <button className="secondary" onClick={() => onNavigate(operations[job.kind].tab)}>실행 화면</button>}
        </div>
        {!compact && (!onSelectJob || selectedJobId === job.id) && <ActivityJobDetails key={job.id} job={job} canCancel={canCancel}
          onChanged={() => void refresh()}/>}
      </article>)}
      {!loading && matches.length === 0 && <p className="muted">
        {error ? "일부 이력을 조회하지 못해 표시할 작업이 없습니다." : items.length ? "검색 조건과 일치하는 작업 없음" : "조회된 모델 작업 없음"}
      </p>}
    </div>
    {!compact && history.nextCursor && <button className="secondary" onClick={() => void history.loadMore().catch(e=>setError(formatError(e)))}>
      이전 작업 추가 조회
    </button>}
  </section>;
}
