import { useEffect, useId, useState } from "react";
import { Search, RefreshCw, ArrowRight, Box, Database, X } from "lucide-react";
import { WorkbenchSelect } from "./WorkbenchSelect";
import "./model-workbench.css";
import { formatError, request } from "./api";
import type { AnalysisTopic, DatasetColumns, ModelRevision } from "./types";
import { checkModelDatasetInput, ModelDatasetCompatibility } from "./ModelDatasetCompatibility";
import { algorithmLabel, modelTitle, modelVersionLabel } from "./display-format";
import { isTopicCompatible } from "./ModelLabTaxonomy";
import { topicGuides, taskGuides } from "./ModelLabGuide";
import { useOfferedModels } from "./useOfferedModels";

/** 모델 활용의 진입점. 개발·배포 과정이 제공한 모델 판본의 목적과 입력 조건을 먼저 보인다.
 *
 * 분석 주제 화면은 `accepts`로 해당 주제의 입력 계약에 맞는 판본만 보인다.
 */
export function ModelCatalog({ onOpenModel, onScoreModel, onTryModel, canRun = false, datasetId = "", datasetName, onClearDataset,
  title = "모델 목록", accepts, emptyMessage, topics = null, topicsError = "", onRetryTopics, onOpenTopic, onOpenTask }: {
  title?: string;
  accepts?: (model: ModelRevision) => boolean;
  emptyMessage?: string;
  canRun?: boolean;
  datasetId?: string;
  datasetName?: string;
  onClearDataset?: () => void;
  topics?: readonly AnalysisTopic[] | null;
  topicsError?: string;
  onRetryTopics?: () => void;
  onOpenTopic?: (id: string) => void;
  onOpenTask?: (id: string) => void;
  onOpenModel: (id: string) => void;
  onTryModel?: (model: ModelRevision) => void;
  onScoreModel: (model: ModelRevision) => void;
}) {
  const headingPrefix = useId();
  const offered = useOfferedModels();
  const { nextCursor: cursor, loading, loadingMore, error, loadMore } = offered;
  const items = offered.items ?? [];
  const [revision, setRevision] = useState(0);
  const [search, setSearch] = useState("");
  const [topicFilter, setTopicFilter] = useState("");
  const [schema, setSchema] = useState<{ id: string; columns: DatasetColumns["columns"] | null; error: string } | null>(null);
  useEffect(() => {
    if (!datasetId) { setSchema(null); return; }
    let active = true;
    setSchema({ id: datasetId, columns: null, error: "" });
    void request<DatasetColumns>(`/api/datasets/${encodeURIComponent(datasetId)}/columns`)
      .then(data => { if (active) setSchema({ id: datasetId, columns: data.columns, error: "" }); })
      .catch(cause => { if (active) setSchema({ id: datasetId, columns: null, error: formatError(cause) }); });
    return () => { active = false; };
  }, [datasetId, revision]);
  const currentSchema = schema?.id === datasetId ? schema : null;
  const available = accepts ? items.filter(item => accepts(item.model)) : items;
  const topicFor = (model: ModelRevision) => topics?.find(topic => isTopicCompatible(model, topic));
  const term = search.trim().toLocaleLowerCase();
  const shown = available.filter(item =>
    (!topicFilter || topicFor(item.model)?.id === topicFilter) &&
    [modelTitle(item.model), topicFor(item.model)?.name, algorithmLabel(item.model.algorithm), modelVersionLabel(item.model), item.model.usage_description, item.model.id]
      .some(value => value?.toLocaleLowerCase().includes(term)));
  const loadedTopics = topics?.filter(topic => available.some(item => isTopicCompatible(item.model, topic))) ?? [];
  return <div className="model-discovery">
    <section className="model-version-panel" aria-labelledby="offered-models-heading">
      <div className="model-catalog-heading">
        <div><h2 id="offered-models-heading">{title}</h2>
          <p>모델 정보, 입력 실험 및 데이터 분석</p></div>
        <button type="button" className="secondary" onClick={() => { setRevision(x => x + 1); void offered.refresh(); }}>
          <RefreshCw size={15} aria-hidden="true" /> 새로고침
        </button>
      </div>
      {!canRun && <p className="hint">조회 전용 · 모델 정보와 입력 조건을 확인할 수 있습니다.</p>}
      {datasetId && <div className="catalog-dataset-context">
        <Database size={19} aria-hidden="true" />
        <div><strong>{datasetName || "선택한 데이터"}</strong><small>선택 데이터의 입력 항목 이름·자료형을 대조합니다.</small>
          {!currentSchema?.columns && !currentSchema?.error && <small role="status">데이터 구조 확인 중…</small>}
          {currentSchema?.error && <small role="alert">데이터 구조 조회 실패 · {currentSchema.error}</small>}</div>
        {onClearDataset && <button type="button" className="ghost" onClick={onClearDataset}>선택 해제 <X size={14} aria-hidden="true" /></button>}
      </div>}
      <div className="model-catalog-tools">
        <label className="model-catalog-search"><Search size={16} aria-hidden="true" />
          <input type="search" aria-label="모델 검색" placeholder="모델 이름, 주제, 알고리즘, 버전, 설명" value={search}
            onChange={e => setSearch(e.target.value)} /></label>
        {loadedTopics.length > 0 && <WorkbenchSelect label="분석 주제로 필터" value={topicFilter} onChange={setTopicFilter}
          options={[{value:"",label:"모든 주제"}, ...loadedTopics.map(t => ({value:t.id,label:t.name}))]} />}
        <span className="muted" role="status">{loading ? "조회 중" : `불러온 ${available.length}개 중 ${shown.length}개`}</span>
      </div>
      {loading && <p role="status">모델 목록 조회 중</p>}
      {error && <p role="alert">{error}</p>}
      {!loading && !error && shown.length === 0 && <div className="model-selection-empty">
        <p>{search || topicFilter ? "조건에 맞는 모델이 현재 목록에 없습니다."
          : cursor ? "현재 불러온 목록에 해당 모델이 없습니다."
          : emptyMessage ?? "아직 준비된 모델이 없습니다."}</p>
        {(search || topicFilter) && <button className="ghost" type="button" onClick={() => { setSearch(""); setTopicFilter(""); }}>검색 조건 초기화</button>}
      </div>}
      <div className="model-version-list">
        {shown.map(item => {
          const topic = topicFor(item.model);
          const guide = topic ? topicGuides[topic.id] : undefined;
          const description = item.model.usage_description || guide?.summary || (item.model.output_type === "anomaly_score_v1" ? "학습된 패턴과 다른 관측을 이상 점수로 탐색합니다." : "모델의 입력과 출력 조건을 활용할 수 있습니다.");
          const blocked = Boolean(datasetId && (!currentSchema?.columns || !checkModelDatasetInput(item.model, currentSchema.columns).ready));
          return <article className="model-version-row catalog-model-row" key={item.model.id}
            aria-labelledby={`${headingPrefix}-${item.model.id}`} aria-describedby={`${headingPrefix}-${item.model.id}-purpose`}>
            <span className="catalog-model-icon"><Box size={20} aria-hidden="true" /></span>
            <div className="model-version-identity">
              <div className="catalog-model-title">
                <h3 id={`${headingPrefix}-${item.model.id}`} className="model-discovery-name">{modelTitle(item.model)}</h3>
                <span className="chip">{modelVersionLabel(item.model)}</span>
              </div>
              <p id={`${headingPrefix}-${item.model.id}-purpose`} className="catalog-usage-purpose">{description}</p>
              <div className="catalog-model-metadata">{topic && <span>{topic.name}</span>}<span>{algorithmLabel(item.model.algorithm)}</span>
                <span>{item.model.features.length}개 입력 특성</span><span>{item.model.output_type === "anomaly_score_v1" ? "관측별 이상 점수" : item.model.output_type}</span></div>
              {datasetId && currentSchema?.columns && <ModelDatasetCompatibility compact model={item.model} columns={currentSchema.columns} />}
            </div>
            <div className="model-index-actions">
              {onTryModel && item.model.playground_supported && <button type="button" className={canRun ? "" : "secondary"} onClick={() => onTryModel(item.model)}>
                {canRun ? "Playground" : "Playground 정보"} <ArrowRight size={14} aria-hidden="true" /></button>}
              <button className="secondary" type="button" disabled={!canRun || blocked}
                onClick={() => onScoreModel(item.model)}>{datasetId ? "선택 데이터에 적용" : "데이터에 적용"} <ArrowRight size={14} aria-hidden="true" /></button>
              <button type="button" className="ghost" onClick={() => onOpenModel(item.model.id)}>상세</button>
            </div>
          </article>;
        })}
      </div>
      {cursor && <button type="button" className="secondary" disabled={loadingMore}
        onClick={() => void loadMore()}>모델 추가 조회</button>}
    </section>
    {onOpenTopic && <section className="model-discovery-topics" aria-labelledby="discovery-topic-heading">
      <div className="model-catalog-heading"><div><h2 id="discovery-topic-heading">분석 주제</h2><p>문제와 분석 목적에 따른 모델 탐색</p></div></div>
      {topicsError ? <p role="alert">분석 주제 조회 실패. <button type="button" className="ghost" onClick={onRetryTopics}>다시 조회</button></p>
        : topics === null ? <p role="status">분석 주제 확인 중…</p>
        : !topics.length ? <p className="muted">등록된 분석 주제가 없습니다.</p>
        : <div className="model-discovery-topic-list">{topics.map(topic =>
          <article key={topic.id} className="model-discovery-topic">
            <div><h3>{topic.name}</h3>
              <p>{topicGuides[topic.id]?.summary ?? taskGuides[topic.task_type]?.summary ?? topic.output_type}</p>
              {onOpenTask && taskGuides[topic.task_type] && <button type="button" className="ghost"
                onClick={() => onOpenTask(topic.task_type)}>{taskGuides[topic.task_type].title} ↗</button>}
            </div>
            <button type="button" className="secondary" onClick={() => onOpenTopic(topic.id)}>주제 탐색 <ArrowRight size={14} aria-hidden="true" /></button>
          </article>)}</div>}
    </section>}
  </div>;
}
