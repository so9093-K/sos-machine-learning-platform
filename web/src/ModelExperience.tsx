import { useEffect, useState } from "react";
import { PlaygroundSourcePicker } from "./PlaygroundSourcePicker";
import { useOfferedModels } from "./useOfferedModels";
import { useModelRevision } from "./ModelInputPreparation";
import { formatError, request } from "./api";
import { PublishedEvaluations } from "./PublishedEvaluations";
import { ModelLabPlayground, observationInputForPlayground, type ObservationExperiment, type PlaygroundRun } from "./ModelLabPlayground";
import { ModelApiUsage, servesModel } from "./ModelApiUsage";
import { canApplyModel, modelAvailableForNewWork, useModelOffering } from "./ModelOffering";
import { isTopicCompatible } from "./ModelLabTaxonomy";
import { topicGuides, topicTree, TaxonomyTrail, type useTopicCatalog,
  type TaxonomyLinks } from "./ModelLabGuide";
import { algorithmLabel, formatRecordedAt, modelVersionLabel } from "./display-format";
import type { MLResourceKind } from "./PlatformNavigation";
import type { Dataset, ModelRevision, ScoringObservations, ScoringResult, ServingEndpoint } from "./types";

type Choice = { model: ModelRevision; description: string; offered: boolean };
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

/** Model Revision을 직접 체험하는 작업 공간. 주제는 호환 모델을 찾는 선택적 문맥이다.
 * 데이터 전체 분석은 별도의 Scoring 작업에서 이어지며 정답이나 Dataset 등록을 요구하지 않는다.
 */
export function ModelExperience({ topicId, preferredModelId, onSelectModel, isAdministrator,
  canRun, canCancel, canInfer, onOpenResource, links, catalog, onAnalyze, onOpenCatalog, onOpenData,
  observationSource, onClearObservation, onBackToResult, datasets, selectedDatasetId, hasMoreDatasets,
  onLoadMoreDatasets, onSelectScoredRow, onPrepareData }: {
  topicId?: string;
  preferredModelId?: string;
  onSelectModel: (id: string) => void;
  isAdministrator: boolean;
  canRun: boolean; canCancel: boolean; canInfer: boolean;
  onOpenResource: (kind: MLResourceKind, id: string) => void;
  links: TaxonomyLinks;
  catalog: ReturnType<typeof useTopicCatalog>;
  onAnalyze: (modelId: string) => void;
  onOpenCatalog: () => void;
  onOpenData: () => void;
  observationSource?: { resultId: string; rowIndex: number };
  onClearObservation: () => void;
  onBackToResult: (id: string) => void;
  datasets: readonly Dataset[];
  selectedDatasetId?: string;
  hasMoreDatasets: boolean;
  onLoadMoreDatasets: () => Promise<void>;
  onSelectScoredRow: (modelId: string, resultId: string, rowIndex: number, datasetId: string) => void;
  onPrepareData?: (datasetId: string, modelId: string) => void;
}) {
  const topic = catalog.items?.find(item => item.id === topicId) ?? null;
  const trail = topicId ? topicTree(catalog.tree, topicId) : null;
  const topicGuide = topicId ? topicGuides[topicId] : undefined;
  const title = topic?.name ?? "Playground";
  const topicReady = !topicId || Boolean(topic);
  const catalogModels = useOfferedModels();
  const { items: offered, error: offeredError, nextCursor, loading: loadingModels } = catalogModels;
  const [lastRun, setLastRun] = useState<PlaygroundRun | null>(null);
  const models = topicReady && offered
    ? offered.filter(item => !topic || isTopicCompatible(item.model, topic)) : [];
  const selectionId = preferredModelId || (topicReady && models.length === 1 ? models[0].model.id : "");
  const listed = selectionId ? models.find(item => item.model.id === selectionId) ?? null : null;
  const revision = useModelRevision(selectionId || undefined);
  const chosenOffering = useModelOffering(selectionId || null);
  const selection = ((): Selection => {
    if (!selectionId) return { state: "none" };
    if (revision.error || chosenOffering.error) return { state: "blocked", reason: revision.error || chosenOffering.error };
    if (!revision.model || !chosenOffering.offering || (topicId && !topicReady)) return { state: "loading" };
    const model = revision.model, state = chosenOffering.offering;
    if (topic && !isTopicCompatible(model, topic)) return { state: "blocked", reason: "선택한 주제의 입출력 조건과 모델이 일치하지 않습니다." };
    if (!canApplyModel(state)) return { state: "blocked", reason:
      !modelAvailableForNewWork(model) ? "보관되었거나 삭제 중인 모델입니다." : "현재 제공되지 않는 모델입니다." };
    return { state: "ready", choice: { model, description: state.description ?? listed?.description ?? "", offered: state.offered } };
  })();
  const chosen = selection.state === "ready" ? selection.choice : null;
  const matchedTopic = topic ?? (chosen && catalog.items?.find(item => isTopicCompatible(chosen.model, item)));
  const guide = topicGuide ?? (matchedTopic ? topicGuides[matchedTopic.id] : undefined);
  const topicError = topicId ? catalog.error : "";
  // 선택한 판본의 온라인 API. 준비 중이면 준비될 때까지 다시 확인하고, 없거나 확인하지 못하면
  // 사용자가 다시 확인할 수 있다.
  const [serving, setServing] = useState<{ modelId: string; endpoint: ServingEndpoint | null; error: string } | null>(null);
  const [servingCheck, setServingCheck] = useState(0);
  const chosenId = chosen?.model.id ?? "";
  const [inputChoice, setInputChoice] = useState<{
    modelId: string; input: ObservationExperiment | null; mode: "empty" | "reference"; revision: number
  } | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [experimentBusy, setExperimentBusy] = useState(false);
  const ownChoice = inputChoice?.modelId === chosenId ? inputChoice : null;
  useEffect(() => {
    setInputChoice(null); setPickerOpen(false); setExperimentBusy(false);
  }, [chosenId]);
  // 같은 모델로 다른 저장 결과를 직접 열었을 때 이전 편집 내용을 가져오지 않는다.
  useEffect(() => { if (observationSource) { setPickerOpen(false); setInputChoice(null); } },
    [observationSource?.resultId, observationSource?.rowIndex]);
  function chooseInput(input: ObservationExperiment | null, mode: "empty" | "reference" = "empty") {
    setInputChoice(previous => ({ modelId: chosenId, input, mode, revision: (previous?.revision ?? 0) + 1 }));
    setPickerOpen(false); setLastRun(null);
    if (!preferredModelId) onSelectModel(chosenId);
    else onClearObservation();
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
    ? `${chosenId}:${sourceId}:${sourceRow}` : null;
  const [observation, setObservation] = useState<{ key: string; value: ObservationExperiment | null; error: string } | null>(null);
  const [observationRetry, setObservationRetry] = useState(0);
  useEffect(() => { setLastRun(null); }, [chosenId, sourceKey]);
  useEffect(() => {
    if (!canRun || !sourceKey || !sourceId || sourceRow === undefined || !chosen) return;
    const model = chosen.model;
    let active = true;
    setObservation(null);
    const path = "/api/ml/scoring/results/" + encodeURIComponent(sourceId);
    void request<ScoringResult>(path).then(async result => {
      if (result.id !== sourceId || result.model_revision_id !== model.id)
        throw new Error("관측값과 선택한 모델 판본이 일치하지 않습니다.");
      const rows = await request<ScoringObservations>(path + "/observations?row_index=" + sourceRow + "&limit=1");
      const row = rows.items.find(item => item.row_index === sourceRow);
      if (rows.result_id !== sourceId || !row || !Number.isFinite(row.anomaly_score))
        throw new Error("선택한 관측값을 확인하지 못했습니다.");
      const prepared = observationInputForPlayground(model, row.features);
      if (!prepared.fields) throw new Error("직접 실험에 사용할 수 없는 입력값이 있습니다.");
      if (active) setObservation({ key: sourceKey, error: "", value: {
        id: sourceKey, modelRevisionId: model.id, scoringResultId: sourceId, rowIndex: sourceRow,
        originalScore: row.anomaly_score, fields: prepared.fields,
      } });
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
  const evidence = chosenOffering.offering?.published_evaluations ?? [];
  if (topicId && catalog.items && !topic) return <section className="panel">
    <h2>알 수 없는 분석 주제</h2>
    <p className="muted">요청한 분석 주제를 찾을 수 없습니다. 모델 탐색에서 다시 선택하세요.</p>
  </section>;
  return <div className="playground-page model-experience">
    <div className="experience-context">
      <button type="button" className="ghost" onClick={onOpenCatalog}>← 모델 탐색</button>
      {trail && <TaxonomyTrail learningType={trail.learningType} task={trail.task} topic={topicId} links={links} />}
    </div>

    <section className="guide-section playground-try" aria-label="Playground">
      {(topicError || offeredError) && <div role="alert" className="guide-state">
        <p>모델을 불러오지 못했습니다. {topicError || offeredError}</p>
        <button type="button" className="secondary" onClick={() => { if (topicError) catalog.reload(); void catalogModels.refresh(); }}>
          다시 조회</button></div>}
      {!topicError && !offeredError && (offered === null || !topicReady) &&
        <p role="status" className="muted">사용할 수 있는 모델을 확인하는 중입니다.</p>}
      {selection.state === "loading" && selectionId && topicReady &&
        <p role="status" className="muted">선택한 모델을 확인하는 중입니다.</p>}
      {selection.state === "blocked" && <div className="playground-notice" role="alert">
        <strong>선택한 모델을 사용할 수 없습니다</strong>
        <p>{selection.reason}</p>
        <button className="secondary" onClick={() => { revision.retry(); chosenOffering.reload(); }}>다시 확인</button>
        {models.length > 0 && <button type="button" className="secondary" onClick={() => onSelectModel("")}>
          제공 모델 중에서 다시 선택</button>}
      </div>}
      {selection.state === "none" && offered !== null && topicReady && <div className="playground-notice">
        {models.length > 0 ? <label>체험할 모델
          <select value="" onChange={event => onSelectModel(event.target.value)}>
            <option value="">모델 선택</option>
            {models.map(item => <option key={item.model.id} value={item.model.id}>
              {catalog.items?.find(candidate => isTopicCompatible(item.model, candidate))?.name ?? algorithmLabel(item.model.algorithm)} · {modelVersionLabel(item.model)} · {formatRecordedAt(item.offered_at)}
            </option>)}
          </select></label> : <>
          <p>{nextCursor ? "현재 목록에 사용할 모델이 없습니다. 다음 제공 모델을 조회할 수 있습니다."
            : topicId ? `${title}용 제공 모델이 없습니다.` : "현재 제공된 모델이 없습니다."}</p>
          {!nextCursor && <button className="secondary" disabled={loadingModels} onClick={() => void catalogModels.refresh()}>제공 모델 다시 조회</button>}
        </>}
      </div>}
      {nextCursor && <button type="button" className="secondary"
        disabled={loadingModels || catalogModels.loadingMore} onClick={() => void catalogModels.loadMore()}>
        모델 추가 조회</button>}
      {chosen && <>
        <div className="playground-model experience-model">
          <span className="eyebrow">사용 모델</span>
          {matchedTopic && !topicId && <strong>{matchedTopic.name}</strong>}
          {models.length > 1 || (models.length > 0 && !listed && preferredModelId)
            ? <select aria-label="사용할 모델" value={chosen.model.id} disabled={experimentBusy} onChange={event => onSelectModel(event.target.value)}>
              {!models.some(item => item.model.id === chosen.model.id) && <option value={chosen.model.id}>
                {algorithmLabel(chosen.model.algorithm)} · {modelVersionLabel(chosen.model)} · 선택한 모델</option>}
              {models.map(item => <option key={item.model.id} value={item.model.id}>
                {catalog.items?.find(candidate => isTopicCompatible(item.model, candidate))?.name ?? algorithmLabel(item.model.algorithm)} · {modelVersionLabel(item.model)} · {formatRecordedAt(item.offered_at)}</option>)}
            </select>
            : <strong>{algorithmLabel(chosen.model.algorithm)} · {modelVersionLabel(chosen.model)}</strong>}
          {endpoint && <span className={onlineReady ? "chip chip-ready" : "chip"}>
            {onlineReady ? "온라인 API 사용 가능" : "온라인 API 준비 중"}</span>}
          <button type="button" className="ghost" onClick={() => onOpenResource("model", chosen.model.id)}>모델 상세 →</button>
          {canRun && <button type="button" className="secondary" onClick={() => onAnalyze(chosen.model.id)}>데이터 분석 →</button>}
          {!chosen.offered && <span className="chip">{isAdministrator ? "관리자" : "소유자"} 권한</span>}
        </div>
        {!canRun && <div className="playground-notice" role="status">
          <p>조회 전용 계정입니다. 제공 설명·공개 평가 및 API 사용 방법을 확인할 수 있습니다.</p>
        </div>}
        {canRun && !chosen.model.playground_supported && <p role="status">이 출력 유형의 체험 화면은 아직 제공되지 않습니다.</p>}
        {canRun && chosen.model.playground_supported && observationSource && !sourceState && <p role="status">선택한 관측값을 불러오는 중입니다.</p>}
        {canRun && chosen.model.playground_supported && sourceState?.error && <div role="alert" className="playground-notice">
          <p>{sourceState.error}</p>
          <button type="button" className="secondary" onClick={() => setObservationRetry(n => n + 1)}>관측값 다시 조회</button>{" "}
          <button type="button" className="secondary" onClick={() => { onClearObservation(); setPickerOpen(true); }}>다른 입력 선택</button>
        </div>}
        {canRun && chosen.model.playground_supported && (sourceState?.value || ownChoice) && <div className="experience-input-toolbar">
          <button className="secondary" disabled={experimentBusy} onClick={() => setPickerOpen(value => !value)}
            aria-expanded={pickerOpen}>{pickerOpen ? "입력 선택 닫기" : "다른 입력 선택"}</button>

        </div>}
        {canRun && chosen.model.playground_supported && (pickerOpen || (!observationSource && !ownChoice)) && <PlaygroundSourcePicker key={"source:" + chosen.model.id}
          model={chosen.model} datasets={datasets} selectedDatasetId={selectedDatasetId}
          hasMoreDatasets={hasMoreDatasets} onLoadMoreDatasets={onLoadMoreDatasets}
          onSelectScoredRow={(resultId, rowIndex, datasetId) => { setPickerOpen(false); onSelectScoredRow(chosen.model.id, resultId, rowIndex, datasetId); }}
          onSelectInput={value => chooseInput(value)}
          onDirect={mode => chooseInput(null, mode)} onOpenData={onOpenData}
          onPrepareData={onPrepareData ? id => onPrepareData(id, chosen.model.id) : undefined} />}
        {canRun && chosen.model.playground_supported && (sourceState?.value || ownChoice) && <ModelLabPlayground
          key={sourceState?.value ? sourceKey! : chosen.model.id + ":" + ownChoice?.revision}
          model={chosen.model} topicId={matchedTopic?.id} initialMode={ownChoice?.mode ?? "reference"}
          canRun={canRun} canCancel={canCancel} onLatestRun={setLastRun}
          observationInput={sourceState?.value ?? ownChoice?.input}
          onBusyChange={setExperimentBusy}
          onBackToAnalysis={sourceId ? () => onBackToResult(sourceId) : undefined}
          onAnalyze={() => onAnalyze(chosen.model.id)} />}
        <details className="experience-meta" open={!canRun ? true : undefined}>
          <summary>모델 정보 및 활용 방법</summary>
          <div className="experience-meta-body">
            <p className="model-offering-description">{chosen.description || "공급자가 작성한 모델 설명이 없습니다."}</p>
            {guide && <>
              <p>{guide.summary}</p>
              <ul className="experience-guide-list">{guide.uses.map(item =>
                <li key={item.title}><strong>{item.title}</strong><p>{item.text}</p></li>)}</ul>
              <p>{guide.input.summary}</p>
              {guide.input.steps && <details><summary>입력 데이터 준비 방법</summary>
                <ul className="experience-guide-list">{guide.input.steps.map(item =>
                  <li key={item.title}><strong>{item.title}</strong><p>{item.text}</p></li>)}</ul>
              </details>}
              {guide.publicData && <p>{guide.publicData}</p>}
              <button type="button" className="ghost" onClick={onOpenData}>데이터 탐색 →</button>
            </>}
            {evidence.length > 0 && <details>
              <summary>공개 기준 평가 · {evidence.length}건</summary>
              <PublishedEvaluations items={evidence} />
            </details>}
            <button type="button" className="ghost" onClick={() => onOpenResource("model", chosen.model.id)}>모델 상세 및 생성 근거 →</button>
          </div>
        </details>
        <ModelApiUsage key={"api:" + chosen.model.id} model={chosen.model} endpoint={endpoint} endpointError={current?.error ?? ""}
          onRecheckEndpoint={() => setServingCheck(value => value + 1)} canInfer={canInfer}
          lastRun={lastRun?.modelRevisionId === chosen.model.id ? lastRun : undefined} />
      </>}
    </section>
    {!chosen && guide && <details className="experience-meta" open>
      <summary>활용 및 입력 데이터 안내</summary>
      <ul className="experience-guide-list">{guide.uses.map(item =>
        <li key={item.title}><strong>{item.title}</strong><p>{item.text}</p></li>)}</ul>
      <p>{guide.input.summary}</p>
      {guide.input.steps && <ul className="experience-guide-list">{guide.input.steps.map(item =>
        <li key={item.title}><strong>{item.title}</strong><p>{item.text}</p></li>)}</ul>}
      {guide.publicData && <p>{guide.publicData}</p>}
      <button type="button" className="secondary" onClick={onOpenData}>데이터 탐색 →</button>
    </details>}
  </div>;
}
