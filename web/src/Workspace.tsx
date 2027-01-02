import { useState } from "react";
import { DataWorkspace, isDataWorkspace } from "./DataWorkspace";
import { StoragePanel } from "./StoragePanel";
import { ServingOperations } from "./ServingOperations";
import { AuditPanel } from "./AuditPanel";
import type { Dataset, Identity, ModelRevision } from "./types";
import { datasetObservationRef } from "./observation-source";
import type { DatasetInputDraft } from "./playground-input-contract";
import { useWorkspaceNavigation, nextNavigationContext } from "./PlatformNavigation";
import { PlatformOverview } from "./PlatformOverview";
import { PlatformShell } from "./PlatformShell";
import { ActivityWorkspace } from "./ActivityWorkspace";
import { ModelExperience } from "./ModelExperience";
import { AnalysisTaskPage, LearningTypePage, useTopicCatalog, type TaxonomyLinks } from "./ModelLabGuide";
import { learningTypeLabel, taskTypeLabel } from "./display-format";
import { ModelCatalog } from "./ModelCatalog";
import { belongsToTopic } from "./ModelLabTaxonomy";
import { MLResourceDetail } from "./MLResourceDetail";
import { ScoringWorkspace } from "./ScoringWorkspace";
import { DecisionWorkspace } from "./DecisionWorkspace";
import { useDatasetCatalog } from "./useDatasetCatalog";

/** 셸·공통 카탈로그·URL 탐색과 독립 업무 영역 연결. */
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
  const navigation = useWorkspaceNavigation();
  const { tab, resource, context, navigate: setTab, navigateWithContext,
    selectContext, openResource } = navigation;
  const catalog = useDatasetCatalog(actor.capabilities.includes("dataset.read") && !["overview", "learning", "task", "serving", "storage", "audit"].includes(tab));
  const { datasets } = catalog;
  const [datasetDraft,setDatasetDraft] = useState<DatasetInputDraft|null>(null);
  function useObservation(dataset:Dataset,row:Record<string,unknown>,modelId?:string) {
    const datasetObservation=datasetObservationRef(dataset,row);
    if (datasetObservation) {
      navigateWithContext("playground",{datasetId:dataset.id,modelId,datasetObservation});
    } else {
      const token=crypto.randomUUID?.() ?? Date.now()+"-"+Math.random().toString(36).slice(2);
      setDatasetDraft({token,dataset:{id:dataset.id,version:dataset.version,name:dataset.name},values:row});
      navigateWithContext("playground",{datasetId:dataset.id,modelId,datasetDraftToken:token});
    }
  }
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
      topicId: topicCatalog.items?.find(topic => belongsToTopic(model, topic))?.id });
  }
  function startScoring(modelId: string, datasetId = context.datasetId) {
    navigateWithContext("scoring", { modelId, datasetId });
  }
  /** 모델 입력 불일치를 데이터 준비에서 맞추도록 적용할 모델과 Dataset을 함께 넘긴다. */
  function prepareModelInput(datasetId: string, modelId: string, focus?: "observation") {
    navigateWithContext("preparation", { datasetId, modelId, preparationFocus: focus });
  }

  return <PlatformShell actor={actor} section={tab} modelContext={context}
    pageTitle={tab === "learning" ? (context.taxonomyId ? learningTypeLabel(context.taxonomyId) : undefined)
      : tab === "task" ? (context.taxonomyId ? taskTypeLabel(context.taxonomyId) : undefined)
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
      {isDataWorkspace(tab) && <DataWorkspace navigation={navigation} catalog={catalog}
        canWrite={canWrite} canRun={canRun} canCancel={canCancel} onStartScoring={startScoring} onUseObservation={useObservation} />}
      {catalog.readError && ["topic", "playground", "ml", "scoring"].includes(tab) && <div role="alert" className="alert error">
        데이터 목록 조회 실패 · <button type="button" className="secondary" onClick={() => void catalog.retry()}>다시 조회</button>
      </div>}
      {tab === "overview" && <PlatformOverview brandName={brandName} topics={topicCatalog.items} canViewModels={actor.capabilities.includes("job.read")} onNavigate={setTab} onOpenTopic={openTopic} />}
      {tab === "learning" && <LearningTypePage id={context.taxonomyId ?? ""} links={taxonomyLinks} catalog={topicCatalog} />}
      {tab === "task" && <AnalysisTaskPage id={context.taxonomyId ?? ""} links={taxonomyLinks} catalog={topicCatalog} />}
      {(tab === "topic" || tab === "playground") && <ModelExperience
        key={tab === "topic" ? topicId : "playground"} topicId={tab === "topic" ? topicId : undefined}
        preferredModelId={context.modelId}
        onSelectModel={(modelId,source) => selectContext({ ...context, modelId,
          topicId: tab === "topic" ? context.topicId : undefined, scoringId: undefined, observationRow: undefined, playgroundJobId: undefined,
          datasetObservation:source, datasetDraftToken:undefined,...(source?{datasetId:source.datasetId}:{}) })}
        observationSource={context.scoringId && context.observationRow !== undefined
          ? { resultId: context.scoringId, rowIndex: context.observationRow } : undefined}
        onClearObservation={() => selectContext({ ...context, scoringId: undefined, observationRow: undefined, playgroundJobId: undefined })}
        datasetObservation={context.datasetObservation}
        datasetDraftToken={context.datasetDraftToken}
        datasetDraft={datasetDraft && datasetDraft.token===context.datasetDraftToken && datasetDraft.dataset.id===context.datasetId ? datasetDraft : undefined}
        onSelectDatasetObservation={datasetObservation=>selectContext({...context,datasetId:datasetObservation.datasetId,
          datasetObservation,datasetDraftToken:undefined,scoringId:undefined,observationRow:undefined,playgroundJobId:undefined})}
        onClearDatasetObservation={()=>selectContext({...context,datasetObservation:undefined,datasetDraftToken:undefined})}
        experimentJobId={context.playgroundJobId}
        onClearExperiment={() => { if (context.playgroundJobId) selectContext({ ...context, scoringId: undefined, observationRow: undefined, playgroundJobId: undefined }); }}
        onBackToResult={(id,rowIndex) => openResource("scoring", id,rowIndex)}
        isAdministrator={actor.roles.includes("administrator")}
        canRun={canRun} canCancel={canCancel} canInfer={actor.capabilities.includes("model.infer")}
        onOpenResource={openResource} links={taxonomyLinks} catalog={topicCatalog} onAnalyze={startScoring}
        datasets={datasets} selectedDatasetId={context.datasetId}
        hasMoreDatasets={Boolean(catalog.nextCursor)} onLoadMoreDatasets={catalog.loadMore}
        onPrepareData={canRun ? prepareModelInput : undefined}
        onOpenCatalog={() => navigateWithContext("ml", { datasetId: context.datasetId })}
        canImportData={canWrite} onDatasetRegistered={catalog.upsert}
        onOpenDataset={datasetId => navigateWithContext("understanding", { datasetId })}
        onOpenData={() => navigateWithContext("understanding", { datasetId: context.datasetId })} />}
      {tab === "ml" && !resource && <ModelCatalog canRun={canRun}
        datasetId={context.datasetId} datasetName={datasets.find(item => item.id === context.datasetId)?.name}
        onClearDataset={() => selectContext({ ...context, datasetId: undefined })}
        topics={topicCatalog.items} topicsError={topicCatalog.error} onRetryTopics={topicCatalog.reload}
        onOpenTopic={openTopic} onOpenTask={taxonomyLinks.onOpenTask}
        onOpenModel={id => openResource("model", id)} onTryModel={tryModel}
        onScoreModel={model => startScoring(model.id)} />}
      {resource && <MLResourceDetail key={resource.kind + ":" + resource.id + ":" + (context.observationRow??"")}
        kind={resource.kind} id={resource.id} initialObservationRow={context.observationRow} onOpenResource={openResource} topics={topicCatalog.items}
        onNavigateResult={navigateWithContext}
        canRun={canRun} canCancel={canCancel}
        canManageModel={actor.capabilities.includes("model.manage")} isAdministrator={actor.roles.includes("administrator")}
        onOpenServing={() => navigateWithContext("serving", {})}
        onOpenModelCatalog={() => navigateWithContext("ml", { datasetId: context.datasetId })}
        onScoring={startScoring} onTryModel={tryModel}
        onTryObservation={(modelId, datasetId, scoringId, observationRow) =>
          navigateWithContext("playground", { modelId, datasetId, scoringId, observationRow })} />}
      {tab === "scoring" && !resource && <ScoringWorkspace
        datasets={datasets} preferredModelId={context.modelId ?? ""}
        onTryModel={tryModel}
        selectedDatasetId={context.datasetId ?? ""}
        onSelectDataset={datasetId => selectContext({ ...context, datasetId })}
        hasMoreDatasets={Boolean(catalog.nextCursor)} onLoadMoreDatasets={catalog.loadMore}
        canUpload={canWrite} onDatasetRegistered={catalog.upsert}
        onModelSelected={modelId => selectContext({ ...context, modelId })} onNavigate={setTab}
        canRun={canRun} canCancel={canCancel} onOpenResource={openResource}
        onPrepareInput={canRun ? prepareModelInput : undefined} />}
      {(tab === "policies" || tab === "evaluations") && !resource &&
        <DecisionWorkspace
          key={tab+":"+ (context.scoringId??"")+":"+ (context.policyId??"")+":"+ (context.alertFraction??"")} view={tab === "policies" ? "policy" : "evaluation"}
          preferredScoringId={context.scoringId ?? ""} preferredFraction={context.alertFraction} preferredPolicyId={context.policyId}
          onScoringSelected={scoringId => selectContext({ scoringId })}
          onEvaluatePolicy={(scoringId,policyId)=>navigateWithContext("evaluations",{scoringId,policyId})}
          onNavigate={setTab} canRun={canRun} canCancel={canCancel}
          onOpenResource={openResource} datasets={datasets} />}
      {actor.capabilities.includes("model.manage") && tab === "serving" && <ServingOperations onOpenResource={openResource}
        canOpenOperatorTools={canInspectStorage || canViewAudit} />}
      {canInspectStorage && tab === "storage" && <StoragePanel />}
      {canViewAudit && tab === "audit" && <AuditPanel />}
      {tab === "ml-jobs" && <ActivityWorkspace active="ml"
        onChange={view => setTab(view === "ml" ? "ml-jobs" : "jobs")}
        onOpenResource={openResource} onOpenExperiment={(modelId, playgroundJobId) => navigateWithContext("playground", { modelId, playgroundJobId })}
        datasets={datasets} canCancel={canCancel} canManageModel={actor.capabilities.includes("model.manage")} selectedMLJobId={context.mlJobId}
        onSelectMLJob={id => selectContext({ mlJobId: id })} />}
  </PlatformShell>;
}
