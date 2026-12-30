import { useOfferedModels } from "./useOfferedModels";
import { useEffect, useState } from "react";
import { formatError, request } from "./api";
import { useCompletedScorings } from "./usePagedJobs";
import { WorkbenchSelect } from "./WorkbenchSelect";
import { MLScoringPanel } from "./MLScoringPanel";
import type { Dataset, ModelRevision } from "./types";
import { formatRecordedAt, modelDisplayName } from "./display-format";
import { modelCreatedLabel } from "./ModelCreationEvidence";
import { canApplyModel, modelAvailableForNewWork, useModelOffering } from "./ModelOffering";
import { jobModelId, useDatasetNames, useModelNames } from "./analysis-history";
import { revisionId, shortId, JobRowSummary, type OpenResource } from "./analysis-resource-ui";

/** 특정 학습 화면을 거치지 않고 Model Revision과 Dataset으로 Scoring한다. */
export function ScoringWorkspace({ selectedDatasetId, onSelectDataset, datasets, preferredModelId, canRun, canCancel,
  onOpenResource, onModelSelected, onNavigate, onTryModel,
  hasMoreDatasets = false, onLoadMoreDatasets, canUpload = false, onDatasetRegistered, onPrepareInput }: {
  selectedDatasetId?: string; onSelectDataset?: (id: string) => void;
  datasets: Dataset[]; preferredModelId: string; canRun: boolean; canCancel: boolean;
  onOpenResource: OpenResource; onModelSelected: (id: string) => void;
  onNavigate: (tab: "ml" | "scoring") => void;
  onTryModel: (model: ModelRevision) => void;
  hasMoreDatasets?: boolean; onLoadMoreDatasets?: () => Promise<void>;
  canUpload?: boolean; onDatasetRegistered?: (dataset: Dataset) => void;
  onPrepareInput?: (datasetId: string, modelId: string, focus?: "observation") => void;
}) {
  const offeredModels = useOfferedModels();
  const offered = offeredModels.items ?? [];
  const offeredCursor = offeredModels.nextCursor;
  const [newAnalysis,setNewAnalysis] = useState(Boolean(preferredModelId));
  const [filterDataset,setFilterDataset] = useState(selectedDatasetId??"");
  const [filterModel,setFilterModel] = useState("");
  const [createdFrom,setCreatedFrom] = useState("");
  const [createdTo,setCreatedTo] = useState("");
  const [dates,setDates] = useState<{from?:string;until?:string}>({});
  const [dateError,setDateError] = useState("");
  const [resultLoading,setResultLoading] = useState(true);
  const [resultError,setResultError] = useState("");
  const scores = useCompletedScorings({datasetId:filterDataset,modelId:filterModel,createdFrom:dates.from,createdUntil:dates.until});
  const modelName = useModelNames([...scores.items.map(jobModelId),filterModel||null]);
  const datasetName=useDatasetNames(scores.items.map(job=>job.dataset_id).filter(id=>!datasets.some(d=>d.id===id)));
  const [model, setModel] = useState<ModelRevision | null>(null);
  const [error, setError] = useState("");
  const [resultFocused, setResultFocused] = useState(false);
  const [showSetup, setShowSetup] = useState(false);
  const offering = useModelOffering(preferredModelId || null);
  useEffect(() => {
    if (newAnalysis) return;
    let active = true;
    setResultLoading(true);setResultError("");
    void scores.refresh().catch(e => { if (active) setResultError(formatError(e)); }).finally(()=>{if(active)setResultLoading(false);});
    return () => { active = false; };
  }, [newAnalysis,filterDataset,filterModel,dates.from,dates.until]);
  useEffect(() => {
    let active = true;
    setModel(null); setResultFocused(false); setShowSetup(false);
    if (preferredModelId) {
      setNewAnalysis(true);
      // 첫 목록 페이지 밖의 판본도 직접 연다. 적용 가능 여부는 제공 상태와 서버 검사를 따른다.
      void request<ModelRevision>(`/api/ml/models/${encodeURIComponent(preferredModelId)}`)
        .then(value => { if (active) { setModel(value); setError(""); } })
        .catch(e => { if (active) setError(formatError(e)); });
    }
    return () => { active = false; };
  }, [preferredModelId]);
  const current = model && model.id === preferredModelId ? model : null;
  const state = offering.offering;
  const usable = current !== null && state !== null && canApplyModel(state);
  const description = state?.description ?? offered.find(item => item.model.id === preferredModelId)?.description;
  const listed = offered.some(item => item.model.id === preferredModelId);
  const collapsed = resultFocused && !showSetup;
  const modelOptions=new Map<string,{value:string;label:string}>(offered.map(item=>[
    item.model.id,{value:item.model.id,label:modelDisplayName(item.model)}
  ]));
  for (const item of scores.items) {
    const id=jobModelId(item);
    if (id && !modelOptions.has(id)) modelOptions.set(id,{value:id,label:modelName(id)??shortId(id)});
  }
  if (filterModel&&!modelOptions.has(filterModel)) modelOptions.set(filterModel,{value:filterModel,label:modelName(filterModel)??shortId(filterModel)});
  return <div className="ml-resource-workspace">
    <div className="model-lab-result-toolbar">
      <strong>{newAnalysis ? "데이터 분석" : "저장된 분석 결과"}</strong>
      <div className="actions">
        <button type="button" className="secondary" aria-pressed={!newAnalysis} onClick={()=>setNewAnalysis(false)}>분석 결과</button>
        {canRun && <button type="button" className={newAnalysis?"secondary":""} aria-pressed={newAnalysis} onClick={()=>setNewAnalysis(true)}>새 데이터 분석</button>}
      </div>
    </div>
    {!newAnalysis && <section className="panel">
      <div className="panel-head"><div><h2>분석 결과 탐색</h2><p>데이터와 모델을 기준으로 이전 분석의 관측값을 다시 엽니다.</p></div>
        <button className="secondary" onClick={() => {setResultLoading(true);setResultError("");void scores.refresh().catch(e=>setResultError(formatError(e))).finally(()=>setResultLoading(false));}}>새로고침</button>
      </div>
      <div className="form-row">
        <WorkbenchSelect label="데이터 필터" value={filterDataset} options={[{value:"",label:"전체 데이터"},
          ...(!filterDataset || datasets.some(d=>d.id===filterDataset)?[]:[{value:filterDataset,label:datasetName(filterDataset)??"선택한 데이터"}]),
          ...datasets.map(d=>({value:d.id,label:d.name}))]} onChange={setFilterDataset}/>
        <WorkbenchSelect label="모델 필터" value={filterModel} options={[{value:"",label:"전체 모델"},
          ...modelOptions.values()]} onChange={setFilterModel}/>
        {hasMoreDatasets&&onLoadMoreDatasets&&<button type="button" className="ghost" onClick={()=>void onLoadMoreDatasets().catch(e=>setResultError(formatError(e)))}>데이터 목록 추가</button>}
        {offeredCursor&&<button type="button" className="ghost" onClick={()=>void offeredModels.loadMore()}>모델 목록 추가</button>}
      </div>
      <details className="scoring-history-date"><summary>분석 생성일</summary>
        <form className="form-row" onSubmit={event=>{
          event.preventDefault();setDateError("");
          const from=createdFrom?new Date(createdFrom+"T00:00:00"):null;
          const until=createdTo?new Date(createdTo+"T00:00:00"):null;
          if(until)until.setDate(until.getDate()+1);
          if((from&&!Number.isFinite(from.getTime()))||(until&&!Number.isFinite(until.getTime()))||(from&&until&&from>=until)){
            setDateError("시작일과 종료일을 확인하세요.");return;
          }
          setDates({from:from?.toISOString(),until:until?.toISOString()});
        }}>
          <label>시작일<input type="date" value={createdFrom} onChange={e=>setCreatedFrom(e.target.value)}/></label>
          <label>종료일<input type="date" value={createdTo} onChange={e=>setCreatedTo(e.target.value)}/></label>
          <button type="submit" className="secondary">적용</button>
          <button type="button" className="ghost" onClick={()=>{setCreatedFrom("");setCreatedTo("");setDates({});setDateError("");}}>기간 초기화</button>
        </form>
        {dateError&&<p role="alert">{dateError}</p>}
      </details>
      {resultLoading && <p role="status">분석 결과 조회 중</p>}
      {resultError && <p role="alert">{resultError}</p>}
      <div className="ml-resource-list">
        {scores.items.map(j=>revisionId(j,"scoring_result_id")&&<div key={j.id} className="ml-resource-row">
          <JobRowSummary job={j} subject={datasets.find(d=>d.id===j.dataset_id)?.name??datasetName(j.dataset_id)??"데이터 분석"} detail={modelName(jobModelId(j))}/>
          <button className="secondary" onClick={()=>onOpenResource("scoring",revisionId(j,"scoring_result_id")!)}>분석 결과 →</button>
        </div>)}
        {!resultLoading&&!resultError&&scores.items.length===0&&<p className="muted">해당 조건의 분석 결과가 없습니다.</p>}
      </div>
      {scores.nextCursor&&<button className="secondary" onClick={()=>void scores.loadMore().catch(e=>setResultError(formatError(e)))}>이전 분석 조회</button>}
    </section>}
    {newAnalysis && <>
    {resultFocused && current && <div className="model-lab-result-toolbar">
      <span>{modelDisplayName(current)} · 데이터셋 분석 결과</span>
      <button type="button" className="secondary" aria-expanded={showSetup}
        onClick={() => setShowSetup(value => !value)}>
        {showSetup ? "모델 선택 닫기" : "모델 선택 변경"}</button>
    </div>}
    {!collapsed && <section className="panel">
      <h2>적용할 모델</h2>
      <p className="hint">데이터에 적용할 모델을 선택합니다. 이전 분석은 분석 결과에서 다시 열 수 있습니다.</p>
      {(error || offeredModels.error) && <p role="alert">{error || offeredModels.error}</p>}
      <label className="model-choice">제공 모델
        <select value={preferredModelId} aria-label="적용할 제공 모델 선택"
          onChange={event => onModelSelected(event.target.value)}>
          <option value="">모델 선택</option>
          {preferredModelId && !listed && <option value={preferredModelId}>{current
            ? `${modelDisplayName(current)} · ${state && !state.offered
              ? "제공되지 않은 버전" : "목록 밖 버전"}` : "선택한 모델"}</option>}
          {offered.map(item => <option key={item.model.id} value={item.model.id}>
            {modelDisplayName(item.model)} · 제공 {formatRecordedAt(item.offered_at)}
          </option>)}
        </select>
      </label>
      {offeredCursor && <button type="button" className="secondary" disabled={offeredModels.loadingMore} onClick={() => void offeredModels.loadMore()}>
        모델 추가 조회</button>}
      {current && <div className="model-choice-summary">
        <p>{modelDisplayName(current)} · {modelCreatedLabel(current)} {formatRecordedAt(current.created_at)}
          · 입력 특성 {current.features.length}개
          {" "}<button type="button" className="ghost" onClick={() => onOpenResource("model", current.id)}>모델 상세 →</button></p>
        {description && <details><summary>모델 제공 설명</summary><p className="model-offering-description">{description}</p></details>}
        {usable && current.playground_supported && <button className="secondary" onClick={() => onTryModel(current)}>Playground →</button>}
        {usable && state && !state.offered && <p className="hint">{state.owned
          ? "모델 공유 제한 · 소유자 권한으로 사용"
          : "모델 공유 제한 · 관리자 권한으로 사용"}</p>}
      </div>}
      {preferredModelId && offering.loading && !state && <p role="status">모델 제공 상태 확인 중…</p>}
      {offering.error && <p role="alert">모델 제공 상태 확인 실패 · {offering.error}
        <button type="button" className="secondary" onClick={offering.reload}>다시 조회</button></p>}
      {current && state && !usable && <div className="notice-blocked" role="status">
        <p>{!modelAvailableForNewWork(current)
          ? "이 버전은 보관됐거나 삭제 중이라 새 계산에 사용할 수 없습니다."
          : "제공이 중단된 모델입니다. 이미 만든 결과는 확인할 수 있지만 새 적용은 할 수 없습니다."}</p>
        <button type="button" className="secondary" onClick={() => onNavigate("ml")}>제공 모델 목록 →</button>
      </div>}
      {!preferredModelId && <div className="steps">
        <p className="hint">{offered.length
          ? "점수를 계산하려면 제공 모델을 선택하세요. 모델 목적과 입력 조건은 모델 활용에서 확인할 수 있습니다."
          : "아직 준비된 모델이 없습니다. 모델이 제공되면 이곳에서 선택할 수 있습니다."}</p>
        <button className="secondary" type="button" onClick={() => onNavigate("ml")}>모델 활용 →</button>
      </div>}
    </section>}
    {current && usable &&
      <MLScoringPanel selectedDatasetId={selectedDatasetId} onSelectDataset={onSelectDataset} key={current.id} model={current} datasets={datasets}
      hasMoreDatasets={hasMoreDatasets} onLoadMoreDatasets={onLoadMoreDatasets}
      canUpload={canUpload} onDatasetRegistered={onDatasetRegistered}
      canRun={canRun} canCancel={canCancel}
      onOpenResult={id => onOpenResource("scoring", id)}
      onResultViewChange={setResultFocused}
      onPrepareInput={onPrepareInput ? (datasetId, focus) => onPrepareInput(datasetId, current.id, focus) : undefined} />}
    </>}
  </div>;
}

