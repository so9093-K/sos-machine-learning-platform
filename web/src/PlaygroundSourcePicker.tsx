import { activityFeatureLabel, formatFeatureValue } from "./feature-presentation";
import { useEffect, useState } from "react";
import { Database, Table2, History, PencilLine, ArrowRight, ChartNoAxesCombined } from "lucide-react";
import { playgroundSummaryNames } from "./playground-presentation";
import { WorkbenchSelect } from "./WorkbenchSelect";
import { formatError, request } from "./api";
import { observationInputForPlayground, exampleValues, type ObservationExperiment } from "./ModelLabPlayground";
import { formatRecordedAt } from "./display-format";
import { checkModelDatasetInput, ModelDatasetCompatibility } from "./ModelDatasetCompatibility";
import { schemaColumns } from "./ModelInputPreparation";
import type { Dataset, Job, JobSummary, JobPage, ModelRevision, Preview, ScoringObservations, ScoringResult } from "./types";

/** 저장 실험을 URL과 입력 선택기 양쪽에서 동일한 계약으로 복원한다. */
export async function loadPlaygroundExperiment(model: ModelRevision, jobId: string): Promise<ObservationExperiment> {
  const detail = await request<Job>("/api/jobs/" + encodeURIComponent(jobId));
  const score = detail.result?.anomaly_score;
  if (detail.id !== jobId || detail.kind !== "ml_playground" || detail.status !== "Succeeded" ||
      detail.spec.model_revision_id !== model.id || typeof score !== "number" || !Number.isFinite(score))
    throw new Error("이 모델의 완료된 입력을 확인하지 못했습니다.");
  const values = detail.spec.features;
  if (!values || typeof values !== "object" || Array.isArray(values)) throw new Error("저장된 입력 정보가 없습니다.");
  const prepared = observationInputForPlayground(model, values as Record<string, unknown>);
  if (!prepared.fields) throw new Error("저장된 입력의 자료형을 확인하세요.");
  return { id: "job:" + jobId, jobId, rowIndex: 0, modelRevisionId: model.id,
    sourceName: "이전 실험 · " + formatRecordedAt(detail.created_at), fields: prepared.fields, originalScore: score, job: detail };
}

type SourceMode = "observations" | "dataset" | "history" | "manual";
type JobKind = "ml_score" | "ml_playground";
const ROW_LIMIT = 8;

function useCompletedJobs(modelId: string, kind: JobKind, enabled: boolean) {
  const [state, setState] = useState<{ key: string; page: JobPage | null; error: string }>({ key: "", page: null, error: "" });
  const [more, setMore] = useState(false);
  const [retry, setRetry] = useState(0);
  const key = modelId + ":" + kind;
  const path = "/api/jobs?kind=" + kind + "&model_revision_id=" + encodeURIComponent(modelId) + "&limit=20";
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    setState({ key, page: null, error: "" });
    void request<JobPage>(path).then(page => { if (active) setState({ key, page, error: "" }); })
      .catch(cause => { if (active) setState({ key, page: null, error: formatError(cause) }); });
    return () => { active = false; };
  }, [key, enabled, retry]);
  const current = state.key === key ? state : null;
  async function loadMore() {
    const cursor = current?.page?.next_cursor;
    if (!cursor || more) return;
    setMore(true);
    try {
      const page = await request<JobPage>(path + "&cursor=" + encodeURIComponent(cursor));
      setState(previous => previous.key === key && previous.page ? { key, error: "", page: {
        items: [...new Map([...previous.page.items, ...page.items].map(item => [item.id, item])).values()],
        next_cursor: page.next_cursor,
      } } : previous);
    } catch (cause) { setState(previous => previous.key === key ? { ...previous, error: formatError(cause) } : previous); }
    finally { setMore(false); }
  }
  return { items: current?.page?.items.filter(item => item.status === "Succeeded") ?? [],
    loading: enabled && (!current || (!current.page && !current.error)), error: current?.error ?? "",
    reload: () => setRetry(value => value + 1), cursor: current?.page?.next_cursor, loadMore, more };
}

function rowSummary(model: ModelRevision, row: Record<string, unknown>) {
  return playgroundSummaryNames(model, undefined, 4).map(name => {
    const value = row[name];
    return activityFeatureLabel(name) + " " + (typeof value === "number" && Number.isFinite(value)
      ? formatFeatureValue(name, value) : value === null ? "결측" : "—");
  }).join(" · ");
}

function resultId(job: JobSummary): string {
  const id = job.result?.scoring_result_id;
  return typeof id === "string" ? id : "";
}

/** 실행 없이 기존의 읽기 허용된 자원에서 실제 입력을 고른다. 레이블은 선택 조건이 아니다. */
export function PlaygroundSourcePicker({ model, datasets, selectedDatasetId, hasMoreDatasets, onLoadMoreDatasets,
  onSelectInput, onDirect, onOpenData, onPrepareData, initialMode }: {
  initialMode?: SourceMode;
  model: ModelRevision; datasets: readonly Dataset[]; selectedDatasetId?: string;
  hasMoreDatasets: boolean; onLoadMoreDatasets: () => Promise<void>;
  onSelectInput: (input: ObservationExperiment) => void;
  onDirect: (mode: "empty" | "reference") => void;
  onOpenData: () => void; onPrepareData?: (datasetId: string) => void;
}) {
  const [mode, setMode] = useState<SourceMode>(initialMode ?? (datasets.length || selectedDatasetId ? "dataset" : "observations"));
  const scores = useCompletedJobs(model.id, "ml_score", mode === "observations");
  const history = useCompletedJobs(model.id, "ml_playground", mode === "history");
  const [selectedScore, setSelectedScore] = useState("");
  const [selectedDataset, setSelectedDataset] = useState(selectedDatasetId || (datasets.length === 1 && !hasMoreDatasets ? datasets[0].id : ""));
  const [scoreRows, setScoreRows] = useState<{ key: string; id: string; result: ScoringResult | null; rows: ScoringObservations | null; error: string } | null>(null);
  const [preview, setPreview] = useState<{ id: string; dataset: Dataset | null; data: Preview | null; error: string } | null>(null);
  const [historyError, setHistoryError] = useState("");
  const [historyBusy, setHistoryBusy] = useState("");
  const [retry, setRetry] = useState(0);
  const [rowIndexText, setRowIndexText] = useState("");
  const [rowIndex, setRowIndex] = useState<number | null>(null);
  const [datasetLimit, setDatasetLimit] = useState(ROW_LIMIT);
  const [rowsBusy, setRowsBusy] = useState(false);
  const [datasetBusy, setDatasetBusy] = useState(false);
  const [datasetError, setDatasetError] = useState("");
  const scoreId = selectedScore || scores.items.map(resultId).find(Boolean) || "";
  const scoreQueryKey = scoreId + ":" + (rowIndex ?? "all") + ":" + retry;
  const canLookupRow = Boolean(rowIndexText.trim()) && Number.isSafeInteger(Number(rowIndexText)) && Number(rowIndexText) >= 0;
  useEffect(() => {
    if (mode !== "observations" || !scoreId) return;
    let active = true;
    const path = "/api/ml/scoring/results/" + encodeURIComponent(scoreId);
    setScoreRows(null); setRowsBusy(false);
    void request<ScoringResult>(path).then(async result => {
      if (result.id !== scoreId || result.model_revision_id !== model.id) throw new Error("선택한 모델과 분석 결과가 다릅니다.");
      const rows = await request<ScoringObservations>(path + "/observations?limit=" + (rowIndex !== null ? 1 : ROW_LIMIT) + (rowIndex !== null ? "&row_index=" + rowIndex : ""));
      if (rows.result_id !== result.id || (rowIndex !== null && rows.items.some(item=>item.row_index!==rowIndex))) throw new Error("관측값과 분석 결과 불일치");
      if (active) setScoreRows({ key:scoreQueryKey, id: scoreId, result, rows, error: "" });
    }).catch(cause => { if (active) setScoreRows({ key:scoreQueryKey, id: scoreId, result: null, rows: null, error: formatError(cause) }); });
    return () => { active = false; };
  }, [scoreId, mode, model.id, retry, rowIndex]);
  useEffect(() => {
    if (mode !== "dataset" || !selectedDataset) return;
    let active = true;
    const path = "/api/datasets/" + encodeURIComponent(selectedDataset);
    setPreview(null);
    void Promise.all([request<Dataset>(path), request<Preview>(path + "/preview?limit=" + datasetLimit)])
      .then(([dataset, data]) => {
        if (dataset.id !== selectedDataset) throw new Error("선택한 데이터가 일치하지 않습니다.");
        if (active) setPreview({ id: selectedDataset, dataset, data, error: "" });
      }).catch(cause => { if (active) setPreview({ id: selectedDataset, dataset: null, data: null, error: formatError(cause) }); });
    return () => { active = false; };
  }, [selectedDataset, mode, retry, datasetLimit]);
  const scoreState = scoreRows?.key === scoreQueryKey ? scoreRows : null;
  const dataState = preview?.id === selectedDataset ? preview : null;
  const cols = dataState?.data ? schemaColumns(dataState.data.schema) : [];
  const compatible = dataState?.data && checkModelDatasetInput(model, cols).ready;
  const availableScores = scores.items.filter(job => resultId(job));
  async function loadMoreRows() {
    const cursor = scoreState?.rows?.next_cursor;
    if (!cursor || rowsBusy) return;
    setRowsBusy(true);
    try {
      const page = await request<ScoringObservations>("/api/ml/scoring/results/" + encodeURIComponent(scoreId) +
        "/observations?limit=" + ROW_LIMIT + "&cursor=" + encodeURIComponent(cursor));
      if (page.result_id !== scoreId) throw new Error("관측값과 분석 결과 불일치");
      setScoreRows(previous => previous?.key === scoreQueryKey && previous.rows
        ? { ...previous, error: "", rows: { ...page, items: [...new Map([...previous.rows.items, ...page.items].map(row => [row.row_index, row])).values()] } }
        : previous);
    } catch (cause) { setScoreRows(previous => previous?.key === scoreQueryKey ? { ...previous, error: formatError(cause) } : previous); }
    finally { setRowsBusy(false); }
  }
  async function historyInput(item: JobSummary) {
    setHistoryBusy(item.id); setHistoryError("");
    try {
      onSelectInput(await loadPlaygroundExperiment(model, item.id));
    } catch (cause) { setHistoryError(formatError(cause)); }
    finally { setHistoryBusy(""); }
  }
  function datasetInput(row: Record<string, unknown>, index: number) {
    const dataset = dataState?.dataset, prepared = observationInputForPlayground(model, row);
    if (!dataset || !prepared.fields) return;
    onSelectInput({ id: "dataset:" + dataset.id + ":" + dataset.version + ":" + index,
      datasetId: dataset.id, datasetVersion: dataset.version, rowIndex: index, sourceName: dataset.name,
      modelRevisionId: model.id, originalScore: null, fields: prepared.fields });
  }
  return <section className="experience-source-picker" aria-label="입력 출처">
    <div className="source-tabs" role="group" aria-label="입력 출처 유형">
      {([["dataset","등록 데이터", Database],["observations","분석 관측값", ChartNoAxesCombined],
        ["history","저장 실험", History],["manual","직접 입력", PencilLine]] as const).map(([id, label, Icon]) =>
        <button key={id} type="button" className="secondary" aria-pressed={mode === id}
          disabled={Boolean(historyBusy)} onClick={() => setMode(id)}><Icon size={16} aria-hidden="true" />{label}</button>)}
    </div>
    {mode === "observations" && <div className="source-body">
      {scores.loading && <p role="status">이 모델의 분석 결과 확인 중…</p>}
      {scores.error && <p role="alert">{scores.error} <button type="button" className="ghost" onClick={scores.reload}>다시 조회</button></p>}
      {availableScores.length > 0 && <>
        <div className="source-select-field"><span>분석 결과</span><WorkbenchSelect label="분석 결과" value={scoreId} onChange={value => { setSelectedScore(value); setRowIndex(null); setRowIndexText(""); }}
          options={availableScores.map(job => ({
            value: resultId(job), label: (datasets.find(data => data.id === job.dataset_id)?.name ?? "데이터 분석") + " · " + formatRecordedAt(job.created_at)
          }))} /></div>
        {scoreId && <div className="pg-source-row-search">
          <label>행 번호 직접 조회<input type="number" step={1} min={0} inputMode="numeric" value={rowIndexText}
            onChange={event => setRowIndexText(event.target.value)} onKeyDown={event => { if (event.key === "Enter" && canLookupRow) { event.preventDefault(); setRowIndex(Number(rowIndexText)); } }} placeholder="0부터 시작" /></label>
          <button type="button" className="secondary" disabled={!canLookupRow}
            onClick={() => setRowIndex(Number(rowIndexText))}>조회</button>
          {rowIndex !== null && <button type="button" className="ghost" onClick={() => { setRowIndex(null); setRowIndexText(""); }}>전체</button>}
        </div>}
        {scoreId && !scoreState && <p role="status">관측값 조회 중…</p>}
        {scoreState?.error && <p role="alert">{scoreState.error} <button type="button" className="ghost" onClick={() => setRetry(v => v+1)}>다시 조회</button></p>}
        {scoreState?.rows && <div className="source-observations">
          <div className="source-list-header"><span>{rowIndex !== null ? "지정 행" : "점수 내림차순"}</span><span>저장된 이상 점수</span></div>
          {scoreState.rows.items.map(row => {
            const prepared = observationInputForPlayground(model, row.features);
            return <button type="button" key={row.row_index} className="source-row"
              disabled={!prepared.fields || !Number.isFinite(row.anomaly_score)}
              onClick={() => {
                if (!scoreState.result || !prepared.fields || !Number.isFinite(row.anomaly_score)) return;
                onSelectInput({ id: scoreId + ":" + row.row_index, modelRevisionId: model.id,
                  scoringResultId: scoreId, datasetId: scoreState.result.dataset_id, rowIndex: row.row_index,
                  sourceName: datasets.find(item => item.id === scoreState.result!.dataset_id)?.name,
                  originalScore: row.anomaly_score, fields: prepared.fields });
              }}>
              <span><strong>결과 행 #{row.row_index}</strong><small>{rowSummary(model, row.features)}</small>
              {!prepared.fields && <small>입력 자료형 확인 필요</small>}</span>
              <strong>{row.anomaly_score.toFixed(4)}</strong><span aria-hidden="true">→</span>
            </button>;
          })}
          {scoreState.rows.items.length === 0 && <p className="muted">조회된 관측값이 없습니다.</p>}
          {rowIndex === null && scoreState.rows.next_cursor && <button type="button" className="secondary" disabled={rowsBusy} onClick={() => void loadMoreRows()}>관측값 추가 조회</button>}
        </div>}
      </>}
      {!scores.loading && !scores.error && !availableScores.length && <div className="source-empty">
        <strong>분석 결과 없음</strong>
        <button type="button" className="secondary" onClick={() => setMode("dataset")}>등록 데이터에서 선택 →</button>
        <button type="button" className="ghost" onClick={() => setMode("manual")}>직접 입력</button>
      </div>}
      {scores.cursor && <button type="button" className="ghost" disabled={scores.more} onClick={() => void scores.loadMore()}>이전 분석 추가 조회</button>}
    </div>}
    {mode === "dataset" && <div className="source-body">
      <div className="source-select-field"><span>등록 데이터</span><WorkbenchSelect label="등록 데이터" value={selectedDataset} onChange={value => { setSelectedDataset(value); setDatasetLimit(ROW_LIMIT); }}
        options={[{value:"", label:"등록 데이터 선택"}, ...(selectedDataset && !datasets.some(data => data.id === selectedDataset)
          ? [{value:selectedDataset, label:"선택한 데이터"}] : []), ...datasets.map(data => ({value:data.id, label:data.name}))]} /></div>
      <div className="source-actions">
        <button type="button" className="ghost" onClick={onOpenData}>데이터 등록·탐색 →</button>
        {hasMoreDatasets && <button type="button" className="ghost" disabled={datasetBusy} onClick={() => {
          setDatasetBusy(true); setDatasetError(""); void onLoadMoreDatasets().catch(cause => setDatasetError(formatError(cause))).finally(() => setDatasetBusy(false));
        }}>데이터 추가 조회</button>}
      </div>
      {datasetError && <p role="alert">{datasetError}</p>}
      {selectedDataset && !dataState && <p role="status">데이터 미리보기 조회 중…</p>}
      {dataState?.error && <p role="alert">{dataState.error} <button type="button" className="ghost" onClick={() => setRetry(v => v+1)}>다시 조회</button></p>}
      {dataState?.data && !compatible && <ModelDatasetCompatibility model={model} columns={cols} onPrepare={onPrepareData ? () => onPrepareData(selectedDataset) : undefined} />}
      {compatible && dataState?.data && <div className="source-observations">
        <div className="source-list-header"><span>데이터 관측값</span><span>계산 전</span></div>
        {dataState.data.rows.map((row,index) => {
          const prepared = observationInputForPlayground(model,row);
          return <button type="button" className="source-row" key={index} disabled={!prepared.fields} onClick={() => datasetInput(row,index)}>
            <span><strong>미리보기 {index+1}행</strong><small>{rowSummary(model,row)}</small>
              {!prepared.fields && <small>입력 자료형 확인 필요</small>}</span><span>선택 →</span>
          </button>;
        })}
        {dataState.data.rows.length === 0 && <p className="muted">미리보기 행이 없습니다.</p>}
        {dataState.data.rows.length === datasetLimit && datasetLimit < 100 && <button type="button" className="secondary" onClick={() => setDatasetLimit(limit => Math.min(100, limit + 16))}>미리보기 추가 조회</button>}
      </div>}
    </div>}
    {mode === "history" && <div className="source-body">
      {history.loading && <p role="status">이전 실험 조회 중…</p>}
      {(history.error || historyError) && <p role="alert">{historyError || history.error} <button type="button" className="ghost" onClick={history.reload}>다시 조회</button></p>}
      <div className="source-observations">{history.items.map(item => <button type="button" className="source-row" disabled={Boolean(historyBusy)}
        key={item.id} onClick={() => void historyInput(item)}>
        <span><strong>{formatRecordedAt(item.created_at)}</strong><small>{item.spec.features && typeof item.spec.features === "object" && !Array.isArray(item.spec.features)
          ? rowSummary(model, item.spec.features as Record<string, unknown>) : "저장된 입력"}</small></span>
        <strong>{typeof item.result?.anomaly_score === "number" ? item.result.anomaly_score.toFixed(4) : "—"}</strong><span>선택 →</span>
      </button>)}</div>
      {!history.loading && !history.items.length && <p className="muted">저장된 실험 없음</p>}
      {history.cursor && <button type="button" className="ghost" disabled={history.more} onClick={() => void history.loadMore()}>이전 실험 추가 조회</button>}
    </div>}
    {mode === "manual" && <div className="source-body source-manual">
      {exampleValues(model) && <button type="button" className="surface-button source-manual-option" onClick={() => onDirect("reference")}>
        <Table2 size={22} aria-hidden="true" /><span><strong>학습 중앙값 사용</strong><small>모델에 제공된 특성별 중앙값으로 채웁니다. 실제 관측 행은 아닙니다.</small></span><ArrowRight size={17} aria-hidden="true" />
      </button>}
      <button type="button" className="surface-button source-manual-option" onClick={() => onDirect("empty")}>
        <PencilLine size={22} aria-hidden="true" /><span><strong>직접 입력</strong><small>값 직접 입력 또는 JSON 일괄 입력.</small></span><ArrowRight size={17} aria-hidden="true" />
      </button>
    </div>}
  </section>;
}
