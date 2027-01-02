import { useJobPolling } from "./useJobPolling";
import { isTerminalJobStatus, readJob, cancelJob, latestJobSnapshot } from "./job-client";
import { useEffect, useRef, useState } from "react";
import { formatError, request, submitJob, uploadFile } from "./api";
import type { ModelInputReport } from "./types";
import { checkModelDatasetInput, ModelDatasetCompatibility } from "./ModelDatasetCompatibility";
import { usePagedJobs } from "./usePagedJobs";
import { CheckCircle2 } from "lucide-react";
import type { Dataset, DatasetColumns, Job, ModelRevision, ScoringResult } from "./types";
import { formatDtype, formatRecordedAt, imputesTrainingMedian, jobStatusLabel } from "./display-format";
import { DEFAULT_OBSERVATION_ID_COLUMN, observationTimeOptions } from "./observation-source";
import { WorkbenchSelect } from "./WorkbenchSelect";
import { scoreHistogram } from "./score-distribution";
import { ScoreDistribution,scoreText } from "./ScoreDistribution";

type Props = {
  selectedDatasetId?: string;
  onSelectDataset?: (id: string) => void;
  model: ModelRevision;
  datasets: Dataset[];
  hasMoreDatasets?: boolean;
  onLoadMoreDatasets?: () => Promise<void>;
  canRun: boolean;
  canCancel: boolean;
  onOpenResult: (id: string) => void;
  canUpload?: boolean;
  onDatasetRegistered?: (dataset: Dataset) => void;
  onResultViewChange?: (visible: boolean) => void;
  /** 선택한 데이터의 입력 구조가 모델과 일치하는지 확인될 때마다 알린다. */
  onInputReadyChange?: (datasetId: string, ready: boolean) => void;
  /** 선택한 Dataset을 이 모델의 입력 조건에 맞추도록 데이터 준비로 이동한다. */
  onPrepareInput?: (datasetId: string, focus?: "observation") => void;
};


/** 학습된 모델을 다른 Dataset에 적용하는 독립 Scoring 경험. */
export function MLScoringPanel({
  selectedDatasetId, onSelectDataset, model, datasets, hasMoreDatasets = false, onLoadMoreDatasets, canRun, canCancel, onOpenResult,
  canUpload = false, onDatasetRegistered, onResultViewChange, onInputReadyChange,
  onPrepareInput,
}: Props) {
  const [localDatasetId, setLocalDatasetId] = useState("");
  const datasetId = selectedDatasetId ?? localDatasetId;
  function setDatasetId(id: string) {
    setLocalDatasetId(id);
    onSelectDataset?.(id);
  }
  const [loadingMoreDatasets, setLoadingMoreDatasets] = useState(false);
  const [columns, setColumns] = useState<DatasetColumns["columns"]>([]);
  const [inputReport, setInputReport] = useState<ModelInputReport | null>(null);
  const [labelColumn, setLabelColumn] = useState("");
  // null은 준비 과정의 표준 관측 ID 컬럼 제안, 빈 문자열은 원본 연결을 선택하지 않음.
  const [identityColumnChoice, setIdentityColumnChoice] = useState<string | null>(null);
  // null은 유일한 시간대 포함 Datetime 제안, 빈 문자열은 사용자가 보존하지 않음을 뜻한다.
  const [timeColumnChoice, setTimeColumnChoice] = useState<string | null>(null);
  const [groupColumn, setGroupColumn] = useState("");
  const [columnStatus, setColumnStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [columnsDatasetId, setColumnsDatasetId] = useState("");
  const [columnError, setColumnError] = useState("");
  const [columnsRetry, setColumnsRetry] = useState(0);
  const [submitted, setSubmitted] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState("");
  const [uploadProgress, setUploadProgress] = useState<{ loaded: number; total: number; phase: "transferring" | "registering" } | null>(null);
  const [selectedJob, setSelectedJob] = useState<Job | null>(null);
  const [previousJobNotice, setPreviousJobNotice] = useState(false);
  const [result, setResult] = useState<ScoringResult | null>(null);
  const [resultError, setResultError] = useState("");
  const [resultRetry, setResultRetry] = useState(0);
  const resultRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState("");
  const [jobReadError, setJobReadError] = useState("");
  const [historyError, setHistoryError] = useState("");
  const [loadingHistoryId, setLoadingHistoryId] = useState<string | null>(null);
  const historySelectionRequest = useRef(0);
  const [historyOpen, setHistoryOpen] = useState(false);
  const { items: history, nextCursor, refresh, loadMore } =
    usePagedJobs("ml_score");

  useEffect(() => {
    let alive = true;
    setColumns([]);
    setInputReport(null);
    setColumnsDatasetId("");
    setLabelColumn("");
    setIdentityColumnChoice(null);
    setTimeColumnChoice(null);
    setGroupColumn("");
    setColumnError("");
    setColumnStatus(datasetId ? "loading" : "idle");
    if (datasetId) {
      void request<DatasetColumns>(`/api/datasets/${encodeURIComponent(datasetId)}/columns?model_revision_id=${encodeURIComponent(model.id)}`)
        .then(data => {
          if (alive) {
            if (data.dataset_id !== datasetId || data.model_input?.model_revision_id !== model.id)
              throw new Error("선택한 모델과 데이터의 입력 정보를 불러오지 못했습니다.");
            setInputReport(data.model_input); setColumns(data.columns); setColumnsDatasetId(datasetId); setColumnStatus("ready");
          }
        })
        .catch(e => {
          if (alive) { setColumnError(formatError(e)); setColumnStatus("error"); }
        });
    }
    return () => { alive = false; };
  }, [datasetId, model.id, columnsRetry]);

  useJobPolling(selectedJob?.id, {
    enabled: Boolean(selectedJob && !isTerminalJobStatus(selectedJob.status)), intervalMs:2500,initialDelayMs:1500,
    onSnapshot: next => {
      setSelectedJob(current=>current?.id===next.id?latestJobSnapshot(current,next):current);
      setJobReadError("");
      if (historyOpen && isTerminalJobStatus(next.status)) void refresh().catch(e=>setHistoryError(formatError(e)));
    },
    onReadError: e => { setJobReadError(formatError(e)); return true; },
  });
  useEffect(()=>setJobReadError(""),[selectedJob?.id]);

  useEffect(() => {
    let alive = true;
    setResult(null);
    setResultError("");
    const resultId = selectedJob?.result?.scoring_result_id;
    if (selectedJob?.status === "Succeeded" && typeof resultId === "string") {
      void request<ScoringResult>(`/api/ml/scoring/results/${encodeURIComponent(resultId)}`)
        .then(data => { if (alive) setResult(data); })
        .catch(e => { if (alive) setResultError(formatError(e)); });
    }
    return () => { alive = false; };
  }, [selectedJob?.status, selectedJob?.result?.scoring_result_id, resultRetry]);

  useEffect(() => {
    if (selectedJob?.id) resultRef.current?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
  }, [selectedJob?.id]);

  const checkedColumns = columnStatus === "ready" && columnsDatasetId === datasetId && inputReport?.model_revision_id === model.id;
  const inputCheck = checkedColumns && inputReport ? checkModelDatasetInput(model, columns, inputReport) : null;
  const identityColumns = checkedColumns ? columns.filter(col =>
    !model.features.includes(col.name) && col.name !== timeColumnChoice && col.name !== labelColumn &&
    /^(String|Utf8)$/i.test(col.dtype)) : [];
  const identityColumn = identityColumnChoice === null
    ? identityColumns.find(col=>col.name===DEFAULT_OBSERVATION_ID_COLUMN)?.name ?? ""
    : identityColumns.some(col=>col.name===identityColumnChoice) ? identityColumnChoice : "";
  const timeOptions = observationTimeOptions(checkedColumns
    ? columns.filter(col=>!model.features.includes(col.name)&&col.name!==labelColumn&&col.name!==identityColumn) : []);
  const timeColumns=timeOptions.candidates;
  const timeColumn=timeColumnChoice===null?timeOptions.suggested
    : timeColumns.some(col=>col.name===timeColumnChoice)?timeColumnChoice:"";
  const groupColumns=checkedColumns?columns.filter(col=>col.name!==identityColumn&&col.name!==timeColumn&&col.name!==labelColumn&&
    /^(String|Utf8|Boolean|U?Int(?:8|16|32|64))$/.test(col.dtype)&&
    (!model.features.includes(col.name)||col.metadata?.value_kind==="binary")):[];
  const selectedGroup=groupColumns.some(col=>col.name===groupColumn)?groupColumn:"";
  const inputReady = datasetId !== "" && inputCheck?.ready === true;
  const inputReadyHandler = useRef(onInputReadyChange);
  inputReadyHandler.current = onInputReadyChange;
  useEffect(() => { inputReadyHandler.current?.(datasetId, inputReady); }, [datasetId, inputReady]);
  function chooseDataset(id: string) {
    historySelectionRequest.current += 1;
    setLoadingHistoryId(null);
    if (selectedJob && !isTerminalJobStatus(selectedJob.status)) setPreviousJobNotice(true);
    setDatasetId(id);
    setColumnStatus("idle");
    setColumnsDatasetId("");
    setColumns([]);
    setLabelColumn("");
    setIdentityColumnChoice(null);
    setTimeColumnChoice(null);
    setGroupColumn("");
    // 완료된 결과를 조사하는 동안 다른 Dataset을 준비하더라도 기존 근거는 유지한다.
    // 새 Job을 명시적으로 제출하거나 진행 중인 Job에서 전환할 때만 기존 선택을 해제한다.
    if (!visibleResult) {
      setSelectedJob(null);
      setResult(null);
    }
    setError("");
  }
  /** 파일 등록과 Scoring 제출은 서로 다른 완료 사건이다. */
  async function addDataset(file: File) {
    if (uploading || submitted || !canUpload || !onDatasetRegistered) return;
    setUploading(true); setUploadError("");
    setUploadProgress({ loaded: 0, total: file.size, phase: "transferring" });
    try {
      const data = await uploadFile<Dataset>("/api/datasets/files", file,
        (loaded, total) => setUploadProgress({ loaded, total, phase: "transferring" }),
        () => setUploadProgress(previous => previous ? { ...previous, phase: "registering" } : null));
      // 201 등록 성공 후 화면 목록을 업데이트하며, 분석은 사용자가 명시적으로 시작한다.
      onDatasetRegistered(data);
      chooseDataset(data.id);
    } catch (cause) { setUploadError(formatError(cause)); }
    finally { setUploading(false); setUploadProgress(null); }
  }

  async function create() {
    if (submitted || uploading || !canRun || !inputReady) return;
    historySelectionRequest.current += 1;
    setLoadingHistoryId(null);
    setSubmitted(true);
    setError("");
    try {
      const job = await submitJob<Job>("/api/ml/scoring/jobs", {
        model_revision_id: model.id,
        dataset_id: datasetId,
        label_column: labelColumn || null,
        observation_id_column: identityColumn || null,
        observation_time_column: timeColumn || null,
        ...(selectedGroup?{observation_group_column:selectedGroup}:{}),
      });
      // 선택한 Job/Result가 같으면 기존 결과를 유지한다. 새로운 판본은 위의 일치 검사로 격리한다.
      setSelectedJob(job);
      if (historyOpen) void refresh().catch(e => setHistoryError(formatError(e)));
    } catch (e) {
      setError(formatError(e));
    } finally {
      setSubmitted(false);
    }
  }

  async function selectHistory(id: string) {
    if (submitted || uploading) return;
    const requestNumber = ++historySelectionRequest.current;
    setLoadingHistoryId(id);
    setHistoryError("");
    try {
      const restored = await readJob(id);
      if (requestNumber !== historySelectionRequest.current) return;
      if (restored.spec.model_revision_id !== model.id)
        throw new Error("현재 모델과 선택한 실행 기록이 다릅니다.");
      setSelectedJob(restored);
      setError("");
    } catch (e) {
      if (requestNumber === historySelectionRequest.current) setHistoryError(formatError(e));
    } finally {
      if (requestNumber === historySelectionRequest.current) setLoadingHistoryId(null);
    }
  }

  async function cancel() {
    if (!selectedJob || !canCancel) return;
    try {
      const updated = await cancelJob(selectedJob.id);
      setSelectedJob(current => current?.id === updated.id ? latestJobSnapshot(current,updated) : current);
    } catch (e) {
      setError(formatError(e));
    }
  }

  const hasResultReference = typeof selectedJob?.result?.scoring_result_id === "string" &&
    selectedJob.result.scoring_result_id.length > 0;
  const visibleResult = result && selectedJob?.status === "Succeeded" &&
    result.id === selectedJob.result?.scoring_result_id &&
    result.model_revision_id === model.id ? result : null;

  useEffect(() => {
    onResultViewChange?.(Boolean(visibleResult));
  }, [onResultViewChange, visibleResult !== null]);

  const classification=model.runtime.classification;
  const target=model.runtime.regression?.target;
  const output=classification?"분류 결과":target?"예측값":"이상 점수";
  const visibleHistogram=visibleResult?scoreHistogram(visibleResult.score_summary,visibleResult.row_count):null;
  const available = history.filter(job =>
    job.spec.model_revision_id === model.id);
  const value = (n: unknown) => typeof n === "number" && Number.isFinite(n)
    ? n.toLocaleString("ko-KR", { maximumFractionDigits: 5 }) : "미정의";

  return <section className={`panel ml-scoring-panel${visibleResult ? " scoring-has-result" : ""}`} aria-label="독립 모델 분석">
    {previousJobNotice && <div role="status" className="notice-blocked">
      이전 분석 작업 진행 중
      작업 이력에서 상태 확인.
      <button type="button" className="secondary" onClick={() => setPreviousJobNotice(false)}>
        안내 닫기
      </button>
    </div>}
    {jobReadError && <p role="status" className="hint">작업 상태 연결 오류 · 재조회 중</p>}
    {error && <div role="alert" className="notice-blocked">
      <strong>분석 또는 상태 확인에 문제가 생겼습니다.</strong>
      <details><summary>요청 오류와 복구 정보</summary><p>{error}</p></details>
    </div>}
    {selectedJob && <div className="result scoring-result-first" ref={resultRef}>
      {!visibleResult && <h4>데이터 분석 · {jobStatusLabel(selectedJob.status)}</h4>}
      {!visibleResult && <p className="hint">분석 대상 · <strong>{
        datasets.find(d => d.id === selectedJob.dataset_id)?.name ?? "현재 목록에 없는 데이터"}</strong></p>}
      {!isTerminalJobStatus(selectedJob.status) && <p className="scoring-result-preview">
        완료 후 분석 결과를 열어 점수 분포와 관측값을 탐색할 수 있습니다.</p>}
      {canCancel && ["Queued", "Running"].includes(selectedJob.status) &&
        !selectedJob.cancel_requested &&
        <button type="button" className="secondary scoring-cancel" onClick={() => void cancel()}>
          분석 취소 요청</button>}
      {selectedJob.cancel_requested && selectedJob.status === "Running" &&
        <p className="hint">취소가 요청됐습니다. 종료가 확인될 때까지 기다립니다.</p>}
      {selectedJob.status === "Failed" && <p role="alert">분석 실패 · {selectedJob.error ?? "실행 오류"}
        {selectedJob.error_code && <small> ({selectedJob.error_code})</small>}</p>}
      {/* 구조는 맞아도 값 때문에 실패할 수 있다. 무한값처럼 데이터 준비로 고칠 수 있는 원인을 안내한다. */}
      {selectedJob.status === "Failed" && selectedJob.error_code === "SOS-ML-INPUT-INVALID" && <div className="notice-blocked">
        <p>{["url_text_v1","url_structure_v1"].includes(model.runtime.preprocessing_mode??"")
          ? "입력 값 확인 필요 · HTTP(S) URL 문자열과 모델의 입력 조건에 맞는 데이터를 선택하세요."
          : imputesTrainingMedian(model)
            ? "입력 값 확인 필요 · 무한값은 데이터 준비에서 결측으로 변환할 수 있습니다. 결측은 모델 학습 기준값으로 대체됩니다."
            : "입력 값 확인 필요 · 모델 입력 조건과 원본 데이터의 값을 확인하세요."}</p>
        {onPrepareInput && <button type="button" className="secondary"
          onClick={() => onPrepareInput(selectedJob.dataset_id ?? datasetId)}>데이터 준비 · 입력 변환 →</button>}
      </div>}
      {selectedJob.status === "Succeeded" &&
        !hasResultReference &&
        <p role="alert">분석은 완료됐지만 결과 참조가 없습니다. 작업 이력에서 실행 기록을 확인해 주세요.</p>}
      {selectedJob.status === "Succeeded" && hasResultReference &&
        resultError && <div role="alert" className="notice-blocked">
          <p>분석은 완료됐지만 결과를 불러오지 못했습니다: {resultError}</p>
          <button type="button" className="secondary"
            onClick={() => setResultRetry(current => current + 1)}>결과만 다시 조회</button>
        </div>}
      {selectedJob.status === "Succeeded" && hasResultReference &&
        !visibleResult && !resultError &&
        <p role="status">분석 결과 조회 중</p>}
      {visibleResult && <div className="scoring-result-complete">
        {model.creation_evidence_visible && visibleResult.dataset_id === model.dataset_id && visibleResult.dataset_version === model.dataset_version &&
          <p className="hint">동일 학습 데이터</p>}
        <div className="analysis-complete-summary">
          <CheckCircle2 size={26} aria-hidden="true" />
          <div><strong>분석 완료</strong><p>{visibleResult.row_count.toLocaleString("ko-KR")}개 관측값 · {output}</p></div>
          <button type="button" onClick={() => onOpenResult(visibleResult.id)}>분석 결과 상세</button>
        </div>
        {classification&&<div className="classification-counts">
          <div className="classification-count"><span>{classification.labels[0]}</span><strong>{value(visibleResult.score_summary.predicted_negative)}건</strong></div>
          <div className="classification-count"><span>{classification.labels[1]}</span><strong>{value(visibleResult.score_summary.predicted_positive)}건</strong></div>
        </div>}
        {visibleHistogram&&<ScoreDistribution histogram={visibleHistogram}
          label={classification?"대상 클래스 점수 분포":output+" 분포"} axisLabel={classification?"클래스 점수":target?.unit??output}
          markers={classification&&classification.threshold<=1?[{label:"모델 기준",score:classification.threshold,kind:"threshold"}]:[]}/>}
        {classification&&<p className="muted">모델 기준 {classification.threshold>1?"1 초과":scoreText(classification.threshold)}</p>}
        {(typeof visibleResult.ranking_metrics?.average_precision === "number" ||
          typeof visibleResult.ranking_metrics?.roc_auc === "number") && <details>
          <summary>순위 평가 지표</summary>
          {typeof visibleResult.ranking_metrics?.average_precision === "number" &&
            <p>Average Precision · {value(visibleResult.ranking_metrics.average_precision)}</p>}
          {typeof visibleResult.ranking_metrics?.roc_auc === "number" &&
            <p>ROC-AUC · {value(visibleResult.ranking_metrics.roc_auc)}</p>}
          <p className="hint">평가 레이블 기준.
            판정 지표는 평가 결과에서 확인합니다.</p>
        </details>}

      </div>}
    </div>}
    {(() => {
      const fileInput = canUpload && onDatasetRegistered ? (<details className="scoring-file-input"
      open={datasets.length === 0 || uploading || Boolean(uploadError) || undefined}>
      <summary>새 파일 등록·분석 (CSV·Parquet)</summary>
      <label>등록할 파일
        <input type="file" accept=".csv,.parquet" disabled={uploading || submitted}
          onChange={event => {
            const file = event.currentTarget.files?.[0];
            if (file) void addDataset(file);
            event.currentTarget.value = "";
          }} />
      </label>
      <p className="hint">CSV·Parquet 파일을 데이터로 등록한 뒤 입력 조건을 확인합니다.
        파일 등록 후 별도 분석 실행. 입력 조건: 모델 특성 이름 및 자료형 일치.</p>
      {uploading && <div role="status" className="scoring-upload-status">
        <p>{uploadProgress?.phase === "registering"
          ? "파일 전송 완료 · 데이터 등록 중"
          : `파일 전송 중 · ${uploadProgress?.total ? Math.floor(100 * uploadProgress.loaded / uploadProgress.total) : 0}%`}</p>
        {uploadProgress?.phase === "transferring" && uploadProgress.total > 0 &&
          <progress max={uploadProgress.total} value={uploadProgress.loaded} aria-label="파일 전송 진행률" />}
      </div>}
      {uploadError && <div role="alert" className="notice-blocked">
        <strong>파일을 등록하지 못했습니다.</strong>
        <p>파일 형식과 크기, 연결 상태를 확인해 주세요. 등록 여부가 불확실하면 데이터 목록에서 먼저 확인해 주세요.</p>
        <details><summary>오류 진단 정보</summary><p>{uploadError}</p></details>
      </div>}
    </details>) : null;
      const form = <div className="scoring-next-analysis-body">
    <div className="form-row">
      <label>등록 데이터 선택
        <select aria-label="모델에 적용할 데이터" value={datasetId}
          disabled={submitted || uploading}
          onChange={e => chooseDataset(e.target.value)}>
          <option value="">분석할 데이터 선택</option>
          {datasetId && !datasets.some(item => item.id === datasetId) && <option value={datasetId}>선택한 데이터 · 목록 외</option>}
          {datasets.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
        </select>
      </label>
    </div>
    <details className="scoring-optional-settings">
      <summary>관측 정보 및 평가 설정{identityColumn ? " · 원본 연결" : ""}{labelColumn ? target ? " · 실제값" : " · 평가 레이블" : ""}</summary>
      {checkedColumns&&<div className="scoring-observation-options">
        <label>원본 관측 연결
          <WorkbenchSelect label="원본 관측 ID" value={identityColumn} disabled={submitted || uploading}
            onChange={setIdentityColumnChoice} options={[{value:"",label:"연결 없음"},
              ...identityColumns.map(col=>({value:col.name,label:col.name}))]}/>
        </label>
        <p className="hint">원본 데이터의 UUID 관측 ID를 사용하면 결과에서 해당 관측을 조회할 수 있습니다.</p>
        {!identityColumn&&onPrepareInput&&<button type="button" className="ghost" onClick={()=>onPrepareInput(datasetId,"observation")}>관측 ID 준비 →</button>}
      </div>}
      <div className="form-row">
      <label>{target ? "실제값 (선택 · 숫자형)" : "평가 레이블 (선택 · 0/1 숫자형)"}
        <select aria-label={target ? "실제값" : "평가 레이블"} value={labelColumn}
          disabled={submitted || uploading}
          onChange={e => setLabelColumn(e.target.value)}>
          <option value="">{target ? "미지정" : "레이블 없음"}</option>
          {/* 서버는 결측 없는 숫자형만 받으며, 분류·이상 탐지의 레이블은 0/1이어야 한다. 문자열·시간 컬럼은 후보가 아니다. */}
          {columns.filter(col => !model.features.includes(col.name) &&
            /^(?:U?Int(?:8|16|32|64)|Float(?:32|64))$/.test(col.dtype)).map(col =>
            <option key={col.name} value={col.name}>{col.name} ({formatDtype(col.dtype)})</option>)}
        </select>
      </label>
      {checkedColumns && <label>관측 시간 (선택)
        <select aria-label="관측 시각 항목" value={timeColumn}
          disabled={submitted || uploading}
          onChange={e => setTimeColumnChoice(e.target.value)}>
          <option value="">미지정</option>
          {timeColumns.map(col => <option key={col.name} value={col.name}>
            {col.name} ({formatDtype(col.dtype)})
          </option>)}
        </select>
      </label>}
      {checkedColumns&&groupColumns.length>0&&<label>관측 그룹 (선택)
        <select aria-label="관측 그룹 항목" value={selectedGroup} disabled={submitted||uploading} onChange={event=>setGroupColumn(event.target.value)}>
          <option value="">미지정</option>
          {groupColumns.map(col=><option key={col.name} value={col.name}>{col.metadata?.label??col.name}</option>)}
        </select>
      </label>}
      </div>
    </details>
    {datasets.length === 0 && fileInput}
    {hasMoreDatasets && onLoadMoreDatasets && <button type="button" className="secondary"
      disabled={loadingMoreDatasets} onClick={() => {
        setLoadingMoreDatasets(true);
        void onLoadMoreDatasets().catch(e => setError(formatError(e)))
          .finally(() => setLoadingMoreDatasets(false));
      }}>
      {loadingMoreDatasets ? "데이터 조회 중…" : "데이터 추가 조회"}
    </button>}
    {columnStatus === "loading" && <p role="status">데이터의 입력 컬럼을 확인하는 중입니다.</p>}
    {columnStatus === "error" && <div role="alert"><p>입력 컬럼을 조회하지 못했습니다: {columnError}</p>
      <button type="button" className="secondary" onClick={() => setColumnsRetry(value => value + 1)}>입력 구조 재조회</button></div>}
    {checkedColumns && inputReport && <ModelDatasetCompatibility model={model} columns={columns} report={inputReport}
      onPrepare={onPrepareInput && datasetId ? () => onPrepareInput(datasetId) : undefined} />}
    {model.creation_evidence_visible && datasetId === model.dataset_id && <p className="hint">
      학습 데이터 ID와 일치 · 버전 확인 필요
    </p>}
    {!datasetId && <p className="scoring-action-hint">분석 데이터 선택</p>}
    {datasetId && !inputReady && columnStatus === "loading" && <p className="scoring-action-hint">입력 구조 확인 중</p>}
    {!canRun && <p className="scoring-action-hint">조회 전용</p>}
    <button className="primary-action" disabled={!canRun || submitted || uploading || !inputReady} onClick={() => void create()}>
      {submitted ? "분석 요청 중…" : "분석 실행 →"}
    </button>
    {datasets.length > 0 && fileInput}
    <details className="scoring-input-guidance">
      <summary>입력 조건과 결과 해석 안내</summary>
      <p className="hint">모델 학습 때의 특성 이름·자료형이 일치해야 합니다. 값의 유효성은 계산 시 확인합니다.
        {target ? "실제값: 예측 오차 산정." : "평가 레이블: 순위 지표 산정."} 관측 시간: 원본 시각 또는 날짜. 그룹: 선택한 원본 컬럼의 실제 값. 시간 분할과 독립 평가는 별도 설정.</p>
    </details>
    <details className="scoring-history" onToggle={event => {
      setHistoryOpen(event.currentTarget.open);
      if (event.currentTarget.open) {
        setHistoryError("");
        void refresh().catch(cause => setHistoryError(formatError(cause)));
      }
    }}><summary>이 모델의 이전 분석</summary>
    <div className="steps">
      {historyError && <p role="alert">이전 분석 이력을 확인하지 못했습니다: {historyError}</p>}
      {available.map(item => <button key={item.id} className="secondary analysis-history-entry"
        type="button" disabled={submitted || uploading}
        aria-pressed={selectedJob?.id === item.id}
        onClick={() => void selectHistory(item.id)}>
        <span className="platform-resource-name">
          {datasets.find(dataset => dataset.id === item.dataset_id)?.name ?? "데이터 분석"}
        </span>
        <time dateTime={item.created_at}>{formatRecordedAt(item.created_at)}</time>
        {jobStatusLabel(item.status)}
        {loadingHistoryId === item.id ? " · 결과 조회 중…" : selectedJob?.id === item.id ? " · 선택됨" : " · 결과 확인"}
      </button>)}
      {available.length === 0 && <p className="hint">현재 조회한 이력에 이 모델의 분석 기록이 없습니다.</p>}
      {nextCursor && <button className="secondary"
        onClick={() => void loadMore().catch(e => setHistoryError(formatError(e)))}>
        이전 분석 조회
      </button>}
    </div>
    </details>
      </div>;
      return selectedJob
        ? <details key={visibleResult ? "completed" : "selected"} className="scoring-next-analysis">
            <summary>데이터 분석</summary>{form}</details>
        : form;
    })()}
  </section>;
}
