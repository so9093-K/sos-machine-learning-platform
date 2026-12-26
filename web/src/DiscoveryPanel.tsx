import { useEffect, useMemo, useState } from "react";
import type * as echarts from "echarts";
import { DataChart, CHART_COLORS } from "./DataChart";
import { WorkbenchSelect } from "./WorkbenchSelect";
import { chartValue, explorationCategory, explorationValue, explorationMetricLabel } from "./exploration-format";
import { request, jsonPost, submitJob, formatError } from "./api";
import { AnalysisEvidence, analysisScopeLabel, dataSelectionLabel } from "./AnalysisEvidence";
import type { DatasetOverview, DatasetColumns, Exploration, ExplorationRequest, Job } from "./types";
import type { ExplorationDraft } from "./ExplorationDraft";

/** 사람과 외부 API가 동일하게 사용하는 Dataset Discovery 계약을 표시한다. */
export function DiscoveryPanel({
  datasetId, canCreate, onCreated, onOpenJob, draft, onDraftChange,
  overviewStatus, overviewError, onRetryOverview,
}: {
  datasetId: string;
  canCreate: boolean;
  onCreated: () => Promise<void>;
  onOpenJob: (jobId: string) => void;
  draft: ExplorationDraft | null;
  onDraftChange: (request: ExplorationRequest) => void;
  overview: DatasetOverview | null;
  overviewStatus: "loading" | "ready" | "error";
  overviewError: string;
  onRetryOverview: () => void;
}) {
  const [columns, setColumns] = useState<DatasetColumns | null>(null);
  const [result, setResult] = useState<Exploration | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [running, setRunning] = useState(false);
  const [fullJobId, setFullJobId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let active = true;
    setStatus("loading"); setColumns(null);
    setResult(null); setError("");
    request<DatasetColumns>(
      `/api/datasets/${encodeURIComponent(datasetId)}/columns`,
    ).then(c => {
      if (!active) return;
      setColumns(c);
      setStatus("ready");
    }).catch(e => { if (active) { setError(formatError(e)); setStatus("error"); } });
    return () => { active = false; };
  }, [datasetId, reload]);
  const numeric = columns?.columns.filter(c => /Int|Float|Decimal/.test(c.dtype)) ?? [];
  const metric = draft?.request.metric ?? (numeric.length ? "mean" : "count");
  const measure = draft?.request.column ?? "";
  const groupBy = draft?.request.group_by ?? "";
  const candidates = metric === "count" || metric === "null_count"
    ? (columns?.columns ?? []) : numeric;
  const selectedMeasure = candidates.some(item => item.name === measure)
    ? measure : (candidates[0]?.name ?? "");
  const invalidDraft = !!draft && !!columns && (
    !columns.columns.some(c => c.name === draft.request.column) ||
    (draft.request.group_by !== null &&
      !columns.columns.some(c => c.name === draft.request.group_by)) ||
    (metric !== "count" && metric !== "null_count" &&
      !numeric.some(c => c.name === draft.request.column))
  );
  const selectedRequest: ExplorationRequest = {
    column: selectedMeasure,
    metric,
    group_by: groupBy || null,
  };
  function updateRequest(patch: Partial<ExplorationRequest>) {
    onDraftChange({ ...selectedRequest, ...patch });
    setResult(null);
    setFullJobId(null);
    setError("");
  }
  async function run() {
    if (!selectedMeasure || invalidDraft) return;
    setRunning(true); setError(""); setResult(null);
    try {
      const answer = await jsonPost<Exploration>(
        `/api/datasets/${datasetId}/explorations`, selectedRequest);
      setResult(answer);
    } catch (e) { setError(formatError(e)); }
    finally { setRunning(false); }
  }
  async function runFullJob() {
    if (!selectedMeasure || invalidDraft) return;
    setRunning(true); setError(""); setFullJobId(null);
    try {
      const job = await submitJob<Job>("/api/explorations/jobs", {
        dataset_id: datasetId,
        exploration: selectedRequest,
      });
      setFullJobId(job.id);
      try {
        await onCreated();
      } catch (e) {
        // Job 202 접수는 성공했으므로 목록 갱신 오류를 제출 실패로 표현하지 않는다.
        setError(`작업은 정상 접수됐습니다. 작업 이력을 다시 확인하세요. ${formatError(e)}`);
      }
    } catch (e) { setError(formatError(e)); }
    finally { setRunning(false); }
  }
  const chart = useMemo<echarts.EChartsCoreOption | null>(() => {
    if (!result?.rows.some(row => chartValue(row.value) !== null)) return null;
    return {
      backgroundColor: "transparent", textStyle: { color: CHART_COLORS.text },
      tooltip: { trigger: "axis" },
      grid: { left: 52, right: 15, top: 22, bottom: 55 },
      xAxis: { type: "category", data: result.rows.map(x => explorationCategory(x.category, result.group_by)),
        axisLabel: { color: CHART_COLORS.label, hideOverlap: true, width: 92, overflow: "truncate" } },
      yAxis: { type: "value", axisLabel: { color: CHART_COLORS.label } },
      series: [{ type: "bar", data: result.rows.map(x => chartValue(x.value)),
        itemStyle: { color: CHART_COLORS.bar } }],
    };
  }, [result]);
  return <section className="dw-discovery" aria-label="시각 탐색 집계">
    <div className="dw-section-head"><h3>그룹별 집계</h3><small>표본 또는 전체</small></div>
    {status === "loading" && <p role="status" className="muted">컬럼 목록을 확인하는 중입니다.</p>}
    {overviewStatus === "loading" && <p className="muted" role="status">기본 정보 조회 중</p>}
    {overviewStatus === "error" && <div role="alert" className="alert">
      기본 정보 조회 실패: {overviewError}
      <button className="secondary" onClick={onRetryOverview}>기본 정보 다시 조회</button>
    </div>}
    {status === "error" && <button className="secondary"
      onClick={() => setReload(previous => previous + 1)}>메타데이터 다시 시도</button>}
    {columns && <>
      {draft?.source && <div className="exploration-origin" role="status">
        <strong>탐색 후보에서 가져온 조건 · {draft.source.title}</strong>
        <p>{draft.source.reason}</p>
        <small>구성 근거: {analysisScopeLabel(draft.source.profileScope)} · 사용자가 조건을 확인하고 실행합니다.</small>
      </div>}
      {invalidDraft && <div role="alert" className="alert">
        이전 탐색 조건이 현재 Dataset 스키마 또는 집계 방식과 일치하지 않습니다.
        <button type="button" className="secondary" onClick={() => updateRequest({
          column: selectedMeasure, metric, group_by: null,
        })} disabled={!selectedMeasure}>기본 탐색 조건 적용</button>
      </div>}
      <div className="dw-control-row">
        <label>분석할 컬럼 <WorkbenchSelect label="분석할 컬럼" value={selectedMeasure}
          disabled={running || candidates.length === 0} onChange={value => updateRequest({ column:value })}
          options={candidates.map(c=>({value:c.name,label:c.name}))} /></label>
        {candidates.length === 0 && <p role="status" className="muted">행 수 또는 결측 수 집계를 선택하세요.</p>}
        <label>집계 <WorkbenchSelect label="집계 방식" value={metric} disabled={running}
          onChange={value=>{
            const nextMetric=value as ExplorationRequest["metric"];
            const nextCandidates=nextMetric==="count" || nextMetric==="null_count" ? (columns?.columns ?? []) : numeric;
            const nextColumn=nextCandidates.some(c=>c.name===selectedMeasure)?selectedMeasure:(nextCandidates[0]?.name ?? "");
            updateRequest({metric:nextMetric,column:nextColumn});
          }} options={(["mean","min","max","count","null_count"] as const).map(value=>({value,label:explorationMetricLabel(value)}))}/></label>
        <label>그룹 <WorkbenchSelect label="집계 그룹" value={groupBy} disabled={running}
          onChange={value=>updateRequest({group_by:value||null})}
          options={[{value:"",label:"전체"},...columns.columns.map(c=>({value:c.name,label:c.name}))]}/></label>
        <button disabled={running || !selectedMeasure || invalidDraft} onClick={() => void run()}>
          {running ? "분석 중…" : "표본 집계"}
        </button>
        {canCreate && <button className="secondary" disabled={running || !selectedMeasure || invalidDraft}
          onClick={() => void runFullJob()}>전체 집계</button>}
      </div>
      {fullJobId && <p role="status" className="muted">
        전체 집계가 접수됐습니다.
        <button type="button" className="secondary" onClick={() => onOpenJob(fullJobId)}>집계 작업 상세 →</button>
      </p>}
      {result && <>
        <AnalysisEvidence
          summary={analysisScopeLabel(result.scope) + (result.sample_limit === null
            ? " · 전체 행 대상" : " · 최대 " + result.sample_limit.toLocaleString() + "행 대상")}
          note={result.scope === "sample"
            ? "무작위 표본의 집계 결과입니다. 행 수와 NULL 수는 표본 안의 개수이며, 드문 그룹이나 전체의 최솟값·최댓값은 빠질 수 있습니다."
              + (result.truncated ? " 집계한 그룹 중 일부만 표시됩니다." : "")
            : result.truncated ? "전체 데이터를 집계했지만 표시되는 그룹은 일부입니다." : undefined}
          details={[
            { label: "데이터 선택 방식", value: dataSelectionLabel(result.sampling_method) },
            { label: "실제 분석 행 수", value: "현재 결과에 제공되지 않음" },
            ...(result.sample_limit === null ? [] : [{
              label: "표본 크기 상한", value: result.sample_limit.toLocaleString() + "행",
            }]),
            ...(result.sample_seed === null ? [] : [{
              label: "무작위 추출 Seed", value: String(result.sample_seed),
            }]),
            { label: "그룹 표시", value: result.truncated ? "일부 그룹만 표시" : "그룹 제한으로 생략된 결과 없음" },
            { label: "집계 계산", value: result.metric === "mean"
              ? "부동소수 평균 계산 (근사 가능)" : "분석 범위와 결과 정확도는 별개" },
            { label: "Dataset 판본", value: result.version },
          ]}
        />
        <div className="dw-split">
        <div className="table-scroll" tabIndex={0} role="region" aria-label="그룹별 탐색 결과 표"><table><thead><tr><th>그룹</th><th>결과</th></tr></thead>
          <tbody>{result.rows.map((r, i) => <tr key={i}><td>{explorationCategory(r.category, result.group_by)}</td>
            <td>{explorationValue(r.value)}</td></tr>)}</tbody>
        </table></div>
        {chart ? <DataChart option={chart} ariaLabel="표본 집계 결과 차트" /> :
          <p className="muted">정밀 수치 문자열이나 계산 불가 값은 차트에서 제외합니다. 정밀 수치는 결과 표 기준입니다.</p>}</div>
      </>}
    </>}
    {error && <p role="alert" className="alert">{error}</p>}
  </section>;
}
