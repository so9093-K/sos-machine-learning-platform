import { useCallback,useEffect, useState } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { ArrowLeft, ArrowRight, Database, ChevronDown, PencilLine, X } from "lucide-react";
import { WorkbenchSelect } from "./WorkbenchSelect";
import "./model-workbench.css";
import { PlaygroundSourcePicker, loadPlaygroundExperiment } from "./PlaygroundSourcePicker";
import { useOfferedModels } from "./useOfferedModels";
import { useModelRevision } from "./ModelInputPreparation";
import { formatError, request } from "./api";
import { formatRecordedDate, modelDisplayName, modelTitle, modelUsageSummary, modelVersionLabel } from "./display-format";
import { ClassificationPlayground } from "./ClassificationPlayground";
import { ModelLabPlayground } from "./ModelLabPlayground";
import { RecordPlayground, type RecordState } from "./RecordPlayground";
import { exampleValues, scoredObservationInput, scoringReferenceFor, datasetObservationInput, type DatasetInputDraft, type ObservationExperiment, type LatestPlaygroundRun } from "./playground-input-contract";
import { ModelApiUsage, servesModel } from "./ModelApiUsage";
import { canApplyModel, modelAvailableForNewWork, useModelOffering } from "./ModelOffering";
import { belongsToTopic } from "./ModelLabTaxonomy";
import { analysisTopicSummary, PreparationSteps, topicGuides, topicTree, TaxonomyTrail, type useTopicCatalog,
  type TaxonomyLinks } from "./ModelLabGuide";
import { TopicStart } from "./TopicStart";
import type { MLResourceKind } from "./PlatformNavigation";
import type { Dataset, DatasetColumns, ModelRevision, ScoringObservations, ScoringResult, ServingEndpoint } from "./types";
import { readSourceObservation, type SourceObservation } from "./observation-source";

type Choice = { model: ModelRevision; offered: boolean };
type Selection =
  | { state: "ready"; choice: Choice }
  | { state: "loading" }
  | { state: "blocked"; reason: string }
  | { state: "none" };

const SERVING_RECHECK_MS = 5000;

/** 이 판본을 서빙하거나 이 판본으로 전환 중인 Endpoint. 이미 요청을 처리하는 쪽을 먼저 고른다.
 *  이 판본의 배포가 실패한 전환은 준비 중으로 보이지 않게 제외한다. */
function servingFor(items: ServingEndpoint[], modelId: string): ServingEndpoint | null {
  const failed = (item: ServingEndpoint) => item.active_model_revision_id !== modelId &&
    ["DEPLOY_FAILED", "UNHEALTHY"].includes(item.runtime.pending?.status ?? "");
  const candidates = items.filter(item => item.desired_state === "serving" && !failed(item) &&
    (item.active_model_revision_id === modelId || item.pending_model_revision_id === modelId));
  return candidates.find(item => servesModel(item, modelId)) ?? candidates[0] ?? null;
}

/** Model Revision을 직접 체험하는 작업 공간. 주제는 모델 활용 목적을 탐색하는 선택적 문맥이다.
 * 데이터 전체 분석은 별도의 Scoring 작업에서 이어지며 정답이나 Dataset 등록을 요구하지 않는다.
 */
export function ModelExperience({ topicId, preferredModelId, onSelectModel, isAdministrator,
  canRun, canCancel, canInfer, onOpenResource, links, catalog, onAnalyze, onOpenCatalog, onOpenData,
  canImportData, onDatasetRegistered, onOpenDataset,
  observationSource, onClearObservation, experimentJobId, onClearExperiment, datasetObservation, datasetDraftToken, datasetDraft,
  onSelectDatasetObservation, onClearDatasetObservation, onBackToResult, datasets, selectedDatasetId, hasMoreDatasets,
  onLoadMoreDatasets, onPrepareData }: {
  topicId?: string;
  preferredModelId?: string;
  onSelectModel: (id: string, source?:SourceObservation) => void;
  isAdministrator: boolean;
  canRun: boolean; canCancel: boolean; canInfer: boolean;
  onOpenResource: (kind: MLResourceKind, id: string) => void;
  links: TaxonomyLinks;
  catalog: ReturnType<typeof useTopicCatalog>;
  onAnalyze: (modelId: string, datasetId?: string) => void;
  onOpenCatalog: () => void;
  onOpenData: () => void;
  canImportData: boolean;
  onDatasetRegistered: (dataset: Dataset) => void;
  onOpenDataset: (datasetId: string) => void;
  observationSource?: { resultId: string; rowIndex: number };
  onClearObservation: () => void;
  datasetObservation?: SourceObservation;
  datasetDraftToken?: string;
  datasetDraft?: DatasetInputDraft;
  onSelectDatasetObservation: (source:SourceObservation)=>void;
  onClearDatasetObservation: ()=>void;
  experimentJobId?: string;
  onClearExperiment?: () => void;
  onBackToResult: (id: string, rowIndex: number) => void;
  datasets: readonly Dataset[];
  selectedDatasetId?: string;
  hasMoreDatasets: boolean;
  onLoadMoreDatasets: () => Promise<void>;
  onPrepareData?: (datasetId: string, modelId: string) => void;
}) {
  const topic = catalog.items?.find(item => item.id === topicId) ?? null;
  const trail = topicId ? topicTree(catalog.tree, topicId) : null;
  const topicGuide = topicId ? topicGuides[topicId] : undefined;
  const topicReady = !topicId || Boolean(topic);
  const catalogModels = useOfferedModels({topicId});
  const { items: offered, error: offeredError, nextCursor, loading: loadingModels } = catalogModels;
  const [lastRun, setLastRun] = useState<LatestPlaygroundRun | null>(null);
  const models = topicReady && offered
    ? offered.filter(item => !topic || belongsToTopic(item.model, topic)) : [];
  const selectionId = preferredModelId || (topicReady && !loadingModels && !nextCursor && models.length === 1 ? models[0].model.id : "");
  const listed = selectionId ? models.find(item => item.model.id === selectionId) ?? null : null;
  const revision = useModelRevision(selectionId || undefined);
  const chosenOffering = useModelOffering(selectionId || null);
  const selection = ((): Selection => {
    if (!selectionId) return { state: "none" };
    if (revision.error || chosenOffering.error) return { state: "blocked", reason: revision.error || chosenOffering.error };
    if (!revision.model || !chosenOffering.offering || (topicId && !topicReady)) return { state: "loading" };
    const model = revision.model, state = chosenOffering.offering;
    if (topic && !belongsToTopic(model, topic)) return { state: "blocked", reason: "선택한 모델은 이 분석 주제에 속하지 않습니다." };
    if (!canApplyModel(state)) return { state: "blocked", reason:
      !modelAvailableForNewWork(model) ? "보관되었거나 삭제 중인 모델입니다." : "현재 제공되지 않는 모델입니다." };
    return { state: "ready", choice: { model, offered: state.offered } };
  })();
  const chosen = selection.state === "ready" ? selection.choice : null;
  // 조회를 마친 주제에 고를 모델이 하나도 없는 상태. 모델 선택 대신 주제 안내와 데이터를 보인다.
  const startingTopic = topic && offered !== null && !offeredError && !nextCursor && models.length === 0 &&
    selection.state === "none" ? topic : null;
  const Workbench = chosen?.model.playground_input_kind === "url" && chosen.model.output_type === "binary_classification_v1"
    ? ClassificationPlayground : chosen?.model.playground_input_kind === "numeric" && chosen.model.output_type === "anomaly_score_v1"
      ? ModelLabPlayground : null;
  const matchedTopic = topic ?? (chosen && catalog.items?.find(item => belongsToTopic(chosen.model, item)));
  const guide = topicGuide ?? (matchedTopic ? topicGuides[matchedTopic.id] : undefined);
  // 실제 기록으로 실험하는 화면이 있으면 모든 특성의 편집은 접어 두고, 기록이나 입력을 넘겨받을 때 펼친다.
  const [records, setRecords] = useState<{ modelId: string; state: RecordState } | null>(null);
  const [fullInput, setFullInput] = useState(false);
  // 처음 펼칠 때 만들고, 다시 접어도 편집한 값을 유지한다.
  const [inputOpened, setInputOpened] = useState(false);
  const rememberRecords = useCallback((modelId: string, state: RecordState) => setRecords({ modelId, state }), []);
  // 값 예측 모델은 실제 기록으로 만든 화면에서만 입력을 바꾼다.
  const predictsValue = chosen?.model.output_type === "value_prediction_v1";
  const usesRecords = Workbench === ModelLabPlayground || predictsValue;
  const recordState: RecordState = !usesRecords || !canRun ? "none"
    : records?.modelId === chosen?.model.id ? records!.state : "searching";
  const topicError = topicId ? catalog.error : "";
  // 선택한 판본의 온라인 API. 준비 중이면 준비될 때까지 다시 확인하고, 없거나 확인하지 못하면
  // 사용자가 다시 확인할 수 있다.
  const [serving, setServing] = useState<{ modelId: string; endpoint: ServingEndpoint | null; error: string } | null>(null);
  const [servingCheck, setServingCheck] = useState(0);
  const chosenId = chosen?.model.id ?? "";
  const [inputChoice, setInputChoice] = useState<{
    modelId: string; input: ObservationExperiment | null; mode: "empty" | "reference"; revision: number
  } | null>(null);
  const [activeOrigin,setActiveOrigin]=useState<ObservationExperiment|null>(null);
  const rememberOrigin=useCallback((origin:ObservationExperiment|null)=>setActiveOrigin(origin),[]);
  const retainedSource=activeOrigin?.modelRevisionId===chosenId&&"datasetReference" in activeOrigin?activeOrigin.datasetReference:undefined;
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerMode, setPickerMode] = useState<"dataset" | "observations" | "history">("dataset");
  const [experimentBusy, setExperimentBusy] = useState(false);
  const ownChoice = inputChoice?.modelId === chosenId ? inputChoice : null;
  useEffect(() => { if (experimentBusy) setPickerOpen(false); }, [experimentBusy]);
  useEffect(() => {
    setInputChoice(null); setPickerOpen(false); setExperimentBusy(false); setFullInput(false); setInputOpened(false);
  }, [chosenId]);
  // 같은 모델로 다른 저장 결과를 직접 열었을 때 이전 편집 내용을 가져오지 않는다.
  const datasetSourceKey=datasetObservation ? JSON.stringify(datasetObservation) : datasetDraftToken ?? "";
  useEffect(() => { if (observationSource || experimentJobId || datasetSourceKey) { setPickerOpen(false); setInputChoice(null); } },
    [observationSource?.resultId, observationSource?.rowIndex, experimentJobId,datasetSourceKey]);
  function chooseInput(input: ObservationExperiment | null, mode: "empty" | "reference" = "empty") {
    setInputChoice(previous => ({ modelId: chosenId, input, mode, revision: (previous?.revision ?? 0) + 1 }));
    setPickerOpen(false); setLastRun(null);
    if (input && "datasetId" in input && input.datasetReference) {
      onSelectDatasetObservation(input.datasetReference);
      return;
    }
    if (datasetSourceKey) onClearDatasetObservation();
    if (observationSource) onClearObservation();
    if (experimentJobId) onClearExperiment?.();
  }

  useEffect(() => {
    if (!chosenId) return;
    let active = true;
    void request<ServingEndpoint[]>(`/api/serving/endpoints?model_revision_id=${encodeURIComponent(chosenId)}`)
      .then(items => { if (active) setServing({ modelId: chosenId, endpoint: servingFor(items, chosenId), error: "" }); })
      .catch(cause => { if (active) setServing({ modelId: chosenId, endpoint: null, error: formatError(cause) }); });
    return () => { active = false; };
  }, [chosenId, servingCheck]);
  // URL에는 불변 결과·행 참조만 둔다. 실제 입력은 권한이 확인된 결과에서 읽으며 다른 모델과 섞지 않는다.
  const sourceId = observationSource?.resultId;
  const sourceRow = observationSource?.rowIndex;
  const sourceKey = chosen && sourceId && sourceRow !== undefined
    ? `${chosenId}:${sourceId}:${sourceRow}` : chosen && experimentJobId ? `${chosenId}:job:${experimentJobId}`
    : chosen && datasetSourceKey ? chosenId+":dataset:"+datasetSourceKey : null;
  const [observation, setObservation] = useState<{ key: string; value: ObservationExperiment | null; error: string } | null>(null);
  const [observationRetry, setObservationRetry] = useState(0);
  useEffect(() => { setLastRun(null); }, [chosenId, sourceKey]);
  useEffect(() => {
    if (!canRun || !sourceKey || !chosen) return;
    const model = chosen.model;
    let active = true;
    setObservation(null);
    if (!sourceId || sourceRow === undefined) {
      if (datasetSourceKey) {
        const read = async () => {
          // 현재 화면의 선택 입력도 원본 Dataset과 모델 판본의 권한·입력 조건을 확인한 뒤 실험에 연결한다.
          const source = datasetObservation ? await readSourceObservation(datasetObservation)
            : datasetDraft && datasetDraft.token===datasetDraftToken ? {dataset:datasetDraft.dataset,row:datasetDraft.values} : null;
          if (!source) throw new Error("이 작업 공간에서 저장된 조회 입력이 없습니다. 다른 관측값을 선택하세요.");
          const path="/api/datasets/"+encodeURIComponent(source.dataset.id)+"/columns?model_revision_id="+encodeURIComponent(model.id);
          const columns=await request<DatasetColumns>(path);
          if (columns.dataset_id!==source.dataset.id || columns.version!==source.dataset.version ||
              columns.model_input?.model_revision_id!==model.id || !columns.model_input.ready)
            throw new Error("선택한 데이터의 입력 구조와 모델 입력 조건이 다릅니다.");
          const value=datasetObservationInput(model,source.dataset,source.row,datasetObservation??null);
          if (!value) throw new Error("선택한 조회 행에 필요한 모델 입력값이 없습니다. 원본 관측값 또는 전체 컬럼을 선택하세요.");
          return value;
        };
        void read().then(value=>{if(active)setObservation({key:sourceKey,value,error:""});})
          .catch(cause=>{if(active)setObservation({key:sourceKey,value:null,error:formatError(cause)});});
        return ()=>{active=false;};
      }
      if (experimentJobId) void loadPlaygroundExperiment(model, experimentJobId)
        .then(value => { if (active) setObservation({key: sourceKey, value, error: ""}); })
        .catch(cause => { if (active) setObservation({key: sourceKey, value: null, error: formatError(cause)}); });
      return () => { active = false; };
    }
    const path = "/api/ml/scoring/results/" + encodeURIComponent(sourceId);
    void request<ScoringResult>(path).then(async result => {
      if (result.id !== sourceId || result.model_revision_id !== model.id)
        throw new Error("관측값과 선택한 모델 버전이 일치하지 않습니다.");
      const rows = await request<ScoringObservations>(path + "/observations?row_index=" + sourceRow + "&limit=1");
      const row = rows.items.find(item => item.row_index === sourceRow);
      if (rows.result_id !== sourceId || !row)
        throw new Error("선택한 관측값을 확인하지 못했습니다.");
      const value = scoredObservationInput(model, scoringReferenceFor(result), row,
        datasets.find(item => item.id === result.dataset_id)?.name);
      if (!value) throw new Error("직접 실험에 사용할 수 없는 입력값이 있습니다.");
      if (active) setObservation({ key: sourceKey, error: "", value });
    }).catch(cause => { if (active) setObservation({ key: sourceKey, value: null, error: formatError(cause) }); });
    return () => { active = false; };
  }, [sourceKey, observationRetry, canRun]);
  const sourceState = sourceKey && observation?.key === sourceKey ? observation : null;
  const current = serving?.modelId === chosenId ? serving : null;
  const endpoint = current?.endpoint ?? null;
  const onlineReady = servesModel(endpoint, chosenId);
  const preparing = Boolean(endpoint) && !onlineReady;
  useEffect(() => {
    if (!preparing) return;
    const timer = window.setTimeout(() => setServingCheck(value => value + 1), SERVING_RECHECK_MS);
    return () => window.clearTimeout(timer);
  }, [preparing, serving]);
  if (topicId && catalog.items && !topic) return <section className="panel">
    <h2>알 수 없는 분석 주제</h2>
    <p className="muted">요청한 분석 주제를 찾을 수 없습니다. 모델 탐색에서 다시 선택하세요.</p>
  </section>;
  const contextBar = <div className="experience-context">
    <button type="button" className="ghost" onClick={onOpenCatalog}><ArrowLeft size={14} aria-hidden="true" /> 모델 탐색</button>
    {trail && <TaxonomyTrail learningType={trail.learningType} task={trail.task} links={links} currentPage={false} />}
  </div>;
  return <div className="playground-page model-experience">
    {!chosen && contextBar}
    <section className="guide-section playground-try" aria-label="Playground">
      {(topicError || offeredError) && <div role="alert" className="guide-state">
        <p>모델을 불러오지 못했습니다. {topicError || offeredError}</p>
        <button type="button" className="secondary" onClick={() => { if (topicError) catalog.reload(); void catalogModels.refresh(); }}>
          다시 조회</button></div>}
      {!topicError && !offeredError && (offered === null || !topicReady) &&
        <p role="status" className="muted">모델 목록 조회 중</p>}
      {selection.state === "loading" && selectionId && topicReady &&
        <p role="status" className="muted">모델 조회 중</p>}
      {selection.state === "blocked" && <div className="playground-notice" role="alert">
        <strong>선택한 모델 확인</strong>
        <p>{selection.reason}</p>
        <button className="secondary" onClick={() => { revision.retry(); chosenOffering.reload(); }}>다시 확인</button>
        {revision.model && <button className="secondary" onClick={() => onOpenResource("model", revision.model!.id)}>모델 상세</button>}
        {models.length > 0 && <button type="button" className="secondary" onClick={() => onSelectModel("")}>
          제공 모델 중에서 다시 선택</button>}
      </div>}
      {startingTopic && <TopicStart topicId={startingTopic.id} summary={analysisTopicSummary(startingTopic)} guide={topicGuide}
        canImport={canImportData} canProduce={isAdministrator} onRefresh={() => void catalogModels.refresh()}
        onDatasetRegistered={onDatasetRegistered} onOpenDataset={onOpenDataset} onOpenData={onOpenData} />}
      {!startingTopic && selection.state === "none" && offered !== null && topicReady && <section className="model-selection-section">
        {datasetSourceKey && <p className="muted">선택한 데이터 관측값에 적용할 모델을 고릅니다.</p>}
        <div><h2>모델 선택</h2><p className="muted">{topic ? analysisTopicSummary(topic) : "모델을 선택하면 Playground에서 입력값과 모델 응답을 탐색할 수 있습니다."}</p></div>
        {models.length > 0 ? <div className="model-selection-list">{models.map(item =>
          <button className="surface-button model-selection-row" key={item.model.id} type="button" onClick={() => onSelectModel(item.model.id)}>
            <span><strong>{modelDisplayName(item.model)}</strong><small>{modelUsageSummary(item.model)}</small></span>
            <span className="model-selection-meta">{item.model.features.length}개 특성 · 제공 {formatRecordedDate(item.offered_at)}</span>
            <ArrowRight size={16} aria-hidden="true" />
          </button>)}</div> : <div className="model-selection-empty">
          <p>{nextCursor ? "현재 목록에 사용할 모델이 없습니다. 다음 제공 모델을 조회할 수 있습니다."
            : "현재 제공된 모델이 없습니다."}</p>
          {!nextCursor && <button className="secondary" disabled={loadingModels} onClick={() => void catalogModels.refresh()}>제공 모델 다시 조회</button>}
        </div>}
      </section>}
      {!chosen && nextCursor && <button type="button" className="secondary"
        disabled={loadingModels || catalogModels.loadingMore} onClick={() => void catalogModels.loadMore()}>
        모델 추가 조회</button>}
      {chosen && <>
        <div className="model-usage-header">
          <div className="model-usage-identity">
            {contextBar}
            <div className="model-usage-name">
              <h2>{modelTitle(chosen.model)}</h2>
              <span className="chip">{modelVersionLabel(chosen.model)}</span>
              {!topicId && matchedTopic && <span className="muted">{matchedTopic.name}</span>}
              {endpoint && <span className={onlineReady ? "chip chip-ready" : "chip"}>{onlineReady ? "온라인 추론" : "온라인 추론 준비 중"}</span>}
            </div>
            <p className="model-usage-description">{modelUsageSummary(chosen.model)}</p>
          </div>
          <div className="model-usage-actions">
            {models.some(item => item.model.id !== chosen.model.id) && <WorkbenchSelect label="다른 모델 선택" value={chosen.model.id} disabled={experimentBusy}
              onChange={id => onSelectModel(id,retainedSource)} options={[
                ...(!listed ? [{ value: chosen.model.id, label: modelDisplayName(chosen.model) }] : []),
                ...models.map(item => ({ value: item.model.id, label: modelDisplayName(item.model) }))
              ]} />}
            {retainedSource&&models.some(item=>item.model.id!==chosen.model.id)&&<small className="muted">모델 변경 시 원본 관측 유지</small>}
            {nextCursor && <button type="button" className="ghost" disabled={loadingModels || catalogModels.loadingMore || experimentBusy} onClick={() => void catalogModels.loadMore()}>다른 모델 조회</button>}
            <button type="button" className="secondary" onClick={() => onOpenResource("model", chosen.model.id)}>모델 상세 <ArrowRight size={14} aria-hidden="true" /></button>
            {canRun && !chosen.model.playground_supported && <button type="button" onClick={() => onAnalyze(chosen.model.id)}>데이터 분석 <ArrowRight size={14} aria-hidden="true" /></button>}
            {!chosen.offered && <span className="chip">{isAdministrator ? "관리자" : "소유자"} 권한</span>}
          </div>

        </div>
        {!canRun && <div className="playground-notice" role="status">
          <p>조회 전용 · 모델 상세 정보와 연동 방법을 확인할 수 있습니다.</p>
        </div>}
        {canRun && !chosen.model.playground_supported && <p role="status">이 모델은 데이터 분석에서 이용할 수 있습니다.</p>}
        {canRun && chosen.model.playground_supported && sourceKey && !sourceState && <p role="status">선택한 입력을 불러오는 중입니다.</p>}
        {canRun && chosen.model.playground_supported && sourceState?.error && <div role="alert" className="playground-notice">
          <p>{sourceState.error}</p>
          <button type="button" className="secondary" onClick={() => setObservationRetry(n => n + 1)}>입력 다시 조회</button>{" "}
          <button type="button" className="secondary" onClick={() => {
            if(datasetSourceKey) onClearDatasetObservation(); else if(observationSource) onClearObservation(); else onClearExperiment?.();
            setPickerOpen(true);
          }}>다른 입력 선택</button>
          {datasetSourceKey && selectedDatasetId && onPrepareData && <button type="button" className="ghost" onClick={()=>onPrepareData(selectedDatasetId,chosen.model.id)}>데이터 준비 →</button>}
        </div>}
        <div className="playground-flow" data-source={sourceKey ? "" : undefined}>
        {canRun && chosen.model.playground_supported && usesRecords && <div className="playground-records"><RecordPlayground
          context={{ model: chosen.model, endpoint, canInfer, canRun, canCancel, onRecheckEndpoint: () => setServingCheck(value => value + 1), onBusyChange: setExperimentBusy }}
          disabled={experimentBusy} onState={rememberRecords} onLatestRun={setLastRun} onOpenInput={input => { chooseInput(input); setFullInput(true); setInputOpened(true); }} /></div>}
        {canRun && predictsValue && recordState === "none" && <div className="playground-notice" role="status">
          <p>시간별 날짜·날씨의 분석 결과가 있으면 하루 단위로 예측을 표시합니다.</p>
          <button type="button" className="secondary" onClick={() => onAnalyze(chosen.model.id)}>데이터 분석 <ArrowRight size={14} aria-hidden="true" /></button></div>}
        {canRun && chosen.model.playground_supported && Workbench && (!sourceKey || sourceState?.value) && recordState !== "searching" &&
        <details className="playground-full-input" data-plain={recordState === "none" || undefined} open={recordState === "none" || fullInput || Boolean(sourceKey)}
          onToggle={event => { if (event.target !== event.currentTarget) return;
            setFullInput(event.currentTarget.open); if (event.currentTarget.open) setInputOpened(true); }}>
        <summary>전체 입력 <small>{chosen.model.features.length}개 특성</small></summary>
        {(recordState === "none" || inputOpened || sourceKey) && <Workbench
          key={chosen.model.id} model={chosen.model}
          canRun={canRun} canCancel={canCancel} canInfer={canInfer} endpoint={endpoint}
          onRecheckEndpoint={() => setServingCheck(value => value + 1)}
          selection={sourceState?.value ? { id: sourceKey!, input: sourceState.value, mode: "reference" } :
            { id: chosen.model.id + ":" + (ownChoice?.revision ?? 0), input: ownChoice?.input, mode: ownChoice?.mode ?? "reference" }}
          sourcePicker={(busy, inputLabel, sourceKind) => <div className="pg-source-control pg-source-modes" role="group" aria-label="입력 방식">
            {exampleValues(chosen.model) && <button type="button" className="secondary pg-mode-choice" disabled={busy}
              title="특성별 학습 중앙값" aria-pressed={sourceKind === "reference"} onClick={()=>{if(sourceKind !== "reference") chooseInput(null,"reference");}}>학습 기준</button>}
            <Dialog.Root open={pickerOpen && !busy} onOpenChange={open => setPickerOpen(open)}>
              <Dialog.Trigger className="secondary pg-mode-choice pg-source-trigger" disabled={busy} type="button" aria-pressed={sourceKind === "observation"}
                onClick={()=>setPickerMode(datasets.length ? "dataset" : "observations")} aria-label={"관측값 선택 · " + inputLabel}>
                <Database size={16} aria-hidden="true" /><span>관측값</span><ChevronDown size={14} aria-hidden="true" />
              </Dialog.Trigger>
              <Dialog.Portal>
                <Dialog.Backdrop className="pg-picker-backdrop" />
                <Dialog.Popup className="pg-picker-dialog">
                  <div className="pg-picker-heading"><div><Dialog.Title>관측값 선택</Dialog.Title>
                    <Dialog.Description>데이터 · 분석 결과 · 이전 실험</Dialog.Description></div>
                    <Dialog.Close className="ghost pg-picker-close" aria-label="입력 선택 닫기"><X size={20} aria-hidden="true" /></Dialog.Close>
                  </div>
                  <PlaygroundSourcePicker model={chosen.model} datasets={datasets} selectedDatasetId={selectedDatasetId} initialMode={pickerMode}
                    hasMoreDatasets={hasMoreDatasets} onLoadMoreDatasets={onLoadMoreDatasets}
                    onSelectInput={value => chooseInput(value)}
                    onDirect={mode => chooseInput(null, mode)} onOpenData={onOpenData}
                    onPrepareData={onPrepareData ? id => onPrepareData(id, chosen.model.id) : undefined} />
                </Dialog.Popup>
              </Dialog.Portal>
            </Dialog.Root>
            {Workbench === ModelLabPlayground && <button type="button" className="secondary pg-mode-choice" disabled={busy}
              aria-pressed={sourceKind === "manual"} onClick={()=>{if(sourceKind !== "manual") chooseInput(null,"empty");}}><PencilLine size={15} aria-hidden="true"/>직접 입력</button>}
          </div>}
          onSelectInput={chooseInput}
          onActiveOrigin={rememberOrigin}
          onLatestRun={setLastRun} onBusyChange={setExperimentBusy} onBackToAnalysis={onBackToResult}
          onAnalyze={datasetId => onAnalyze(chosen.model.id, datasetId ?? selectedDatasetId)} />}</details>}
        </div>
        {guide?.input.steps && <details className="guide-reference"><summary>주제의 기본 데이터 준비 예시</summary>
          <PreparationSteps steps={guide.input.steps} />
          <button type="button" className="ghost" onClick={onOpenData}>데이터 탐색 <ArrowRight size={14} aria-hidden="true" /></button>
        </details>}
        <div id="model-api-usage">
        <ModelApiUsage key={"api:" + chosen.model.id} model={chosen.model} endpoint={endpoint} endpointError={current?.error ?? ""}
          onRecheckEndpoint={() => setServingCheck(value => value + 1)}
          datasetId={(() => {
            const input=sourceState?.value ?? ownChoice?.input;
            return input ? "datasetId" in input ? input.datasetId : "scoreReference" in input ? input.scoreReference.dataset_id : undefined : undefined;
          })()}
          lastRun={lastRun?.modelRevisionId === chosen.model.id ? lastRun : undefined} />
        </div>
      </>}
    </section>
    {!chosen && !startingTopic && guide && <details className="experience-meta" open>
      <summary>주제 안내</summary>
      <h3>활용</h3>
      <ul className="experience-guide-list">{guide.uses.map(item =>
        <li key={item.title}><strong>{item.title}</strong><p>{item.text}</p></li>)}</ul>
      <h3>입력 준비</h3>
      <p>{guide.input.summary}</p>
      {guide.input.steps && <PreparationSteps steps={guide.input.steps} />}
      {guide.analysisExample && <><h3>데이터 분석</h3><p>{guide.analysisExample}</p></>}
      <button type="button" className="secondary" onClick={onOpenData}>데이터 탐색 →</button>
    </details>}
  </div>;
}
