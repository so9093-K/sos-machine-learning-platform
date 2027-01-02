import { useEffect, useId, useRef, useState } from "react";
import { ArrowRight, Box, Braces, Columns3, Database, Play, Search } from "lucide-react";
import type { AnalysisTopic, ModelRevision } from "./types";
import type { MLResourceKind } from "./PlatformNavigation";
import { algorithmLabel, imputesTrainingMedian, explanationMethodLabel, formatDtype, isAnomalyScoreOutput, modelLifecycleLabel, modelOutputLabel, modelOutputSummary, modelTitle, modelVersionLabel } from "./display-format";
import { featureLabel, featureUnit, modelFeatureContext } from "./feature-presentation";
import { belongsToTopic } from "./ModelLabTaxonomy";
import { MEDIAN_REPLACEMENT_METHOD } from "./explanation-contract";
import { analysisTopicGuide } from "./ModelLabGuide";
import { modelCreatedLabel, ModelCreationEvidence } from "./ModelCreationEvidence";
import { ModelEvaluationEvidence } from "./ModelEvaluationEvidence";
import { canApplyModel, ModelOfferingPanel, type useModelOffering } from "./ModelOffering";
import { PublishedEvaluations } from "./PublishedEvaluations";
import { ModelServingPanel } from "./ModelServingPanel";
import { WorkbenchSelect } from "./WorkbenchSelect";
import { formatError, request } from "./api";
import "./model-detail.css";

type DetailView = "overview" | "io" | "evaluation" | "information" | "service";
type DetailProps = {
  model: ModelRevision;
  topics: readonly AnalysisTopic[] | null;
  offeringState: ReturnType<typeof useModelOffering>;
  datasetName: string | null;
  canRun: boolean;
  canManageModel: boolean;
  isAdministrator: boolean;
  onTryModel: (model: ModelRevision) => void;
  onModelUpdated: (model: ModelRevision) => void;
  onScoring: (modelId: string) => void;
  onOpenResource: (kind: MLResourceKind, id: string) => void;
  onOpenCatalog: () => void;
  onOpenServing: () => void;
};

function InputSchema({ model }: { model: ModelRevision }) {
  const presentation=modelFeatureContext(model);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const searchId = useId();
  const dtypes = Array.isArray(model.runtime.feature_dtypes) ? model.runtime.feature_dtypes : [];
  const rows = model.features.map((name, index) => ({
    name, index, description: featureLabel(name,presentation), meaning: model.feature_metadata?.[name]?.description, unit: featureUnit(name,presentation),
    dtype: typeof dtypes[index] === "string" ? formatDtype(dtypes[index]) : "미기록",
  }));
  const term = search.trim().toLocaleLowerCase();
  const matched = rows.filter(row => [row.name, row.description, row.meaning ?? "", row.dtype].some(value => value.toLocaleLowerCase().includes(term)));
  const size = 12;
  const count = Math.max(1, Math.ceil(matched.length / size));
  const current = Math.min(page, count - 1);
  return <section className="md-surface">
    <div className="md-section-title"><div><h3>입력 특성</h3><p>이름과 자료형을 모델 입력에 맞춰 사용합니다.</p></div>
      <span className="md-tag">{rows.length}개</span></div>
    <div className="md-toolbar">
      <label className="md-search" htmlFor={searchId}><Search size={16} aria-hidden="true" /><input id={searchId} type="search"
        aria-label="입력 특성 검색" placeholder="특성 이름 또는 자료형" value={search}
        onChange={event => { setSearch(event.target.value); setPage(0); }} /></label>
      <span className="muted" role="status">{matched.length.toLocaleString("ko-KR")}개 항목</span>
    </div>
    <div className="table-scroll md-schema-scroll" tabIndex={0} role="region" aria-label="모델 입력 특성 표">
      <table><thead><tr><th scope="col">#</th><th scope="col">특성</th><th scope="col">입력 이름</th><th scope="col">자료형</th><th scope="col">단위</th></tr></thead>
        <tbody>{matched.slice(current * size, (current + 1) * size).map(row => <tr key={row.name}>
          <td>{row.index + 1}</td><td>{row.description}{row.meaning && <small className="muted">{row.meaning}</small>}</td><td><code>{row.name}</code></td><td>{row.dtype}</td><td>{row.unit || "—"}</td>
        </tr>)}</tbody></table>
      {!matched.length && <p className="md-empty">일치하는 특성 없음</p>}
    </div>
    {count > 1 && <div className="md-pagination">
      <button type="button" className="secondary" disabled={current === 0} onClick={() => setPage(current - 1)}>이전</button>
      <span>{current + 1} / {count}</span>
      <button type="button" className="secondary" disabled={current + 1 === count} onClick={() => setPage(current + 1)}>다음</button>
    </div>}
    <p className="md-caption">컬럼 순서 무관 · 입력 특성 값 유지</p>
  </section>;
}

function ModelIO({ model, compact = false }: {
  model: ModelRevision; compact?: boolean;
}) {
  const anomaly = isAnomalyScoreOutput(model.output_type);
  return <div className="md-io">
    <article className="md-io-card">
      <div className="md-io-label"><Columns3 size={17} aria-hidden="true" /><span>입력</span></div>
      <strong className="md-io-value">{model.features.length.toLocaleString("ko-KR")}<small>개 특성</small></strong>
      <p>모델 판본의 입력 특성</p>
      {!compact && <span className="md-caption">관측 1건 × {model.features.length}개 입력 특성</span>}
    </article>
    <div className="md-io-arrow" aria-hidden="true"><ArrowRight size={22} /></div>
    <article className="md-io-card">
      <div className="md-io-label"><Braces size={17} aria-hidden="true" /><span>출력</span></div>
      <strong className="md-io-value">{modelOutputLabel(model.output_type)}</strong>
      <p>{modelOutputSummary(model)}</p>
      {!compact && <code>{anomaly ? "anomaly_score: number" : model.runtime.regression ? "predicted_value: number" : "예측 클래스 · 대상 클래스 점수"}</code>}
    </article>
  </div>;
}

/** 분류 변경은 모델 입출력과 별개의 관리 작업이다. */
function ModelTopicEditor({model, topics, onSaved}: {
  model: ModelRevision; topics: readonly AnalysisTopic[]; onSaved: (model: ModelRevision) => void;
}) {
  const [draft, setDraft] = useState(model.topic_id ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const changed = draft !== (model.topic_id ?? "");
  const known = topics.some(topic => topic.id === draft) || !draft;
  async function save() {
    if (saving || !changed || !known) return;
    setSaving(true); setError("");
    try {
      const updated = await request<ModelRevision>(`/api/ml/models/${encodeURIComponent(model.id)}/topic`, {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ topic_id: draft || null }),
      });
      onSaved(updated);
    } catch (cause) {
      setError(formatError(cause));
    } finally {
      setSaving(false);
    }
  }
  const options = [{value:"",label:"미지정"}, ...topics.map(t => ({value:t.id,label:t.name}))];
  if (model.topic_id && !topics.some(t=>t.id===model.topic_id)) {
    options.push({value:model.topic_id,label:model.topic_id});
  }
  return <form className="md-topic-editor" onSubmit={event=>{event.preventDefault();void save();}}>
    <WorkbenchSelect label="분석 주제" options={options} value={draft} onChange={setDraft} disabled={saving} />
    <button type="submit" className="secondary" disabled={saving || !changed || !known}>
      {saving ? "저장 중" : "저장"}
    </button>
    {error && <p role="alert">{error}</p>}
  </form>;
}

/** 활용 설명의 "이름: 내용" 문단을 항목별로 나누어 표시한다. 다른 형식이 섞인 설명은 입력한 그대로 표시한다. */
function UsageDescription({ text }: { text: string }) {
  const paragraphs = text.split(/\n\s*\n/).map(item => item.trim()).filter(Boolean);
  const facts = paragraphs.map(item => /^([^\n:.]{1,14}):\s+([\s\S]+)$/.exec(item));
  const first = facts.findIndex(Boolean);
  if (first < 0 || facts.slice(first).includes(null)) return <p className="md-description">{text}</p>;
  return <>{first > 0 && <p className="md-description">{paragraphs.slice(0, first).join("\n\n")}</p>}
    <dl className="md-usage-facts">{facts.slice(first).map(fact => <div key={fact![1]}><dt>{fact![1]}</dt><dd>{fact![2]}</dd></div>)}</dl></>;
}

export function ModelDetail({ model, topics, offeringState, datasetName, canRun,
  canManageModel, isAdministrator, onTryModel, onModelUpdated, onScoring, onOpenResource, onOpenCatalog, onOpenServing }: DetailProps) {
  const [view, setView] = useState<DetailView>("overview");
  const tabsId = useId();
  const { offering, error, loading, reload, accept } = offeringState;
  const available = offering !== null && !loading && !error && canApplyModel(offering);
  const manage = canManageModel && (offering?.owned === true || isAdministrator);
  const manageServing = manage && Boolean(offering) && !error && !loading;
  const matchedTopic = topics?.find(item => belongsToTopic(model, item));
  const guide = matchedTopic && analysisTopicGuide(matchedTopic);
  const anomaly = isAnomalyScoreOutput(model.output_type);
  const title = modelTitle(model);
  const usage = model.usage_description?.trim();
  const published = offering?.published_evaluations ?? [];
  // 평가는 판정 기준을 적용한 결과다. 값 예측 모델의 오차는 모델 정보와 분석 결과에 표시한다.
  const evaluationTab: [DetailView,string][] = model.runtime.regression ? [] : [["evaluation", "평가"]];
  const tabs: ReadonlyArray<[DetailView,string]> = [
    ["overview", "개요"], ["io", "입출력"], ...evaluationTab, ["information", "모델 정보"],
    ["service", manage ? "연동 및 관리" : "서비스 연동"],
  ];
  const lifecycle = model.new_work_block_reason ? modelLifecycleLabel(model) : null;
  const [modelInfoError, setModelInfoError] = useState("");
  const refreshVersion = useRef(0);
  useEffect(() => () => { refreshVersion.current += 1; }, []);

  /** 제공 정보는 관리용 응답이다. 표시 이름·활용 설명은 변경 뒤 모델 조회의 권한별 투영을 다시 읽는다. */
  async function refreshModelInfo() {
    const version = ++refreshVersion.current;
    setModelInfoError("");
    try {
      const updated = await request<ModelRevision>(`/api/ml/models/${encodeURIComponent(model.id)}`);
      if (version === refreshVersion.current) onModelUpdated(updated);
    } catch (cause) {
      if (version === refreshVersion.current) setModelInfoError(formatError(cause));
    }
  }
  function refreshOfferingAndModel() {
    reload();
    void refreshModelInfo();
  }
  return <div className="md-page">
    <header className="md-header">
      <div className="md-identity">
        <span className="md-model-icon"><Box size={26} aria-hidden="true" /></span>
        <div><div className="md-heading-line"><h2>{title}</h2><span className="md-tag">{modelVersionLabel(model)}</span></div>
          <div className="md-meta">{matchedTopic && <span>{matchedTopic.name}</span>}<span>{algorithmLabel(model.algorithm)}</span><span>{modelCreatedLabel(model)} 모델</span>
          {lifecycle && <span className="md-status-blocked">{lifecycle}</span>}
          {offering?.offered && !lifecycle && <span className="md-status-available">제공 중</span>}</div></div>
      </div>
      <div className="md-actions">
        <button type="button" disabled={!model.playground_supported || !available}
          onClick={() => onTryModel(model)}><Play size={16} aria-hidden="true" /> Playground</button>
        <button type="button" className="secondary" disabled={!canRun || !available}
          onClick={() => onScoring(model.id)}><Database size={16} aria-hidden="true" /> 데이터 분석</button>
      </div>
    </header>
    {(error || loading || lifecycle || !canRun || (offering && !available)) &&
      <div className="md-status-line" role={error ? "alert" : "status"}>
        {error ? <><span>모델 상태 조회 실패 · {error}</span><button className="secondary" type="button" onClick={refreshOfferingAndModel}>다시 조회</button></>
          : loading ? "모델 상태 조회 중"
          : lifecycle ? "새 실행 불가 · 기존 결과 조회"
          : offering && !available ? "이 모델의 새 실행 제한"
          : !canRun ? "조회 전용 계정" : null}
      </div>}
    {modelInfoError && <div className="md-status-line" role="alert">
      <span>모델 정보 갱신 실패 · {modelInfoError}</span>
      <button className="secondary" type="button" onClick={() => void refreshModelInfo()}>모델 정보 다시 조회</button>
    </div>}
    <nav className="md-tabs" role="tablist" aria-label="모델 상세 영역">
      {tabs.map(([key,label], index) => <button type="button" key={key} id={tabsId+"-"+key} role="tab"
        aria-selected={view === key} aria-controls={tabsId+"-panel"} tabIndex={view === key ? 0 : -1}
        onClick={() => setView(key)} onKeyDown={event => {
          const direction = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
          const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1
            : direction ? (index + direction + tabs.length) % tabs.length : -1;
          if (next < 0) return;
          event.preventDefault(); setView(tabs[next][0]); document.getElementById(tabsId+"-"+tabs[next][0])?.focus();
        }}>{label}{key === "evaluation" && published.length > 0 && <span className="md-tab-count">{published.length}</span>}</button>)}
    </nav>
    <div className="md-content" id={tabsId+"-panel"} role="tabpanel" aria-labelledby={tabsId+"-"+view} tabIndex={0}>
      {view === "overview" && <>
        {usage && <section className="md-surface"><h3>활용 목적</h3><UsageDescription text={usage} /></section>}
        <section className="md-surface">
          <div className="md-section-title"><h3>입출력 구조</h3>
            <button type="button" className="ghost" onClick={() => setView("io")}>입출력 상세 <ArrowRight size={15} aria-hidden="true" /></button></div>
          <ModelIO model={model} compact />
        </section>
        {matchedTopic && guide && <section className="md-surface">
          <div className="md-section-title"><div><h3>주제 활용 예시</h3><p>{matchedTopic.name}</p></div>
            </div>
          <p className="md-topic-summary">{guide.summary}</p>
          <div className="md-use-grid">{guide.uses.map((item,index) =>
            <article key={item.title}><span className="md-use-index">{String(index+1).padStart(2,"0")}</span>
              <strong>{item.title}</strong><p>{item.text}</p></article>)}</div>
        </section>}
      </>}
      {view === "io" && <>
        <section className="md-surface"><div className="md-section-title"><h3>입출력 구조</h3></div>
          <ModelIO model={model} />

          {imputesTrainingMedian(model) && <p className="md-caption">결측 입력: 학습 중앙값으로 대체</p>}
          {model.runtime.classification && <p className="md-caption">분류 클래스: {model.runtime.classification.labels.join(" · ")} · 대상 클래스 기준 {model.runtime.classification.threshold.toFixed(4)}</p>}
          {anomaly && <p className="md-caption">같은 모델의 점수를 비교해 검토 순서를 정합니다. 판정은 분석 결과에서 별도 기준으로 설정합니다.</p>}
        </section>
        <InputSchema model={model} />
        {model.explanation_methods.length > 0 && <section className="md-surface"><h3>결과 해석</h3><ul className="md-methods">
          {model.explanation_methods.map(method => <li key={method}>{explanationMethodLabel(method)}{method === MEDIAN_REPLACEMENT_METHOD ? " · API" : ""}</li>)}</ul></section>}
      </>}
      {view === "evaluation" && <>
        {published.length > 0 && <section className="md-surface">
          <div className="md-section-title"><div><h3>모델 평가</h3><p>데이터 및 판정 조건별 결과</p></div><span className="md-tag">{published.length}건</span></div>
          <PublishedEvaluations items={published} />
        </section>}
        <section className="md-surface">
          <ModelEvaluationEvidence key={model.id} modelId={model.id} onOpenResource={onOpenResource}
            isAdministrator={isAdministrator} />
        </section>
      </>}
      {view === "information" && <>
        <section className="md-surface">
          <div className="md-section-title"><h3>분석 주제</h3></div>
          {manage && topics && model.lifecycle_state === "Active"
            ? <ModelTopicEditor key={model.id + ":" + (model.topic_id ?? "")} model={model} topics={topics}
                onSaved={updated => { refreshVersion.current += 1; setModelInfoError(""); onModelUpdated(updated); }} />
            : <p>{matchedTopic?.name ?? (model.topic_id ? model.topic_id : "미지정")}</p>}
        </section>
        <section className="md-surface">
          <ModelCreationEvidence model={model} datasetName={datasetName} />
        </section>
      </>}
      {view === "service" && <>
        <section className="md-surface">
          <ModelServingPanel key={model.id} model={model} canManage={manageServing} onOpenServing={onOpenServing} />
        </section>
        <section className="md-surface">
          <ModelOfferingPanel model={model} offering={offering} error={error} loading={loading} canManage={manage}
            onRetry={refreshOfferingAndModel} onSaved={value => {
              accept(value);
              reload();
              if (value.title !== offering?.title || value.description !== offering?.description) void refreshModelInfo();
            }} onOpenCatalog={onOpenCatalog} />
        </section>
      </>}
    </div>
  </div>;
}
