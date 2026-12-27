/** Dataset 판본의 실제 Profile과 실행 가능한 탐색을 공통 API로 표시한다. */
import { useEffect, useState } from "react";
import { formatError, request, submitJob } from "./api";
import { WorkbenchSelect } from "./WorkbenchSelect";
import { explorationMetricLabel } from "./exploration-format";
import { AnalysisEvidence, analysisScopeLabel, coversAllRows, dataSelectionLabel } from "./AnalysisEvidence";
import { formatDtype, jobStatusLabel, roleCandidateLabel } from "./display-format";
import type { DatasetOverview, ExplorationRequest, Job } from "./types";

import type { components } from "./api.generated";

type Understanding = components["schemas"]["UnderstandingOut"];

export function UnderstandingPanel({
  datasetId, canCreate, onChooseCandidate, onJobCreated, onViewJobs,
  overview, overviewStatus, overviewError, onRetryOverview,
}: {
  datasetId: string;
  canCreate: boolean;
  onJobCreated: (job: Job) => void;
  onViewJobs: (jobId: string) => void;
  overview: DatasetOverview | null;
  overviewStatus: "loading" | "ready" | "error";
  overviewError: string;
  onRetryOverview: () => void;
  onChooseCandidate: (
    candidate: { request: ExplorationRequest; title: string; reason: string },
    version: string, profileScope: "sample" | "full",
  ) => void;
}) {
  const [state, setState] = useState<Understanding | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [jobError, setJobError] = useState("");
  const [revision, setRevision] = useState(0);
  const [columnSearch, setColumnSearch] = useState("");
  const [columnFilter, setColumnFilter] = useState("all");
  const [selectedColumn, setSelectedColumn] = useState("");

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let missingCompletedProfile = 0;
    async function refresh() {
      try {
        const data = await request<Understanding>(
          "/api/datasets/" + encodeURIComponent(datasetId) + "/understanding"
        );
        if (!active) return;
        setState(data);
        setError("");
        if (data.job_status === "Queued" || data.job_status === "Running") {
          timer = setTimeout(() => { void refresh(); }, 1500);
        } else if (data.job_status === "Succeeded" && !data.profile) {
          // 마감 시점의 교차 읽기 또는 지연된 결과 표시를 회복하되 무한 폴링하지 않는다.
          if (++missingCompletedProfile <= 3) {
            timer = setTimeout(() => { void refresh(); }, 1500);
          } else {
            setError("완료된 분석의 프로파일을 조회하지 못했습니다. 상태를 다시 조회하세요.");
          }
        }
      } catch (cause) {
        if (active) setError(formatError(cause));
      }
    }
    void refresh();
    return () => { active = false; if (timer) clearTimeout(timer); };
  }, [datasetId, revision]);

  async function start(scope: "sample" | "full") {
    setBusy(true); setJobError(""); setError("");
    try {
      const job = await submitJob<Job>(
        "/api/datasets/" + encodeURIComponent(datasetId) + "/understanding/jobs",
        { scope },
      );
      setState(previous => previous ? { ...previous, job_id: job.id, job_status: job.status } : previous);
      onJobCreated(job);
      setRevision(n => n + 1);
    } catch (cause) { setJobError(formatError(cause)); }
    finally { setBusy(false); }
  }

  const profile = state?.profile;
  const columns = profile?.columns ?? [];
  const filteredColumns = columns.filter(col => {
    if (!col.name.toLowerCase().includes(columnSearch.trim().toLowerCase())) return false;
    if (columnFilter === "all") return true;
    if (columnFilter === "constant") return col.is_constant;
    if (columnFilter === "missing") return col.null_count > 0;
    return col.roles.some(role => role.role === columnFilter);
  });
  const constantCount = columns.filter(col => col.is_constant).length;
  const missingCount = columns.filter(col => col.null_count > 0).length;
  const timeCount = columns.filter(col => col.roles.some(r => r.role === "temporal")).length;
  // 표본 상한보다 데이터가 작으면 Reservoir 표본이 곧 전체 행이다.
  const completeSample = Boolean(profile && profile.scope === "sample" &&
    coversAllRows(profile.row_count, profile.sample_limit));
  const scopeLabel = profile
    ? completeSample ? analysisScopeLabel("full") : analysisScopeLabel(profile.scope) : "";
  const schema = profile ? filteredColumns : (overview?.columns ?? []).filter(col =>
    col.name.toLocaleLowerCase().includes(columnSearch.trim().toLocaleLowerCase()));
  const inspected = columns.find(col => col.name === selectedColumn);
  const inspectedSchema = overview?.columns.find(col => col.name === selectedColumn);
  const metadata = new Map(overview?.columns.map(col=>[col.name,col.metadata]) ?? []);
  return <section className="dw-understanding" aria-label="데이터 개요 및 품질">
    <div className="dw-section-head">
      <div><h3>데이터 품질</h3><p className="muted">데이터 구조 및 컬럼별 특성</p></div>
      {canCreate && <div className="dw-resource-actions">
        <button className="secondary" disabled={busy || !state || !!error ||
          state.job_status === "Queued" || state.job_status === "Running"}
          onClick={() => void start("sample")}>{profile ? "표본 프로파일 갱신" : "표본 프로파일"}</button>
        <button disabled={busy || !state || !!error ||
          state.job_status === "Queued" || state.job_status === "Running"}
          onClick={() => void start("full")}>전체 프로파일</button>
      </div>}
    </div>
    {overviewStatus === "error" && <div role="alert">기본 정보 조회 실패: {overviewError}
      <button className="secondary" onClick={onRetryOverview}>다시 조회</button></div>}
    {overviewStatus === "loading" && <p role="status" className="muted">기본 정보 조회 중</p>}
    <div className="dw-facts">
      {overview && <><div className="dw-fact"><span>전체 행</span><strong>{overview.row_count?.toLocaleString("ko-KR") ?? "미계산"}</strong></div>
        <div className="dw-fact"><span>컬럼</span><strong>{overview.column_count.toLocaleString("ko-KR")}</strong></div></>}
      {profile && <><div className="dw-fact"><span>결측 포함 컬럼</span><strong>{missingCount.toLocaleString("ko-KR")}</strong></div>
        <div className="dw-fact"><span>{profile.scope === "sample" && !completeSample ? "상수 후보" : "상수 컬럼"}</span><strong>{constantCount.toLocaleString("ko-KR")}</strong></div>
        <div className="dw-fact"><span>시간 컬럼 후보</span><strong>{timeCount.toLocaleString("ko-KR")}</strong></div></>}
    </div>
    <div className="dw-status-line">
      {profile && <span className="chip">{scopeLabel} · {profile.row_count.toLocaleString("ko-KR")}행</span>}
      {!profile && <span className="chip">{state?.job_status ? jobStatusLabel(state.job_status) : "데이터 구조"}</span>}
      {profile && state?.job_status && state.job_status !== "Succeeded" && <span role="status">{jobStatusLabel(state.job_status)}</span>}
      {state?.job_id && <button className="ghost" onClick={() => onViewJobs(state.job_id!)}>프로파일 작업 →</button>}
      {!profile && canCreate && !state?.job_status && <span className="muted">표본 프로파일: 무작위 최대 1,000행 · 전체 프로파일: 모든 행</span>}
    </div>
    {!state && !error && <p role="status" className="muted">프로파일 상태 조회 중</p>}
    {error && <div role="alert">{error} <button className="secondary" onClick={() => setRevision(n => n + 1)}>다시 조회</button></div>}
    {state?.job_status === "Failed" && <p role="alert">최근 프로파일 실행 실패</p>}
    {jobError && <p role="alert">{jobError}</p>}
    <div className="dw-control-row">
      <label>컬럼 검색<input type="search" value={columnSearch} onChange={event => setColumnSearch(event.target.value)} /></label>
      {profile && <label>특성<WorkbenchSelect label="특성 필터" value={columnFilter}
        onChange={setColumnFilter} options={Object.entries({all:"전체",missing:"결측 포함",constant:"상수 후보",temporal:"시간 후보",numeric_measure:"수치형 후보",categorical:"범주형 후보",identifier:"식별자 후보",potentially_sensitive:"민감정보 후보"}).map(([value,label])=>({value,label}))}/></label>}
      <span className="muted" role="status">{schema.length.toLocaleString("ko-KR")}개 컬럼</span>
    </div>
    <div className={"dw-grid-layout" + (selectedColumn ? " dw-grid-inspecting" : "")}>
      <div className="table-scroll" tabIndex={0} role="region" aria-label="데이터 컬럼 및 품질 표">
        <table><thead><tr><th scope="col">컬럼</th><th scope="col">자료형</th>
          {profile && <><th scope="col">결측 비율</th><th scope="col">고유값</th><th scope="col">역할 후보</th></>}
        </tr></thead><tbody>{schema.map(col => {
          const stats = profile ? columns.find(item => item.name === col.name) : null;
          return <tr key={col.name} data-selected={selectedColumn === col.name}>
            <td><button type="button" className="ghost dw-select-link" aria-pressed={selectedColumn === col.name}
              onClick={() => setSelectedColumn(value => value === col.name ? "" : col.name)} title={col.name}>{metadata.get(col.name)?.label ?? col.name}</button></td>
            <td>{[formatDtype(col.dtype), metadata.get(col.name)?.unit].filter(Boolean).join(" · ")}</td>
            {stats && <><td>{stats.null_ratio === null ? "—" : <div className="dw-quality-rate"><span>{(stats.null_ratio * 100).toFixed(1)}%</span>
              <i aria-hidden="true"><b style={{width: Math.min(100,Math.max(0,stats.null_ratio*100))+"%"}} /></i></div>}</td>
              <td>{stats.distinct_exact ? "" : "≈ "}{stats.distinct_count.toLocaleString("ko-KR")}</td>
              <td>{stats.is_constant ? "상수 · " : ""}{stats.roles.map(role => roleCandidateLabel(role.role, role.basis)).join(", ") || "—"}</td></>}
          </tr>;
        })}</tbody></table>
        {schema.length === 0 && <p className="dw-grid-empty muted">컬럼 없음</p>}
      </div>
      {selectedColumn && <aside className="dw-inspector" aria-label="컬럼 품질 상세">
        <div className="dw-section-head"><h4>컬럼 상세</h4><button type="button" className="ghost" onClick={() => setSelectedColumn("")}>닫기</button></div>
        <strong>{inspectedSchema?.metadata?.label ?? selectedColumn}</strong>
        {inspectedSchema?.metadata?.label && <small>{selectedColumn}</small>}
        <dl><div><dt>자료형</dt><dd>{formatDtype(inspected?.dtype ?? inspectedSchema?.dtype ?? "")}</dd></div>
          {inspectedSchema?.metadata?.unit && <div><dt>원본 단위</dt><dd>{inspectedSchema.metadata.unit}</dd></div>}
          {inspectedSchema?.metadata?.description && <div><dt>컬럼 설명</dt><dd>{inspectedSchema.metadata.description}</dd></div>}
          {inspected && <><div><dt>결측값</dt><dd>{inspected.null_count.toLocaleString("ko-KR")}</dd></div>
            <div><dt>NaN</dt><dd>{inspected.nan_count?.toLocaleString("ko-KR") ?? "—"}</dd></div>
            <div><dt>고유값</dt><dd>{inspected.distinct_exact ? "" : "≈ "}{inspected.distinct_count.toLocaleString("ko-KR")}</dd></div>
            <div><dt>역할 후보</dt><dd>{inspected.roles.map(role => roleCandidateLabel(role.role, role.basis)).join(", ") || "—"}</dd></div></>}
        </dl>
        <small>{inspected ? scopeLabel + " 기준" : "등록 데이터 구조"}</small>
      </aside>}
    </div>
    {profile && <>
      {profile.insights.length > 0 && <div className="dw-candidates"><div className="dw-section-head"><h3>탐색 제안</h3><small>현재 프로파일 기준</small></div>
        <div className="dw-candidate-grid">{profile.insights.map((item, i) => <article className="dw-candidate" key={item.kind+i}>
          <strong>{item.title}</strong><span className="muted">{item.reason}</span>
          <small>{item.request.column} · {explorationMetricLabel(item.request.metric)}{item.request.group_by && " · " + item.request.group_by}</small>
          <button className="secondary" type="button" onClick={() => onChooseCandidate(item,profile.version,profile.scope)}>시각 탐색 →</button>
        </article>)}</div></div>}
      <AnalysisEvidence summary={scopeLabel + " · " + profile.row_count.toLocaleString("ko-KR") + "행"}
        note={profile.scope === "sample" && !completeSample ? "무작위 표본 기준" : undefined}
        details={[
          { label:"데이터 선택 방식", value:dataSelectionLabel(profile.sampling_method) },
          { label:"계산 대상 행 수", value:profile.row_count.toLocaleString("ko-KR") },
          ...(profile.sample_limit === null ? [] : [{ label:"표본 상한",value:profile.sample_limit.toLocaleString("ko-KR") }]),
          ...(profile.sample_seed == null ? [] : [{ label:"표본 시드",value:String(profile.sample_seed) }]),
          { label:"고유값 수",value:profile.columns.some(col=>!col.distinct_exact) ? "≈ 근사값 포함" : "분석 범위 내 정확" },
          { label:"데이터 버전",value:profile.version },{ label:"알고리즘 버전",value:profile.algorithm_version }
        ]}/>
    </>}
    {overview && <details className="dw-disclosure"><summary>원본 정보</summary>
      <dl><div><dt>데이터 버전</dt><dd>{overview.version}</dd></div><div><dt>행 수 기준</dt><dd>{overview.row_count_basis === "parquet_metadata" ? "Parquet 메타데이터" : overview.row_count_basis === "upload_validation" ? "등록 시 전체 검사" : "미계산"}</dd></div>
        {overview.size_bytes !== null && <div><dt>파일 크기</dt><dd>{(overview.size_bytes/1024/1024).toLocaleString("ko-KR",{maximumFractionDigits:2})} MiB</dd></div>}</dl></details>}
  </section>;
}
