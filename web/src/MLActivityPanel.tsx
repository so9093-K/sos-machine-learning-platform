import { useJobPolling } from "./useJobPolling";
import { isTerminalJobStatus, readJob, cancelJob, latestJobSnapshot } from "./job-client";
import { WorkbenchSelect } from "./WorkbenchSelect";
import { useEffect, useRef, useState } from "react";
import { formatError } from "./api";
import { useActiveJobHistory, usePagedJobs } from "./usePagedJobs";
import type { MLResourceKind } from "./PlatformNavigation";
import type { Dataset, Job, JobKind, JobSummary } from "./types";
import { jobConditionLabel, jobModelId, useEvaluationPolicies, useModelNames } from "./analysis-history";
import { formatRecordedAt, jobStatusLabel } from "./display-format";

type Kind = "scoring" | "policy" | "evaluation" | "explanation" | "playground" | "training" | "import";
const operations: Record<Kind, {
  label: string; resource?: MLResourceKind; field: string;
}> = {
  scoring: { label: "점수 계산", resource: "scoring", field: "scoring_result_id" },
  policy: { label: "판정 기준", resource: "policy", field: "policy_revision_id" },
  evaluation: { label: "평가", resource: "evaluation", field: "evaluation_revision_id" },
  explanation: { label: "설명", resource: "explanation", field: "explanation_result_id" },
  playground: { label: "단일 입력 실험", field: "" },
  training: {label:"모델 학습",resource:"model",field:"model_revision_id"},
  import: {label:"모델 연결",resource:"model",field:"model_revision_id"},
};
type Activity = { id: string; kind: Kind; status: string; created: string;
  datasetId: string | null; modelId: string | null; condition: string | null; resultId: string | null; error: string | null; errorCode: string | null;
  cancelRequested: boolean };
const kindByJob: Record<string, Kind> = { ml_score: "scoring", ml_policy: "policy", ml_evaluate: "evaluation", ml_explain: "explanation", ml_playground: "playground", ml_train:"training", ml_import:"import" };
const usageKinds:JobKind[]=["ml_score","ml_policy","ml_evaluate","ml_explain","ml_playground"];
const supplyKinds:JobKind[]=["ml_train","ml_import"];
const isSupply=(kind:string)=>kind==="training"||kind==="import";
function toActivity(job: JobSummary | Job, kind: Kind, policies: ReturnType<typeof useEvaluationPolicies>): Activity {
  const value = job.result?.[operations[kind].field];
  return { id: job.id, kind, status: job.status, created: job.created_at,
    datasetId: job.dataset_id ?? null, modelId: isSupply(kind) && typeof value==="string" ? value : jobModelId(job), condition: jobConditionLabel(job, policies),
    resultId: typeof value === "string" ? value : null,
    error: job.error ?? null, errorCode: job.error_code ?? null,
    cancelRequested: job.cancel_requested === true };
}

function ActivityJobDetails({ job, canCancel, onChanged }: {
  job: Activity;
  canCancel: boolean;
  onChanged: () => void;
}) {
  const [detail, setDetail] = useState<Job | null>(null);
  const [loading, setLoading] = useState(true);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [revision,setRevision]=useState(0);
  const lastStatus=useRef(job.status);
  function loadDetails(){setLoading(true);setError("");setRevision(value=>value+1);}
  useJobPolling(job.id,{revision,initialDelayMs:0,
    onSnapshot: next=>{
      setDetail(previous=>latestJobSnapshot(previous,next));setError("");setLoading(false);
      if(lastStatus.current!==next.status&&isTerminalJobStatus(next.status))onChanged();
      lastStatus.current=next.status;
    },
    onReadError: cause=>{setError(formatError(cause));setLoading(false);return false;},
  });
  async function cancel() {
    if (!canCancel || !detail || isTerminalJobStatus(detail.status) ||
      detail.cancel_requested || cancelling) return;
    setCancelling(true);
    setError("");
    try {
      const updated = await cancelJob(job.id);
      setDetail(previous=>latestJobSnapshot(previous,updated));
      setNotice("취소 요청이 접수됐습니다. 실제 종료 상태는 다시 조회해 확인하세요.");
      onChanged();
    } catch (e) { setError(formatError(e)); }
    finally { setCancelling(false); }
  }

  return <section className="ml-activity-details" aria-label="작업 상세">
    <h4>작업 상세</h4>
    {loading && <p role="status">실행 상세 조회 중…</p>}
    {error && <div><p role="alert">{error}</p>
      <button className="secondary" onClick={() => void loadDetails()}>다시 조회</button></div>}
    {notice && <p role="status">{notice}</p>}
    {detail && <>
      <dl className="activity-detail-facts">
        <div><dt>작업 상태</dt><dd>{jobStatusLabel(detail.status)}{detail.cancel_requested ? " · 취소 요청 중" : ""}</dd></div>
        {detail.updated_at && <div><dt>최근 변경</dt><dd>{formatRecordedAt(detail.updated_at)}</dd></div>}
        {typeof detail.result?.row_count === "number" && <div><dt>관측값</dt><dd>{detail.result.row_count.toLocaleString("ko-KR")}건</dd></div>}
        {typeof detail.result?.anomaly_score === "number" && <div><dt>이상 점수</dt><dd>{detail.result.anomaly_score.toLocaleString("ko-KR",{maximumFractionDigits:6})}</dd></div>}
        {typeof detail.result?.predicted_value === "number" && <div><dt>예측값</dt><dd>{detail.result.predicted_value.toLocaleString("ko-KR",{maximumFractionDigits:2})}</dd></div>}
        {typeof detail.result?.positive_score === "number" && <div><dt>대상 클래스 점수</dt><dd>{detail.result.positive_score.toFixed(4)}</dd></div>}
        {detail.error_code && <div><dt>오류 코드</dt><dd>{detail.error_code}</dd></div>}
      </dl>
      {detail.error && <p role="alert">{detail.error}</p>}
      <details className="activity-technical"><summary>실행 매개변수 및 로그 정보</summary>
        <pre>{JSON.stringify({ spec: detail.spec, attempts: detail.attempts }, null, 2)}</pre></details>
      <div className="ml-activity-actions">
        {canCancel && !isTerminalJobStatus(detail.status) &&
          !detail.cancel_requested && <button className="secondary"
            disabled={cancelling || loading} onClick={() => void cancel()}>
            {cancelling ? "취소 요청 중…" : "작업 취소 요청"}
          </button>}
        <button className="secondary" disabled={loading}
          onClick={() => void loadDetails()}>상태 다시 조회</button>
      </div>
    </>}
  </section>;
}

/** 조회된 Job 페이지에 있는 활동만 보여준다. 전체 Job 수나 완료 진행률을 추정하지 않는다. */
export function MLActivityPanel({ canCancel = false, canManageModel = false, datasets = [], onOpenExperiment,
  onOpenResource, selectedJobId, onSelectJob }: {
  canCancel?: boolean;
  canManageModel?: boolean;
  datasets?: Dataset[];
  onOpenExperiment: (modelId: string, jobId: string) => void;
  onOpenResource: (kind: MLResourceKind, id: string) => void;
  selectedJobId?: string;
  onSelectJob?: (id: string) => void;
}) {
  // 서버의 복수 종류 필터·공통 커서를 사용해 하나의 시간순 이력을 조회한다.
  const [scope,setScope]=useState<"usage"|"supply">("usage");
  const supply=canManageModel&&scope==="supply";
  const history = usePagedJobs(...(supply?supplyKinds:usageKinds));
  const [filter, setFilter] = useState<Kind | "all">("all");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [directJob, setDirectJob] = useState<Job | null>(null);
  const [directError, setDirectError] = useState("");
  async function refresh(showLoading=true) {
    if(showLoading)setLoading(true);
    try { await history.refresh(); setError(""); }
    catch (e) { setError(formatError(e)); }
    finally { if(showLoading)setLoading(false); }
  }
  useEffect(() => { void refresh(); setFilter("all"); }, [supply]);
  useActiveJobHistory(history.items,()=>refresh(false));
  const selectedInPage = history.items.some(job => job.id === selectedJobId);
  useEffect(() => {
    let active = true;
    setDirectJob(null); setDirectError("");
    if (!selectedJobId || selectedInPage) return;
    void readJob(selectedJobId).then(job => {
      if (!active) return;
      if (!kindByJob[job.kind] || (isSupply(kindByJob[job.kind])&&!canManageModel)) throw new Error("모델 작업을 찾을 수 없습니다.");
      setScope(isSupply(kindByJob[job.kind])?"supply":"usage");
      setDirectJob(job);
    }).catch(e => { if (active) setDirectError(formatError(e)); });
    return () => { active = false; };
  }, [selectedJobId, selectedInPage, canManageModel]);
  const merged = directJob && !history.items.some(job=>job.id===directJob.id) ? [directJob,...history.items] : history.items;
  const policies = useEvaluationPolicies(merged.filter(job => job.kind === "ml_evaluate"));
  const items = merged.flatMap(job => kindByJob[job.kind] ? [toActivity(job, kindByJob[job.kind], policies)] : [])
    .filter(job => isSupply(job.kind)===supply && (filter === "all" || filter === job.kind))
    .sort((a,b)=>b.created.localeCompare(a.created) || b.id.localeCompare(a.id));
  const modelName = useModelNames(items.map(job => job.modelId));
  const matches = items.filter(job => (statusFilter === "all" || statusFilter === job.status) &&
    [operations[job.kind].label, job.condition, datasets.find(d => d.id === job.datasetId)?.name,
      modelName(job.modelId), job.id].some(value => value?.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())));

  return <section className="panel ml-activity" aria-label="모델 작업">
    <div className="panel-head"><h3>{supply?"모델 생산 및 연결":"모델 작업"}</h3>
      <button className="secondary" disabled={loading} onClick={() => void refresh()}>
        {loading ? "조회 중…" : "새로고침"}</button>
    </div>
    {canManageModel && <nav className="activity-scope-nav" aria-label="모델 작업 범위">
      <button type="button" className="secondary" aria-pressed={!supply} onClick={()=>{setScope("usage");setFilter("all");onSelectJob?.("");}}>모델 활용</button>
      <button type="button" className="secondary" aria-pressed={supply} onClick={()=>{setScope("supply");setFilter("all");onSelectJob?.("");}}>모델 생산·연결</button>
    </nav>}
    <div className="activity-toolbar">
      <input type="search" aria-label="모델 작업 검색" value={search} placeholder="데이터·모델·조건 검색"
        onChange={event => setSearch(event.target.value)} />
      <WorkbenchSelect label="작업 유형" value={filter}
        options={[{ value: "all", label: "전체 작업 유형" }, ...(Object.keys(operations) as Kind[]).filter(kind=>isSupply(kind)===supply).map(kind => ({value:kind,label:operations[kind].label}))]}
        onChange={value => setFilter(value as Kind | "all")} />
      <WorkbenchSelect label="작업 상태" value={statusFilter}
        options={[{value:"all",label:"전체 상태"}, ...["Queued","Running","Succeeded","Failed","Cancelled"].map(value => ({value,label:jobStatusLabel(value)}))]}
        onChange={setStatusFilter}/>
      <span className="muted">{matches.length}건 · 조회된 목록</span>
    </div>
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
            결과 상세 →
          </button>}
          {job.kind === "playground" && job.status === "Succeeded" && job.modelId && <button className="secondary" onClick={() => onOpenExperiment(job.modelId!, job.id)}>실험 상세</button>}
          {onSelectJob && <button className="secondary" aria-pressed={selectedJobId === job.id}
            onClick={() => onSelectJob(job.id)}>작업 상세</button>}
        </div>
        {(!onSelectJob || selectedJobId === job.id) && <ActivityJobDetails key={job.id} job={job} canCancel={canCancel}
          onChanged={() => void refresh()}/>}
      </article>)}
      {!loading && matches.length === 0 && <p className="muted">
        {error ? "일부 이력을 조회하지 못해 표시할 작업이 없습니다." : items.length ? "검색 조건과 일치하는 작업 없음" : "조회된 모델 작업 없음"}
      </p>}
    </div>
    {history.nextCursor && <button className="secondary" onClick={() => void history.loadMore().catch(e=>setError(formatError(e)))}>
      이전 작업 추가 조회
    </button>}
  </section>;
}
