import { useEffect, useId, useState } from "react";
import { formatError, request } from "./api";
import type { AnalysisTopic, DatasetColumns, ModelOffering, ModelOfferingPage, ModelRevision } from "./types";
import { checkModelDatasetInput, ModelDatasetCompatibility } from "./ModelDatasetCompatibility";
import { algorithmLabel, formatRecordedAt, modelVersionLabel } from "./display-format";
import { isTopicCompatible } from "./ModelLabTaxonomy";
import { topicGuides, taskGuides } from "./ModelLabGuide";

/** 모델 활용의 진입점. 개발·배포 과정이 제공한 모델 판본의 목적과 입력 조건을 먼저 보인다.
 *
 * 분석 주제 화면은 `accepts`로 해당 주제의 입력 계약에 맞는 판본만 보인다.
 */
export function ModelCatalog({ onOpenModel, onScoreModel, onTryModel, canRun = false, datasetId = "", datasetName, onClearDataset,
  title = "제공 모델", accepts, emptyMessage, topics = null, topicsError = "", onRetryTopics, onOpenTopic, onOpenTask }: {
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
  const [items, setItems] = useState<ModelOffering[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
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
  const shown = accepts ? items.filter(item => accepts(item.model)) : items;
  useEffect(() => {
    let active = true;
    setLoading(true); setError("");
    void request<ModelOfferingPage>("/api/ml/offered-models?limit=50")
      .then(page => { if (active) { setItems(page.items); setCursor(page.next_cursor ?? null); } })
      .catch(cause => { if (active) setError(formatError(cause)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [revision]);
  async function loadMore() {
    if (!cursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await request<ModelOfferingPage>(
        "/api/ml/offered-models?limit=50&cursor=" + encodeURIComponent(cursor));
      setItems(previous => [...previous, ...page.items.filter(item =>
        !previous.some(entry => entry.model.id === item.model.id))]);
      setCursor(page.next_cursor ?? null);
    } catch (cause) { setError(formatError(cause)); }
    finally { setLoadingMore(false); }
  }
  return <div className="model-discovery">
    <section className="panel model-version-panel" aria-labelledby="offered-models-heading">
    <div className="panel-head"><div><h2 id="offered-models-heading">{title}</h2>
      <p>모델의 활용 목적을 확인하고 직접 체험하거나 데이터에 적용합니다.</p></div>
      <div className="actions">
        <button type="button" className="secondary" onClick={() => setRevision(x => x + 1)}>새로고침</button>
      </div>
    </div>
    {!canRun && <p className="hint">조회 전용 · 모델 설명과 입력 조건을 확인할 수 있습니다. 데이터 적용에는 작업 실행 권한이 필요합니다.</p>}
    {datasetId && <div className="model-dataset-context">
      <strong>선택 데이터 · {datasetName || "선택한 데이터"}</strong>
      <p className="hint">입력 항목의 이름과 자료형을 비교합니다. 성능과 업무 적합성은 별도 확인이 필요합니다.</p>
      {onClearDataset && <>
        <button type="button" className="secondary" onClick={onClearDataset}>데이터 선택 해제</button>
        <p className="hint">선택 해제 후 다른 데이터로 분석할 수 있습니다.</p>
      </>}
      {!currentSchema?.columns && !currentSchema?.error && <p role="status">데이터 구조 확인 중…</p>}
      {currentSchema?.error && <p role="alert">데이터 구조 조회 실패 · {currentSchema.error}</p>}
    </div>}
    {loading && <p role="status">사용할 수 있는 모델을 조회하고 있습니다.</p>}
    {error && <p role="alert">{error}</p>}
    {!loading && !error && shown.length === 0 &&
      <p className="muted">{cursor ? "현재 불러온 목록에 해당 모델이 없습니다. 모델을 더 불러와 확인하세요."
        : emptyMessage ?? "아직 준비된 모델이 없습니다. 모델이 제공되면 이곳에서 선택해 데이터에 적용할 수 있습니다."}</p>}
    <div className="model-version-list">
      {shown.map(item => <article className="model-version-row" key={item.model.id}
        aria-labelledby={`${headingPrefix}-${item.model.id}`} aria-describedby={`${headingPrefix}-${item.model.id}-purpose`}>
        <div className="model-version-identity">
          <h3 id={`${headingPrefix}-${item.model.id}`} className="model-discovery-name">
            {topics?.find(topic => isTopicCompatible(item.model, topic))?.name ?? algorithmLabel(item.model.algorithm)}
          </h3>
          <p id={`${headingPrefix}-${item.model.id}-purpose`} className="model-offering-description model-offering-purpose">{item.description}</p>
          <small>{algorithmLabel(item.model.algorithm)} · {modelVersionLabel(item.model)} · 제공 {formatRecordedAt(item.offered_at)}</small>
          {datasetId && currentSchema?.columns && <ModelDatasetCompatibility compact model={item.model} columns={currentSchema.columns} />}
        </div>
        <div className="model-index-actions">
          {onTryModel && <button type="button" onClick={() => onTryModel(item.model)}>Playground →</button>}
          <button className="secondary" type="button" disabled={!canRun || Boolean(datasetId &&
            (!currentSchema?.columns || !checkModelDatasetInput(item.model, currentSchema.columns).ready))}
            onClick={() => onScoreModel(item.model)}>{datasetId ? "선택 데이터에 적용 →" : "데이터에 적용 →"}</button>
          <button type="button" className="secondary" onClick={() => onOpenModel(item.model.id)}>모델 상세</button>
        </div>
      </article>)}
    </div>
    {cursor && <button type="button" className="secondary" disabled={loadingMore}
      onClick={() => void loadMore()}>모델 추가 조회</button>}
    </section>
    {onOpenTopic && <section className="model-discovery-topics" aria-labelledby="discovery-topic-heading">
      <h2 id="discovery-topic-heading">분석 주제</h2>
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
            <button type="button" className="secondary" onClick={() => onOpenTopic(topic.id)}>주제 탐색 →</button>
          </article>)}</div>}
    </section>}
  </div>;
}
