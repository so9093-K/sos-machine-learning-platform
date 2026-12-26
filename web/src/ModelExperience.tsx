import { useEffect, useState } from "react";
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
import type { ModelOffering, ModelOfferingPage, ModelRevision, ScoringObservations, ScoringResult, ServingEndpoint } from "./types";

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
  observationSource, onClearObservation, onBackToResult }: {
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
}) {
  const topic = catalog.items?.find(item => item.id === topicId) ?? null;
  const trail = topicId ? topicTree(catalog.tree, topicId) : null;
  const topicGuide = topicId ? topicGuides[topicId] : undefined;
  const title = topicGuide?.title ?? topic?.name ?? "Playground";
  const topicReady = !topicId || Boolean(topic);
  const [offered, setOffered] = useState<ModelOffering[] | null>(null);
  const [offeredError, setOfferedError] = useState("");
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [requestCursor, setRequestCursor] = useState<string | null>(null);
  const [loadingModels, setLoadingModels] = useState(true);
  const [retry, setRetry] = useState(0);
  // 단일 입력 예시는 Playground에서 실제로 계산한 마지막 입력을 그대로 재현한다.
  const [lastRun, setLastRun] = useState<PlaygroundRun | null>(null);
  useEffect(() => {
    let active = true;
    setOfferedError("");
    setLoadingModels(true);
    void request<ModelOfferingPage>("/api/ml/offered-models?limit=50" +
      (requestCursor ? "&cursor=" + encodeURIComponent(requestCursor) : ""))
      .then(page => { if (active) {
        setOffered(previous => requestCursor
          ? [...new Map([...(previous ?? []), ...page.items].map(item => [item.model.id, item])).values()]
          : page.items);
        setNextCursor(page.next_cursor ?? null);
      } })
      .catch(cause => { if (active) setOfferedError(formatError(cause)); })
      .finally(() => { if (active) setLoadingModels(false); });
    return () => { active = false; };
  }, [retry, requestCursor]);
  const models = topicReady && offered
    ? offered.filter(item => !topic || isTopicCompatible(item.model, topic)) : [];
  // 지정한 모델이 첫 목록 페이지에 없으면 그 판본을 직접 확인한다. 다른 모델로 대체하지 않는다.
  const listed = preferredModelId ? models.find(item => item.model.id === preferredModelId) ?? null : null;
  const lookupId = preferredModelId && topicReady && !listed ? preferredModelId : null;
  const [direct, setDirect] = useState<{ id: string; model: ModelRevision | null; error: string } | null>(null);
  useEffect(() => {
    if (!lookupId) return;
    let active = true;
    setDirect(null);
    void request<ModelRevision>(`/api/ml/models/${encodeURIComponent(lookupId)}`)
      .then(model => { if (active) setDirect({ id: lookupId, model, error: "" }); })
      .catch(cause => { if (active) setDirect({ id: lookupId, model: null, error: formatError(cause) }); });
    return () => { active = false; };
  }, [lookupId]);
  const directOffering = useModelOffering(lookupId);
  const selection = ((): Selection => {
    if (!preferredModelId) return models[0]
      ? { state: "ready", choice: { model: models[0].model, description: models[0].description, offered: true } }
      : { state: "none" };
    if (listed) return { state: "ready", choice: { model: listed.model, description: listed.description, offered: true } };
    if (!lookupId || direct?.id !== lookupId) return { state: "loading" };
    if (direct.error || !direct.model) return { state: "blocked", reason: `선택한 모델을 열 수 없습니다. ${direct.error}` };
    if (topic && !isTopicCompatible(direct.model, topic)) return { state: "blocked",
      reason: `선택한 모델은 ${title}의 입력 조건(Feature)이나 출력 형식(이상 점수)과 맞지 않습니다. 모델 상세에서 입력 조건을 확인하세요.` };
    const state = directOffering.offering;
    if (directOffering.error && !state) return { state: "blocked",
      reason: `선택한 모델의 제공 상태를 확인하지 못했습니다. ${directOffering.error}` };
    if (!state) return { state: "loading" };
    if (!canApplyModel(direct.model, state, isAdministrator)) return { state: "blocked",
      reason: !modelAvailableForNewWork(direct.model)
        ? "선택한 모델은 보관됐거나 삭제 중이라 새 계산에 사용할 수 없습니다."
        : "선택한 모델은 제공이 중단됐습니다. 이미 만든 결과는 확인할 수 있지만 새 적용은 할 수 없습니다." };
    return { state: "ready", choice: { model: direct.model, description: state.description ?? "", offered: state.offered } };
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
  const chosenOffering = useModelOffering(chosen?.model.id ?? null);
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
    {topicGuide && <p className="guide-lead">{topicGuide.summary}</p>}
    <section className="guide-section playground-try" aria-label="Playground">
      {(topicError || offeredError) && <div role="alert" className="guide-state">
        <p>모델을 불러오지 못했습니다. {topicError || offeredError}</p>
        <button type="button" className="secondary" onClick={() => { if (topicError) catalog.reload(); setRetry(value => value + 1); }}>
          다시 조회</button></div>}
      {!topicError && !offeredError && (offered === null || !topicReady) &&
        <p role="status" className="muted">사용할 수 있는 모델을 확인하는 중입니다.</p>}
      {selection.state === "loading" && preferredModelId && topicReady &&
        <p role="status" className="muted">선택한 모델을 확인하는 중입니다.</p>}
      {selection.state === "blocked" && <div className="playground-notice" role="alert">
        <strong>선택한 모델을 사용할 수 없습니다</strong>
        <p>{selection.reason}</p>
        {models.length > 0 && <button type="button" className="secondary" onClick={() => onSelectModel("")}>
          제공 모델 중에서 다시 선택</button>}
      </div>}
      {selection.state === "none" && offered !== null && topicReady && <div className="playground-notice">
        <p className="muted">
        {nextCursor ? "현재 목록에 사용할 모델이 없습니다. 다음 제공 모델을 조회할 수 있습니다."
          : topicId ? `${title}용 제공 모델이 없습니다.` : "현재 제공된 모델이 없습니다."}</p>
        {!nextCursor && <button type="button" className="secondary" disabled={loadingModels}
          onClick={() => { setRequestCursor(null); setRetry(value => value + 1); }}>제공 모델 다시 조회</button>}
      </div>}
      {nextCursor && <button type="button" className="secondary" disabled={loadingModels}
        onClick={() => {
          if (requestCursor === nextCursor) setRetry(value => value + 1);
          else setRequestCursor(nextCursor);
        }}>{loadingModels ? "모델 조회 중…" : "다음 제공 모델 조회"}</button>}
      {chosen && <>
        <div className="playground-model experience-model">
          <span className="eyebrow">사용 모델</span>
          {matchedTopic && !topicId && <strong>{matchedTopic.name}</strong>}
          {models.length > 1 || (models.length > 0 && !listed && preferredModelId)
            ? <select aria-label="사용할 모델" value={chosen.model.id} onChange={event => onSelectModel(event.target.value)}>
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
          <p className="muted model-offering-description">{chosen.description || "아직 작성된 제공 설명이 없습니다."}</p>
          {!chosen.offered && <p className="hint">일반 사용자에게 제공되지 않은 모델 버전입니다. {isAdministrator
            ? "관리자 권한으로 적용합니다." : "소유자 권한으로 적용합니다."}</p>}
        </div>
        {!canRun && <div className="playground-notice" role="status">
          <p>조회 전용 계정입니다. 제공 설명·공개 평가 및 API 사용 방법을 확인할 수 있습니다.</p>
        </div>}
        {canRun && observationSource && !sourceState && <p role="status">선택한 관측값을 불러오는 중입니다.</p>}
        {canRun && sourceState?.error && <div role="alert" className="playground-notice">
          <p>{sourceState.error}</p>
          <button type="button" className="secondary" onClick={() => setObservationRetry(n => n + 1)}>관측값 다시 조회</button>{" "}
          <button type="button" className="secondary" onClick={onClearObservation}>직접 입력으로 시작</button>
        </div>}
        {canRun && (!observationSource || sourceState?.value) && <ModelLabPlayground
          key={sourceKey ?? chosen.model.id} model={chosen.model}
          canRun={canRun} canCancel={canCancel} onLatestRun={setLastRun}
          observationInput={sourceState?.value}
          onBackToAnalysis={sourceId ? () => onBackToResult(sourceId) : undefined}
          onAnalyze={() => onAnalyze(chosen.model.id)} />}
        {evidence.length > 0 && <details className="panel playground-details published-evidence-summary">
          <summary>공개 기준 평가 · {evidence.length}건</summary>
          <PublishedEvaluations items={evidence} />
        </details>}
        <ModelApiUsage key={chosen.model.id} model={chosen.model} endpoint={endpoint} endpointError={current?.error ?? ""}
          onRecheckEndpoint={() => setServingCheck(value => value + 1)} canInfer={canInfer}
          lastRun={lastRun?.modelRevisionId === chosen.model.id ? lastRun : undefined} />
      </>}
    </section>
    {guide && <details className="panel playground-details">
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
