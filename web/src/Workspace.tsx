import "./data-workbench.css";
import { useCallback, useEffect, useRef, useState } from "react";
import { needsTimeOrder } from "./feature-utils";
import { useFeatureEditor } from "./useFeatureEditor";
import { FeaturePanel, ObservationIdPreparation } from "./FeaturePanel";
import { useIcebergConnector } from "./useIcebergConnector";
import { request, jsonPost, submitJob, describeError, type ErrorNotice } from "./api";
import { ErrorNotice as ErrorNoticeView } from "./ErrorNotice";
import { DelimitedImport } from "./DelimitedImport";
import { JobsPanel } from "./JobsPanel";
import { StoragePanel } from "./StoragePanel";
import { ServingOperations } from "./ServingOperations";
import { AuditPanel } from "./AuditPanel";
import { DiscoveryPanel } from "./DiscoveryPanel";
import { UnderstandingPanel } from "./UnderstandingPanel";
import type { Dataset, Job, Identity, ExplorationRequest, ModelRevision } from "./types";
import { WorkspaceTabs, type DatasetTab } from "./WorkspaceTabs";
import { nextNavigationContext, useWorkspaceNavigation, type WorkspaceTab } from "./PlatformNavigation";
import { PlatformOverview } from "./PlatformOverview";
import { PlatformShell } from "./PlatformShell";
import { ActivityWorkspace } from "./ActivityWorkspace";
import { ModelExperience } from "./ModelExperience";
import { AnalysisTaskPage, LearningTypePage, learningTypeGuides, taskGuides,
  topicGuides, useTopicCatalog, type TaxonomyLinks } from "./ModelLabGuide";
import { DataSourceBar } from "./DataSourceBar";
import { ModelCatalog } from "./ModelCatalog";
import { isTopicCompatible } from "./ModelLabTaxonomy";
import { MLResourceDetail, ScoringWorkspace, DecisionWorkspace } from "./MLResourcePages";
import { draftForDataset, type ExplorationDraft } from "./ExplorationDraft";
import { useDatasetOverview } from "./useDatasetOverview";
import { useDatasetInspection } from "./useDatasetInspection";
import { useDatasetCatalog, useRequestedDataset } from "./useDatasetCatalog";
import { useDataJobs } from "./useDataJobs";
import { UploadProgressStatus, useDatasetUpload } from "./DatasetUpload";
import { DatasetPreviewPanel, useDatasetQuery } from "./DatasetPreviewTab";
import { ProfileStatistics, useProfileSelection } from "./ProfileStatistics";
import { ModelInputBanner, ModelInputPreparation, schemaColumns, useModelRevision } from "./ModelInputPreparation";

type Tab = WorkspaceTab;
const DATA_TABS: Tab[] = ["understanding", "preview", "profile", "preparation"];

/** 화면 이동(URL)·공유 Dataset 목록·전역 안내를 소유하고 업무 화면을 조합한다.
 *
 *  화면 안에서만 쓰는 편집·조회 상태는 각 화면 컴포넌트가 가진다. 데이터 영역의 조회 조건과
 *  탐색 초안은 탭을 오가도 유지해야 하므로 여기서 Dataset 단위로 보관한다.
 */
export function Workspace({ actor, onSignOut, brandName, brandReady, brandLoadError,
  onBrandChange, onBrandRetry }: {
  actor: Identity;
  onSignOut: () => void;
  brandName: string;
  brandReady: boolean;
  brandLoadError: string;
  onBrandChange: (name: string) => void;
  onBrandRetry: () => void;
}) {
  // 표시 제어도 서버 /auth/me의 실제 capability 집합을 사용한다.
  // 역할→권한 매핑의 정본은 Python security.GRANTS다.
  const canWrite = actor.capabilities.includes("dataset.create");
  const canRun = actor.capabilities.includes("job.create");
  const canCancel = actor.capabilities.includes("job.cancel");
  const canInspectStorage = actor.capabilities.includes("storage.inspect");
  const canViewAudit = actor.capabilities.includes("audit.read");
  const canConfigure = actor.capabilities.includes("instance.configure");
  const { tab, resource, context, navigate: setTab, navigateWithContext,
    selectContext, openResource } = useWorkspaceNavigation();
  const isDataArea = DATA_TABS.includes(tab);
  // 모델 적용에서 데이터 준비로 온 경우에만 데이터 화면과 작업 이력이 적용할 모델을 유지한다.
  const preparingModelId = isDataArea || tab === "jobs" ? context.modelId : undefined;
  const preparingModel = useModelRevision(preparingModelId);
  const catalog = useDatasetCatalog();
  const { datasets } = catalog;
  const [rememberedDataset, setSelected] = useState<string>(context.datasetId ?? "");
  const selected = isDataArea ? context.datasetId ?? "" : context.datasetId || rememberedDataset;
  const dataJobs = useDataJobs(tab === "jobs");
  const [reloadRevision, setReloadRevision] = useState(0);
  const selectionActive = isDataArea;
  const requested = useRequestedDataset(context.datasetId ?? "",
    datasets.some(item => item.id === context.datasetId), selectionActive,
    `${tab}:${reloadRevision}`, catalog.upsert);
  useEffect(() => {
    if (selectionActive) setSelected(context.datasetId ?? "");
  }, [selectionActive, tab, context.datasetId]);
  const taxonomyLinks: TaxonomyLinks = {
    onOpenLearningType: id => navigateWithContext("learning", { ...nextNavigationContext({ tab, resource, context }, "learning"), taxonomyId: id }),
    onOpenTask: id => navigateWithContext("task", { ...nextNavigationContext({ tab, resource, context }, "task"), taxonomyId: id }),
    onOpenTopic: topicId => openTopic(topicId),
  };
  /** 분류 트리·과제 화면에서 고른 주제를 연다. 데이터 문맥은 주제 화면 이동 규칙대로 잇는다. */
  function openTopic(topicId: string) {
    navigateWithContext("topic", { ...nextNavigationContext({ tab, resource, context }, "topic"), topicId });
  }
  const topicId = context.topicId;
  const topicCatalog = useTopicCatalog(actor.capabilities.includes("job.read"));
  // 모델 체험과 데이터 분석은 다른 목적이다. 주제 유무로 모델을 쓸 화면을 결정하지 않는다.
  function tryModel(model: ModelRevision) {
    navigateWithContext("playground", { modelId: model.id, datasetId: context.datasetId,
      topicId: topicCatalog.items?.find(topic => isTopicCompatible(model, topic))?.id });
  }
  function startScoring(modelId: string, datasetId = context.datasetId) {
    navigateWithContext("scoring", { modelId, datasetId });
  }
  /** 모델 입력 불일치를 데이터 준비에서 맞추도록 적용할 모델과 Dataset을 함께 넘긴다. */
  const [identityPreparationTarget,setIdentityPreparationTarget]=useState<string|null>(null);
  function prepareModelInput(datasetId: string, modelId: string, focus?: "observation") {
    setIdentityPreparationTarget(focus==="observation"?datasetId:null);
    setSelected(datasetId);
    navigateWithContext("preparation", { datasetId, modelId });
  }
  const [explorationDraft, setExplorationDraft] = useState<ExplorationDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setErrorNotice] = useState<ErrorNotice | null>(null);
  // 빈 값은 안내를 닫고, 그 외에는 API 오류의 메시지·안내·참조 정보를 나눠 보관한다.
  const setError = useCallback((cause: unknown) =>
    setErrorNotice(cause === "" || cause == null ? null : describeError(cause)), []);
  const [notice, setNotice] = useState("");
  const uploadRef = useRef<HTMLInputElement>(null);
  const feedbackRequests = useRef(0);
  // 늦은 목록 GET 오류가 다음 사용자 작업의 알림을 덮지 않도록 작업 세대를 고정한다.
  const feedbackRevision = useRef(0);
  const refreshedCompletedJobs = useRef(new Set<string>());
  const dataset = datasets.find(d => d.id === selected);
  const activeExplorationDraft = dataset
    ? draftForDataset(explorationDraft, dataset.id, dataset.version) : null;
  function changeExploration(request: ExplorationRequest) {
    if (!dataset) return;
    setExplorationDraft(current => ({
      datasetId: dataset.id,
      version: dataset.version,
      request,
      source: draftForDataset(current, dataset.id, dataset.version)?.source,
    }));
  }
  function selectExplorationCandidate(
    candidate: { request: ExplorationRequest; title: string; reason: string },
    sourceVersion: string, profileScope: "sample" | "full",
  ) {
    if (!dataset || dataset.version !== sourceVersion) {
      setError("탐색 후보의 데이터 버전과 현재 데이터셋이 다릅니다. 개요 새로고침 필요");
      return;
    }
    setExplorationDraft({
      datasetId: dataset.id,
      version: dataset.version,
      request: candidate.request,
      source: { title: candidate.title, reason: candidate.reason, profileScope },
    });
    setTab("profile");
    requestAnimationFrame(() => document.getElementById("sos-tab-profile")?.focus());
  }
  const { overview, overviewStatus, overviewError, retryOverview } =
    useDatasetOverview(isDataArea ? selected : "", reloadRevision);
  const { preview, profile, previewStatus, profileStatus, previewError, profileError } =
    useDatasetInspection(selected, reloadRevision, tab);
  const columnNames = preview ? Object.keys(preview.schema) : [];
  const editor = useFeatureEditor({
    datasetId: selected, revision: reloadRevision, preview, onError: setError, withFeedback,
  });
  const { steps, orderBy, transform, setColumn } = editor;
  const {
    existingTableName, changeExistingTableName, importTableName, setImportTableName,
    snapshots, snapshotId, setSnapshotId, snapshotsLoading,
    loadSnapshots, connectExisting, importIceberg,
  } = useIcebergConnector({
    selected, onError: setError, withFeedback,
    onConnected: showRegisteredDataset, onImported: showSubmittedJob,
  });
  const query = useDatasetQuery(selected, reloadRevision);
  const profileSelection = useProfileSelection(selected);
  const uploads = useDatasetUpload({
    canWrite, withFeedback,
    onRejected: message => { setNotice(""); setError(message); },
    onRegistered: data => showRegisteredDataset(data,
      "파일 등록이 완료됐습니다. 데이터 미리보기와 분석을 시작할 수 있습니다.",
      "파일은 정상 등록됐습니다. 데이터셋 목록 갱신 결과를 확인하지 못했지만 다시 등록할 필요는 없습니다."),
  });

  function chooseDataset(id: string, target: "understanding" | "preview" | "profile" | "preparation") {
    setSelected(id);
    navigateWithContext(target, { datasetId: id, modelId: preparingModelId });
  }
  function openDataJob(jobId: string, kind: "data" | "exploration" = "data") {
    navigateWithContext("jobs", { datasetId: selected, dataJobId: jobId, dataJobKind: kind,
      modelId: preparingModelId });
  }
  /** 서버 등록 성공을 목록 새로고침 실패 때문에 취소된 작업처럼 표시하지 않는다. */
  async function showRegisteredDataset(data: Dataset, success: string, stale: string) {
    catalog.upsert(data);
    // 데이터 준비에서 명시적으로 데이터를 등록했다면 Explorer로 강제 이동하지 않는다.
    setSelected(data.id);
    const target = tab === "preparation" ? "preparation" : "understanding";
    chooseDataset(data.id, target);
    const revision = feedbackRevision.current;
    // HTTP 201이 등록 완료의 정본이며 목록 GET 응답을 기다리지 않고 먼저 안내한다.
    setNotice(success);
    try {
      // 새 목록 GET이 이 요청을 대체해도 201 등록 성공 자체를 취소하지 않는다.
      await catalog.refresh();
    } catch {
      if (revision !== feedbackRevision.current) return;
      // 사용자가 닫았거나 다른 작업이 갱신한 알림은 오래된 GET 실패로 다시 표시하지 않는다.
      setNotice(current => current === success ? stale : current);
    }
  }
  /** HTTP 202 접수 이후의 목록 조회 실패는 Job 제출 실패가 아니다. */
  async function showSubmittedJob(job: Job, message: string) {
    openDataJob(job.id);
    try {
      await dataJobs.refreshJobs();
      setNotice(message);
    } catch {
      setError("");
      setNotice(`작업은 정상 접수됐습니다. 목록을 다시 확인하세요. 작업 ID: ${job.id}`);
    }
  }
  async function loadMoreDatasets() {
    await withFeedback(catalog.loadMore);
  }
  async function loadMoreDiscoveryJobs() {
    await withFeedback(dataJobs.loadOlderExplorations);
  }
  async function loadMoreJobs() {
    await withFeedback(dataJobs.loadOlderJobs);
  }
  // 탐색 초안은 Dataset 판본에 귀속한다. 다른 Dataset의 조건을 이어받지 않는다.
  useEffect(() => { setExplorationDraft(null); }, [selected]);
  useEffect(() => {
    if (!preview) return;
    const columns = Object.keys(preview.schema);
    setColumn(current => columns.includes(current) ? current : (columns[0] ?? ""));
  }, [preview]);
  useEffect(() => {
    // 첫 페이지에 없는 과거 성공 Job 때문에 무한히 GET을 반복하지 않는다.
    const unseen = dataJobs.jobs.filter(j => j.status === "Succeeded" && j.result?.dataset_id &&
      !refreshedCompletedJobs.current.has(j.id));
    unseen.forEach(j => refreshedCompletedJobs.current.add(j.id));
    if (unseen.some(j => !datasets.some(d => d.id === j.result?.dataset_id))) {
      // 백그라운드에서 누락된 Job 결과를 목록에 보강하는 best-effort 조회다.
      // 실패를 업로드·Job 제출 실패로 표현하지 않으며 다음 기회에 재조회한다.
      catalog.refresh().catch(() => {
        unseen.forEach(j => refreshedCompletedJobs.current.delete(j.id));
        setNotice(current => current || "일부 작업 결과 데이터 목록 갱신 실패 · 새로고침 필요");
      });
    }
  }, [dataJobs.jobs, datasets]);

  // 수동 작업 오류는 다음 화면까지 따라다니지 않는다.
  useEffect(() => { setError(""); }, [tab]);

  async function withFeedback(action: () => Promise<void>) {
    feedbackRequests.current += 1;
    feedbackRevision.current += 1;
    setBusy(true); setError(""); setNotice("");
    try { await action(); } catch (e) { setError(e); }
    finally {
      feedbackRequests.current -= 1;
      setBusy(feedbackRequests.current > 0);
    }
  }
  async function submit(kind: "profile" | "transform") {
    if (!selected) return;
    if (kind === "transform" && needsTimeOrder(steps) && !orderBy) {
      setError("Lag와 Rolling 변환에는 정렬 컬럼을 지정해야 합니다."); return;
    }
    await withFeedback(async () => {
      const job = await submitJob<Job>("/api/jobs",
        { dataset_id: selected, kind, ...(kind === "transform" ? { transform } : {}) });
      await showSubmittedJob(job, "작업을 접수했습니다. 실행 상태와 결과를 확인할 수 있습니다.");
    });
  }
  async function createObservationIds(column: string) {
    if (!selected || !canRun || busy || !column || columnNames.includes(column)) return;
    await withFeedback(async () => {
      const job = await submitJob<Job>("/api/jobs", {
        kind: "transform", dataset_id: selected, transform: {observation_id_column: column},
      });
      setIdentityPreparationTarget(null);
      await showSubmittedJob(job, "관측 ID 생성 작업을 접수했습니다.");
    });
  }
  async function openJobDataset(datasetId: string) {
    await withFeedback(async () => {
      // 완료 Job의 출력은 최신 Dataset 첫 페이지 밖에 있을 수 있다.
      const item = await request<Dataset>(`/api/datasets/${encodeURIComponent(datasetId)}`);
      catalog.upsert(item);
      setSelected(item.id);
      chooseDataset(item.id, "preview");
    });
  }

  return <PlatformShell actor={actor} section={tab} modelContext={context}
    pageTitle={tab === "learning" ? learningTypeGuides[context.taxonomyId ?? ""]?.title
      : tab === "task" ? taskGuides[context.taxonomyId ?? ""]?.title
      : tab === "topic" ? topicCatalog.items?.find(item => item.id === topicId)?.name
      : resource ? { model: "모델 상세", scoring: "점수 결과", policy: "판정 기준",
        evaluation: "평가 결과", explanation: "설명 결과" }[resource.kind] : undefined}
    modelResource={resource} onNavigate={setTab} onOpenScoring={id => openResource("scoring", id)}
    taxonomy={{ tree: topicCatalog.tree, loading: !topicCatalog.items && !topicCatalog.error, error: topicCatalog.error, onRetry: topicCatalog.reload, links: taxonomyLinks }}
    onSignOut={onSignOut} canConfigure={canConfigure}
    brandName={brandName} brandReady={brandReady} brandLoadError={brandLoadError}
    onBrandChange={onBrandChange} onBrandRetry={onBrandRetry}
    canInspectStorage={canInspectStorage} canViewAudit={canViewAudit}
    >
      {error && <div role="alert" className="alert error">
        <div className="alert-body">
          <strong>{error.message}</strong>
          {error.guidance && <p>{error.guidance}</p>}
          {error.reference && <small className="alert-reference">{error.reference}</small>}
        </div>
        <button onClick={() => setError(null)} aria-label="오류 닫기">×</button></div>}
      {catalog.readError && ["understanding", "preview", "profile", "preparation", "topic"].includes(tab) &&
        <div role="alert" className="alert error">
          데이터 목록을 확인하지 못했습니다. 현재 화면의 데이터 선택이 제한될 수 있습니다.
          <details><summary>문제 정보</summary>{catalog.readError}</details>
          <button type="button" className="secondary" onClick={() => void catalog.retry()}>
            데이터 목록 재조회
          </button>
        </div>}
      {dataJobs.jobsError && tab === "jobs" &&
        <div role="alert" className="alert error">
          작업 이력을 새로 확인하지 못했습니다. 실행이 실패했다는 의미는 아닙니다.
          <details><summary>문제 정보</summary>{dataJobs.jobsError}</details>
          <button type="button" className="secondary" onClick={() => void dataJobs.retryJobs()}>
            작업 이력 다시 조회
          </button>
        </div>}
      {dataJobs.explorationsError && tab === "jobs" &&
        <div role="alert" className="alert error">
          데이터 탐색 작업 이력을 새로 확인하지 못했습니다.
          <details><summary>문제 정보</summary>{dataJobs.explorationsError}</details>
          <button type="button" className="secondary" onClick={() => void dataJobs.retryExplorations()}>
            탐색 이력 다시 조회
          </button>
        </div>}
      {uploads.policyError && tab === "preparation" &&
        <div role="status" className="alert error">
          업로드 정책을 조회할 수 없어 새 파일 등록이 제한될 수 있습니다.
          <details><summary>문제 정보</summary>{uploads.policyError}</details>
        </div>}
      {notice && <div role="status" className="alert success">{notice}
        <button onClick={() => setNotice("")} aria-label="알림 닫기">×</button></div>}
      {uploads.pendingDelimited && <DelimitedImport file={uploads.pendingDelimited} disabled={busy}
        onCancel={uploads.cancelDelimited}
        onConfirm={file => { void uploads.upload(file); }} />}
      {uploads.progress && <UploadProgressStatus progress={uploads.progress} />}
      {preparingModelId && <ModelInputBanner model={preparingModel.model} loading={preparingModel.loading}
        error={preparingModel.error} onRetry={preparingModel.retry}
        columns={isDataArea && dataset && preview ? schemaColumns(preview.schema) : undefined}
        datasetSelected={Boolean(selected)} waitingForJob={tab === "jobs"}
        onReturn={() => { if (preparingModel.model) startScoring(preparingModel.model.id, selected); }}
        onDismiss={() => selectContext({ ...context, modelId: undefined })} />}
      {tab === "overview" && <PlatformOverview brandName={brandName} topics={topicCatalog.items} canViewModels={actor.capabilities.includes("job.read")} onNavigate={setTab} onOpenTopic={openTopic} />}
      {tab === "learning" && <LearningTypePage id={context.taxonomyId ?? ""} links={taxonomyLinks} catalog={topicCatalog} />}
      {tab === "task" && <AnalysisTaskPage id={context.taxonomyId ?? ""} links={taxonomyLinks} catalog={topicCatalog} />}
      {(tab === "topic" || tab === "playground") && <ModelExperience
        key={tab === "topic" ? topicId : "playground"} topicId={tab === "topic" ? topicId : undefined}
        preferredModelId={context.modelId}
        onSelectModel={modelId => selectContext({ ...context, modelId, topicId: tab === "topic" ? context.topicId : undefined, scoringId: undefined, observationRow: undefined, playgroundJobId: undefined })}
        observationSource={context.scoringId && context.observationRow !== undefined
          ? { resultId: context.scoringId, rowIndex: context.observationRow } : undefined}
        onClearObservation={() => selectContext({ ...context, scoringId: undefined, observationRow: undefined, playgroundJobId: undefined })}
        experimentJobId={context.playgroundJobId}
        onClearExperiment={() => { if (context.playgroundJobId) selectContext({ ...context, scoringId: undefined, observationRow: undefined, playgroundJobId: undefined }); }}
        onBackToResult={id => openResource("scoring", id)}
        isAdministrator={actor.roles.includes("administrator")}
        canRun={canRun} canCancel={canCancel} canInfer={actor.capabilities.includes("model.infer")}
        onOpenResource={openResource} links={taxonomyLinks} catalog={topicCatalog} onAnalyze={startScoring}
        datasets={datasets} selectedDatasetId={context.datasetId}
        hasMoreDatasets={Boolean(catalog.nextCursor)} onLoadMoreDatasets={loadMoreDatasets}
        onPrepareData={canRun ? prepareModelInput : undefined}
        onOpenCatalog={() => navigateWithContext("ml", { datasetId: context.datasetId })}
        onOpenData={() => navigateWithContext("understanding", { datasetId: context.datasetId })} />}
      {isDataArea && <div className="data-workbench">
      <DataSourceBar datasets={datasets} loading={catalog.loading} readError={Boolean(catalog.readError)} selected={selected} canWrite={canWrite} busy={busy}
          uploadRef={uploadRef} uploadPolicy={uploads.policy}
          onFile={file => {
            if (uploads.choose(file) === "confirm") { setError(""); setNotice(""); }
          }}
          onChoose={id => {
            chooseDataset(id, ["preparation", "preview", "profile"].includes(tab)
              ? tab as "preparation" | "preview" | "profile" : "understanding");
          }}
          existingTableName={existingTableName} onChangeExistingName={changeExistingTableName}
          snapshots={snapshots} snapshotId={snapshotId} onSnapshotId={setSnapshotId}
          snapshotsLoading={snapshotsLoading}
          onLoadSnapshots={() => void loadSnapshots()}
          onConnectExisting={() => void connectExisting()}
          hasMore={Boolean(catalog.nextCursor)} onLoadMore={() => void loadMoreDatasets()}
          pendingLabel={selected && !dataset ? (requested.error ? "선택한 데이터셋 · 조회 실패" : "선택한 데이터셋 · 조회 중") : undefined}
          onPublicImported={data => void showRegisteredDataset(data,
            "데이터 등록 완료 · 출처는 작업 이력에서 확인",
            "데이터 등록 완료 · 목록 새로고침 필요")} />
      {isDataArea && selected && !dataset && <section className="panel" aria-label="선택한 데이터셋 조회">
        {requested.error ? <ErrorNoticeView title="선택한 데이터셋 조회 실패" notice={requested.error}>
          <p className="hint">접근 권한 또는 삭제 여부를 확인하세요.</p>
          <button type="button" className="secondary" onClick={() => setReloadRevision(value => value + 1)}>선택 데이터 다시 조회</button>
        </ErrorNoticeView>
          : <p role="status">{requested.loading ? "선택한 데이터셋을 불러오는 중입니다." : "선택한 데이터셋의 접근 권한을 확인하고 있습니다."}</p>}
      </section>}
      {dataset && isDataArea && <>
        <header className="dw-resource-header">
          <div className="dw-resource-identity">
            <h2>{dataset.name}</h2>
            <span className="muted">{dataset.kind === "iceberg" ? "Iceberg 테이블" : "파일"}
              {dataset.kind === "iceberg" && <span title={dataset.version}> · Snapshot {dataset.version}</span>}
              {overview && <> · {overview.column_count.toLocaleString("ko-KR")}개 컬럼 · {overview.row_count === null ? "행 수 미계산" : overview.row_count.toLocaleString("ko-KR") + "행"}</>}</span>
          </div>
          <div className="dw-resource-actions">
            <button className="ghost" type="button" onClick={() => setReloadRevision(value => value + 1)}>새로고침</button>
            {(canRun || tab === "preparation") && <button className="secondary" type="button" onClick={() => setTab(tab === "preparation" ? "understanding" : "preparation")}>
              {tab === "preparation" ? "데이터 탐색" : "데이터 준비"}
            </button>}
            <button type="button" onClick={() => setTab("ml")}>모델 활용 →</button>
          </div>
        </header>
        {(["understanding", "preview", "profile"] as Tab[]).includes(tab) && <WorkspaceTabs active={tab as DatasetTab} onChange={setTab} />}
        {tab === "understanding" && <section className="dw-section" role="tabpanel"
          id="sos-panel-understanding" aria-labelledby="sos-tab-understanding" tabIndex={0}>
          <UnderstandingPanel key={selected + ":" + reloadRevision} datasetId={selected}
            canCreate={canRun} onChooseCandidate={selectExplorationCandidate}
            onJobCreated={() => {
              // Job 등록은 이미 성공했다. 목록 갱신 실패를 제출 실패로 표현하지 않는다.
              void dataJobs.refreshJobs().catch(() => setNotice(current => current ||
                "분석 작업은 접수됐습니다. 작업 이력에서 목록을 다시 조회할 수 있습니다."
              ));
            }}
            onViewJobs={jobId => openDataJob(jobId)}
            overview={overview} overviewStatus={overviewStatus}
            overviewError={overviewError} onRetryOverview={retryOverview} />
        </section>}
        {tab === "preview" && <DatasetPreviewPanel datasetId={selected} revision={reloadRevision}
          preview={preview} previewStatus={previewStatus} previewError={previewError} overview={overview}
          columnNames={columnNames} busy={busy} query={query} onRetry={() => setReloadRevision(v => v + 1)} />}
        {tab === "profile" && <section className="dw-section" role="tabpanel"
          id="sos-panel-profile" aria-labelledby="sos-tab-profile" tabIndex={0}>
          <DiscoveryPanel key={selected + ":" + reloadRevision} datasetId={selected}
            canCreate={canRun} draft={activeExplorationDraft} onDraftChange={changeExploration}
            overview={overview} overviewStatus={overviewStatus}
            overviewError={overviewError} onRetryOverview={retryOverview}
            onCreated={dataJobs.refreshExplorations} onOpenJob={id => openDataJob(id, "exploration")} />
          <ProfileStatistics profile={profile} profileStatus={profileStatus} profileError={profileError}
            preview={preview} columnNames={columnNames} selection={profileSelection} canRun={canRun} busy={busy}
            onRunFullProfile={() => void submit("profile")} onRetry={() => setReloadRevision(v => v + 1)} />
        </section>}
        {tab === "preparation" && <>
          {!preview && previewStatus === "loading" && <section className="panel">
            <p className="muted" role="status">데이터 준비에 사용할 데이터 구조와 미리보기를 불러오는 중입니다.</p>
          </section>}
          {!preview && previewStatus === "error" && <section className="panel">
            <p role="alert">데이터 준비에 필요한 미리보기를 불러오지 못했습니다. {previewError}</p>
            <button className="secondary" onClick={() => setReloadRevision(v => v + 1)}>
              데이터 준비 미리보기 다시 시도
            </button>
          </section>}
          {preview && preparingModel.model && <ModelInputPreparation model={preparingModel.model}
            columns={schemaColumns(preview.schema)} steps={steps}
            transformed={editor.featurePreview ? schemaColumns(editor.featurePreview.schema) : null}
            onAddSteps={editor.appendSteps} />}
          {canRun && preview && <ObservationIdPreparation key={selected} columnNames={columnNames}
            focus={identityPreparationTarget===selected} busy={busy} onCreate={column=>void createObservationIds(column)}/>}
          {preview && <FeaturePanel editor={editor}
            columnNames={columnNames} busy={busy} canRun={canRun}
            onSubmit={() => void submit("transform")} preview={preview} />}
          {canRun && <details className="dw-disclosure">
            <summary>Iceberg 테이블 적재</summary>
            <div className="dw-control-row">
              <label>테이블 이름<input value={importTableName} placeholder="예: sensor_data"
                onChange={e => setImportTableName(e.target.value)} /></label>
              <button disabled={busy || !importTableName.trim()} className="secondary"
                onClick={() => void importIceberg()}>적재</button>
            </div>
          </details>}
        </>}

      </>}
      </div>}
      {tab === "ml" && !resource && <ModelCatalog canRun={canRun}
        datasetId={context.datasetId} datasetName={datasets.find(item => item.id === context.datasetId)?.name}
        onClearDataset={() => selectContext({ ...context, datasetId: undefined })}
        topics={topicCatalog.items} topicsError={topicCatalog.error} onRetryTopics={topicCatalog.reload}
        onOpenTopic={openTopic} onOpenTask={taxonomyLinks.onOpenTask}
        onOpenModel={id => openResource("model", id)} onTryModel={tryModel}
        onScoreModel={model => startScoring(model.id)} />}
      {resource && <MLResourceDetail key={resource.kind + ":" + resource.id}
        kind={resource.kind} id={resource.id} onOpenResource={openResource} topics={topicCatalog.items}
        onNavigateResult={navigateWithContext}
        canRun={canRun} canCancel={canCancel}
        canManageModel={actor.capabilities.includes("model.manage")} isAdministrator={actor.roles.includes("administrator")}
        onOpenServing={() => navigateWithContext("serving", {})}
        onOpenModelCatalog={() => navigateWithContext("ml", { datasetId: context.datasetId })}
        onScoring={startScoring} onTryModel={tryModel}
        onTryObservation={(modelId, datasetId, scoringId, observationRow) =>
          navigateWithContext("playground", { modelId, datasetId, scoringId, observationRow })} />}
      {tab === "scoring" && !resource && <ScoringWorkspace
        datasets={datasets} topics={topicCatalog.items} preferredModelId={context.modelId ?? ""}
        onTryModel={tryModel}
        selectedDatasetId={context.datasetId ?? ""}
        onSelectDataset={datasetId => selectContext({ ...context, datasetId })}
        hasMoreDatasets={Boolean(catalog.nextCursor)} onLoadMoreDatasets={loadMoreDatasets}
        canUpload={canWrite} onDatasetRegistered={catalog.upsert}
        onModelSelected={modelId => selectContext({ ...context, modelId })} onNavigate={setTab}
        isAdministrator={actor.roles.includes("administrator")} canRun={canRun} canCancel={canCancel} onOpenResource={openResource}
        onPrepareInput={canRun ? prepareModelInput : undefined} />}
      {(tab === "policies" || tab === "evaluations") && !resource &&
        <DecisionWorkspace
          key={tab+":"+ (context.scoringId??"")+":"+ (context.policyId??"")+":"+ (context.alertFraction??"")} view={tab === "policies" ? "policy" : "evaluation"}
          preferredScoringId={context.scoringId ?? ""} preferredFraction={context.alertFraction} preferredPolicyId={context.policyId}
          onScoringSelected={scoringId => selectContext({ scoringId })}
          onEvaluatePolicy={(scoringId,policyId)=>navigateWithContext("evaluations",{scoringId,policyId})}
          onNavigate={setTab} canRun={canRun} canCancel={canCancel}
          onOpenResource={openResource} datasets={datasets} topics={topicCatalog.items} />}
      {actor.capabilities.includes("model.manage") && tab === "serving" && <ServingOperations onOpenResource={openResource}
        canOpenOperatorTools={canInspectStorage || canViewAudit} />}
      {canInspectStorage && tab === "storage" && <StoragePanel />}
      {canViewAudit && tab === "audit" && <AuditPanel />}
      {(tab === "jobs" || tab === "ml-jobs") && <ActivityWorkspace
        active={tab === "ml-jobs" ? "ml" : "data"}
        onChange={view => setTab(view === "ml" ? "ml-jobs" : "jobs")}
        onOpenResource={openResource} onOpenExperiment={(modelId, playgroundJobId) => navigateWithContext("playground", { modelId, playgroundJobId })} datasets={datasets}
        topics={topicCatalog.items} canCancel={canCancel} selectedMLJobId={context.mlJobId} onSelectMLJob={id => selectContext({ mlJobId: id })}>
        {tab === "jobs" && <JobsPanel jobs={[...dataJobs.jobs, ...dataJobs.explorations].sort((a, b) =>
          b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id))}
          datasets={datasets} busy={busy} canCancel={canCancel}
          selectedJobId={context.dataJobId} selectedJobKind={context.dataJobKind}
          nextCursor={dataJobs.jobsCursor} discoveryNextCursor={dataJobs.explorationsCursor}
          onLoadMore={() => void loadMoreJobs()}
          onLoadMoreDiscovery={() => void loadMoreDiscoveryJobs()}
          onRefresh={() => void dataJobs.refreshAll()} loading={dataJobs.loading}
          readError={Boolean(dataJobs.jobsError || dataJobs.explorationsError)}
          onSelectJob={openDataJob}
          onOpen={id => void openJobDataset(id)} />}
      </ActivityWorkspace>}
  </PlatformShell>;
}
