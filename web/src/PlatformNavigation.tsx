import { useCallback, useEffect, useId, useRef, useState } from "react";
import { House, Database, SlidersHorizontal, Boxes, ChartNoAxesCombined, History, Server, HardDrive, ShieldCheck } from "lucide-react";
import type { ModelLabTree } from "./ModelLabTaxonomy";
import type { TaxonomyLinks } from "./ModelLabGuide";
import { isObservationId, type SourceObservation } from "./observation-source";

export type WorkspaceTab =
  | "overview" | "understanding" | "preview" | "profile" | "preparation"
  | "learning" | "task" | "topic" | "ml" | "playground" | "scoring" | "policies" | "evaluations"
  | "jobs" | "ml-jobs" | "serving" | "storage" | "audit";

export type MLResourceKind = "model" | "scoring" | "policy" | "evaluation" | "explanation";
export type ResourceRoute = { kind: MLResourceKind; id: string } | null;
export type MLNavigationContext = {
  datasetId?: string; modelId?: string; scoringId?: string; observationRow?: number;
  datasetObservation?: SourceObservation;
  /** 입력값은 URL에 기록하지 않고 현재 작업 공간에서만 유지한다. */
  datasetDraftToken?: string;
  /** 점수 순위 탐색에서 가져온 판정 목표와 평가할 기준 판본. */
  alertFraction?: number; policyId?: string;
  dataJobId?: string;
  mlJobId?: string;
  playgroundJobId?: string;
  dataJobKind?: "data" | "exploration";
  preparationFocus?: "observation";
  /** 학습 유형·분석 과제 화면의 분류 ID. */
  taxonomyId?: string;
  /** 분석 주제 화면의 주제 ID(카탈로그 ID, 예: activity_anomaly). 주소에는 하이픈으로 표기한다. */
  topicId?: string;
};
const topicSlug = (topicId: string) => topicId.replace(/_/g, "-");
type WorkspaceRoute = {
  tab: WorkspaceTab; resource: ResourceRoute; context: MLNavigationContext;
};

const DATASET_CONTEXT_TABS: ReadonlyArray<WorkspaceTab> = ["ml", "topic", "playground", "scoring", "learning", "task"];

const DATA_TABS: ReadonlyArray<WorkspaceTab> = ["understanding", "preparation", "preview", "profile", "jobs"];
const TAXONOMY_TABS: ReadonlyArray<WorkspaceTab> = ["learning", "task"];

function isDecisionTab(tab: WorkspaceTab): boolean {
  return tab === "policies" || tab === "evaluations";
}

function inputDatasetContext(params: URLSearchParams): MLNavigationContext {
  return params.get("dataset") ? { datasetId: params.get("dataset")! } : {};
}

function contextAt(tab: WorkspaceTab, search: string): MLNavigationContext {
  const params = new URLSearchParams(search);
  if (tab === "ml") return inputDatasetContext(params);
  if (tab === "topic" || tab === "playground") {
    const row = params.get("row");
    const scoringId = params.get("scoring");
    const datasetId = params.get("dataset");
    const version = params.get("dataVersion");
    const column = params.get("observationColumn");
    const value = params.get("observation");
    const datasetObservation = datasetId && version && column && value && isObservationId(value)
      ? {datasetId,version,column,value} : undefined;
    const observationRow = row !== null && /^\d+$/.test(row) ? Number(row) : NaN;
    return { ...inputDatasetContext(params),
      ...(params.get("model") ? { modelId: params.get("model")! } : {}),
      ...(tab === "playground" && params.get("topic") ? { topicId: params.get("topic")! } : {}),
      ...(tab === "playground" && scoringId && Number.isSafeInteger(observationRow)
        ? { scoringId, observationRow }
        : tab === "playground" && params.get("experiment") ? { playgroundJobId: params.get("experiment")! }
        : datasetObservation ? {datasetObservation}
        : tab === "playground" && params.get("datasetDraft") ? {datasetDraftToken:params.get("datasetDraft")!} : {}) };
  }
  if (DATA_TABS.includes(tab)) {
    return { datasetId: params.get("dataset") ?? "",
      // 모델 입력을 맞추려고 데이터 준비로 온 경우에만 적용할 모델이 남는다.
      ...(params.get("model") ? { modelId: params.get("model")! } : {}),
      ...(tab === "preparation" && params.get("focus")==="observation" ? {preparationFocus:"observation" as const} : {}),
      ...(tab === "jobs" && params.get("job") ? {
        dataJobId: params.get("job")!,
        dataJobKind: params.get("type") === "exploration" ? "exploration" as const : "data" as const,
      } : {}) };
  }
  if (tab === "ml-jobs") return params.get("job") ? { mlJobId: params.get("job")! } : {};
  if (tab === "scoring") return { modelId: params.get("model") ?? "", ...inputDatasetContext(params) };
  if (isDecisionTab(tab)) {
    const fraction = Number(params.get("fraction"));
    return { scoringId: params.get("scoring") ?? "",
      ...(tab === "policies" && fraction > 0 && fraction < 1 ? { alertFraction: fraction } : {}),
      ...(tab === "evaluations" && params.get("policy") ? { policyId: params.get("policy")! } : {}) };
  }
  return {};
}

export function contextPath(tab: WorkspaceTab, context: MLNavigationContext): string {
  const params = new URLSearchParams();
  if (DATA_TABS.includes(tab) && context.datasetId) params.set("dataset", context.datasetId);
  if (tab === "preparation" && context.preparationFocus === "observation") params.set("focus", "observation");
  if (tab === "ml-jobs" && context.mlJobId) params.set("job", context.mlJobId);
  if (tab === "jobs" && context.dataJobId) {
    params.set("job", context.dataJobId);
    if (context.dataJobKind === "exploration") params.set("type", "exploration");
  }
  if ((tab === "scoring" || tab === "topic" || tab === "playground" || DATA_TABS.includes(tab)) && context.modelId) {
    params.set("model", context.modelId);
  }
  if (isDecisionTab(tab) && context.scoringId) params.set("scoring", context.scoringId);
  if (tab === "policies" && context.scoringId && context.alertFraction && context.alertFraction > 0 && context.alertFraction < 1)
    params.set("fraction", String(context.alertFraction));
  if (tab === "evaluations" && context.scoringId && context.policyId) params.set("policy", context.policyId);
  if (tab === "playground" && context.topicId) params.set("topic", context.topicId);
  if (tab === "playground" && context.scoringId && context.observationRow !== undefined &&
      Number.isSafeInteger(context.observationRow) && context.observationRow >= 0) {
    params.set("scoring", context.scoringId); params.set("row", String(context.observationRow));
  } else if (tab === "playground" && context.playgroundJobId) params.set("experiment", context.playgroundJobId);
  else if ((tab === "playground" || tab === "topic") && context.datasetObservation &&
      context.datasetId===context.datasetObservation.datasetId && isObservationId(context.datasetObservation.value)) {
    params.set("dataVersion",context.datasetObservation.version);
    params.set("observationColumn",context.datasetObservation.column);
    params.set("observation",context.datasetObservation.value);
  } else if (tab === "playground" && context.datasetDraftToken) params.set("datasetDraft",context.datasetDraftToken);
  if (context.datasetId && DATASET_CONTEXT_TABS.includes(tab)) params.set("dataset", context.datasetId);
  const base = TAXONOMY_TABS.includes(tab) && context.taxonomyId
    ? `${paths[tab]}/${encodeURIComponent(context.taxonomyId)}`
    : tab === "topic" ? context.topicId ? `${paths.topic}/${encodeURIComponent(topicSlug(context.topicId))}` : paths.ml
    : paths[tab];
  return base + (params.size ? "?" + params.toString() : "");
}

const paths: Record<WorkspaceTab, string> = {
  overview: "/", understanding: "/data", preview: "/data/query",
  profile: "/data/profile", preparation: "/data/prepare",
  learning: "/learning-types", task: "/tasks",
  topic: "/topics", ml: "/models", playground: "/playground",
  scoring: "/scoring", policies: "/policies",
  evaluations: "/evaluations",
  jobs: "/activity/jobs", "ml-jobs": "/activity/ml", serving: "/operations/serving", storage: "/operations/storage", audit: "/operations/audit",
};
const resourcePaths: Record<MLResourceKind, { base: string; tab: WorkspaceTab }> = {
  model: { base: "/models", tab: "ml" },
  scoring: { base: "/scoring/results", tab: "scoring" },
  policy: { base: "/policies", tab: "policies" },
  evaluation: { base: "/evaluations", tab: "evaluations" },
  explanation: { base: "/explanations", tab: "scoring" },
};
function resultObservationContext(search:string):MLNavigationContext {
  const value=new URLSearchParams(search).get("row");
  const row=value!==null&&/^\d+$/.test(value)?Number(value):NaN;
  return Number.isSafeInteger(row)?{observationRow:row}:{};
}
export function resourcePath(kind: MLResourceKind, id: string, context: MLNavigationContext = {}): string {
  const path = `${resourcePaths[kind].base}/${encodeURIComponent(id)}`;
  const params = new URLSearchParams();
  if (context.datasetId && kind === "model") params.set("dataset", context.datasetId);
  if(kind==="scoring" && context.observationRow!==undefined && Number.isSafeInteger(context.observationRow) && context.observationRow>=0) params.set("row",String(context.observationRow));
  return path + (params.size ? "?" + params.toString() : "");
}

export function routeAt(pathname: string, search: string): WorkspaceRoute {
  if (pathname.startsWith(paths.topic + "/")) {
    const slug = pathname.slice(paths.topic.length + 1);
    if (slug && !slug.includes("/")) {
      try {
        return { tab: "topic", resource: null, context: { ...contextAt("topic", search),
          topicId: decodeURIComponent(slug).replace(/-/g, "_") } };
      } catch { /* 잘못 인코딩된 URL은 기본 화면으로 돌린다. */ }
    }
  }
  for (const tab of TAXONOMY_TABS) {
    if (pathname.startsWith(paths[tab] + "/")) {
      const id = pathname.slice(paths[tab].length + 1);
      if (id && !id.includes("/")) {
        try { return { tab, resource: null, context: { ...inputDatasetContext(new URLSearchParams(search)), taxonomyId: decodeURIComponent(id) } }; }
        catch { /* 잘못 인코딩된 URL은 기본 화면으로 돌린다. */ }
      }
    }
  }
  for (const [kind, config] of Object.entries(resourcePaths) as
      Array<[MLResourceKind, { base: string; tab: WorkspaceTab }]>) {
    if (pathname.startsWith(config.base + "/")) {
      const id = pathname.slice(config.base.length + 1);
      if (id && !id.includes("/")) {
        try { return { tab: config.tab, resource: { kind, id: decodeURIComponent(id) },
          context: kind === "model" ? inputDatasetContext(new URLSearchParams(search)) : kind === "scoring" ? resultObservationContext(search) : {} }; }
        catch { break; }
      }
    }
  }
  if (pathname === paths.topic) return { tab: "ml", resource: null, context: inputDatasetContext(new URLSearchParams(search)) };
  const tab = (Object.keys(paths) as WorkspaceTab[]).find(key => paths[key] === pathname);
  return { tab: tab ?? "overview", resource: null,
    context: contextAt(tab ?? "overview", search) };
}

/** 화면 주소 전체(경로·쿼리)에서 탐색 상태를 읽는다. 주제 ID처럼 경로에 있는 문맥도 함께 읽는다. */
export function routeFromPath(path: string): WorkspaceRoute {
  const url = new URL(path, "http://sos.local");
  return routeAt(url.pathname, url.search);
}

/** 독립 화면 간에 목적과 관련된 선택만 전달한다. 같은 주제 화면 안의 이동은 주제를 유지한다. */
export function nextNavigationContext(previous: WorkspaceRoute, tab: WorkspaceTab): MLNavigationContext {
  const next = nextContext(previous, tab);
  return tab === "topic" && previous.tab === "topic" && previous.context.topicId
    ? { ...next, topicId: previous.context.topicId } : next;
}

function nextContext(previous: WorkspaceRoute, tab: WorkspaceTab): MLNavigationContext {
  // 결과 상세에서 모델 영역 탭을 직접 선택해도 이미 확인한 리소스를 전달한다.
  if (previous.resource?.kind === "scoring" && isDecisionTab(tab)) {
    return { scoringId: previous.resource.id };
  }
  if (previous.resource?.kind === "model" && (tab === "scoring" || tab === "playground")) {
    return { modelId: previous.resource.id, ...(previous.context.datasetId ? { datasetId: previous.context.datasetId } : {}) };
  }
  const { datasetId, modelId } = previous.context;
  if (modelId && ["topic", "playground", "scoring"].includes(previous.tab) &&
      (tab === "scoring" || tab === "playground")) return { modelId, ...(datasetId ? { datasetId } : {}) };
  if (DATA_TABS.includes(tab) && DATA_TABS.includes(previous.tab)) {
    return { ...(datasetId ? { datasetId } : {}), ...(modelId ? { modelId } : {}) };
  }
  // 모델 입력을 맞추던 데이터 화면에서 적용 화면으로 돌아가면 같은 모델을 잇는다.
  // 반대 방향은 명시적인 데이터 준비 이동에서만 모델 문맥을 만든다.
  if (modelId && DATA_TABS.includes(previous.tab) && (tab === "topic" || tab === "scoring")) {
    return { modelId, ...(datasetId ? { datasetId } : {}) };
  }
  if (previous.context.datasetId &&
      ((DATASET_CONTEXT_TABS.includes(tab) && (DATA_TABS.includes(previous.tab) || DATASET_CONTEXT_TABS.includes(previous.tab))) ||
       (DATA_TABS.includes(tab) && DATASET_CONTEXT_TABS.includes(previous.tab)))) {
    return { datasetId: previous.context.datasetId };
  }
  if (isDecisionTab(tab) && isDecisionTab(previous.tab)) {
    return { scoringId: previous.context.scoringId };
  }
  return {};
}

/** 탭과 불변 결과 주소를 같은 탐색 상태로 유지한다. */
export function useWorkspaceNavigation() {
  const [route, setRoute] = useState(
    () => routeAt(window.location.pathname, window.location.search));
  const current = useRef(route);
  useEffect(() => {
    const sync = () => {
      current.current = routeAt(window.location.pathname, window.location.search);
      setRoute(current.current);
      requestAnimationFrame(() => document.getElementById("sos-page-heading")?.focus());
    };
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, []);
  const update = useCallback((next: WorkspaceRoute, path: string) => {
    if (window.location.pathname + window.location.search !== path) {
      window.history.pushState(null, "", path);
    }
    current.current = next;
    setRoute(next);
    requestAnimationFrame(() => document.getElementById("sos-page-heading")?.focus());
  }, []);
  const navigateWithContext = useCallback((tab: WorkspaceTab, context: MLNavigationContext) => {
    const path = contextPath(tab, context);
    update(routeFromPath(path), path);
  }, [update]);
  const navigate = useCallback((target: WorkspaceTab | ((previous: WorkspaceTab) => WorkspaceTab)) => {
    const previous = current.current;
    const tab = typeof target === "function" ? target(previous.tab) : target;
    const context = nextNavigationContext(previous, tab);
    const path = contextPath(tab, context);
    update(routeFromPath(path), path);
  }, [update]);
  const selectContext = useCallback((context: MLNavigationContext) => {
    const previous = current.current;
    if (previous.resource) return;
    const path = contextPath(previous.tab, context);
    // 같은 화면의 선택도 경로의 문맥(예: 주제 ID)을 잃지 않도록 주소 전체로 다시 읽는다.
    const parsed = routeFromPath(path).context;
    // 사용자가 확인한 Dataset/Model/Scoring 선택은 뒤로 가기로 복원할 수 있어야 한다.
    // 입력 한 글자마다 호출하지 않으며, 같은 화면의 선택은 헤더 포커스를 움직이지 않는다.
    if (window.location.pathname + window.location.search !== path) {
      window.history.pushState(null, "", path);
    }
    const next = { ...previous, context: parsed };
    current.current = next;
    setRoute(next);
  }, [update]);
  const openResource = useCallback((kind: MLResourceKind, id: string, observationRow?:number) => {
    if (!id) return;
    const previous = current.current;
    const context: MLNavigationContext = kind === "model" && previous.context.datasetId
      ? { datasetId: previous.context.datasetId } : kind==="scoring"&&observationRow!==undefined?{observationRow}:{};
    update({ tab: resourcePaths[kind].tab, resource: { kind, id }, context },
      resourcePath(kind, id, context));
  }, [update]);
  return { tab: route.tab, resource: route.resource, context: route.context,
    navigate, navigateWithContext, selectContext, openResource };
}

type NavItem = { tab: WorkspaceTab; label: string };
const navIcons = {
  overview: House, understanding: Database, preparation: SlidersHorizontal,
  ml: Boxes, scoring: ChartNoAxesCombined, jobs: History, serving: Server,
  storage: HardDrive, audit: ShieldCheck,
} as const;
// 실제 자원으로의 직접 이동과 분석 분류 탐색을 함께 제공한다.
const groups: ReadonlyArray<{ title: string; items: NavItem[]; taxonomy?: boolean }> = [
  { title: "", items: [{ tab: "overview", label: "홈" }] },
  { title: "데이터", items: [
    { tab: "understanding", label: "데이터 탐색" },
    { tab: "preparation", label: "데이터 준비" },
  ] },
  { title: "모델 및 분석", taxonomy: true, items: [{ tab: "ml", label: "모델 탐색" },
    { tab: "scoring", label: "분석 결과" }] },
  { title: "활동", items: [{ tab: "jobs", label: "작업 이력" }] },
  { title: "운영", items: [
    { tab: "serving", label: "추론 서비스" },
    { tab: "storage", label: "저장소 상태" },
    { tab: "audit", label: "보안 감사" },
  ] },
];

const modelTools: ReadonlyArray<NavItem> = [
  { tab: "scoring", label: "관측값 탐색" },
  { tab: "policies", label: "판정 기준" },
  { tab: "evaluations", label: "평가" },
];
export function isModelsArea(tab: WorkspaceTab): boolean {
  return ["ml", ...modelTools.map(item => item.tab)].includes(tab);
}

/** 모델 적용 이후의 결과 도구는 모델 활용 문맥 안에서 제공한다. */
export function ModelAreaNavigation({ active, context, resource, onNavigate, onOpenScoring }: {
  active: WorkspaceTab;
  context: MLNavigationContext;
  resource: ResourceRoute;
  onNavigate: (tab: WorkspaceTab) => void;
  onOpenScoring?: (id: string) => void;
}) {
  const scoringId = resource?.kind === "scoring" ? resource.id : context.scoringId;
  const link = (item: NavItem, current: boolean) => <a key={item.tab}
    href={item.tab === "scoring" && scoringId ? resourcePath("scoring", scoringId)
      : contextPath(item.tab, scoringId && isDecisionTab(item.tab) ? { scoringId }
        : nextNavigationContext({ tab: active, resource, context }, item.tab))}
    aria-current={current ? "page" : undefined} className="model-area-link"
    onClick={event => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      if (item.tab === "scoring" && scoringId && onOpenScoring) onOpenScoring(scoringId);
      else onNavigate(item.tab);
    }}>{item.label}</a>;
  // 분석 전에는 결과 도구를 숨기고 결과 상세에서 해당 점수를 연결한다.
  if (active === "ml" || (active === "scoring" && !resource)) return null;
  return <nav className="model-area-navigation model-tools" aria-label="모델 적용과 결과 도구">
    {modelTools.map(item => link(item, active === item.tab && resource?.kind !== "explanation"))}
  </nav>;
}

/** 영역별 진입점은 내부 결과가 없어도 언제나 탐색 가능하다. */
export function PlatformNavigation({ active, onNavigate, canInspectStorage, canViewAudit, canViewDataset = true,
  canPrepareData = true, canManageServing = false, context = {}, resource = null, taxonomy }: {
  active: WorkspaceTab;
  onNavigate: (tab: WorkspaceTab) => void;
  canInspectStorage: boolean;
  canViewAudit: boolean;
  canViewDataset?: boolean;
  canPrepareData?: boolean;
  canManageServing?: boolean;
  context?: MLNavigationContext;
  resource?: ResourceRoute;
  taxonomy?: { tree: ModelLabTree; loading: boolean; error: string; onRetry: () => void; links: TaxonomyLinks };
}) {
  const hrefFor = (tab: WorkspaceTab) => contextPath(tab,
    nextNavigationContext({ tab: active, resource, context }, tab));
  const isCurrent = (tab: WorkspaceTab) =>
    tab === "understanding" ? ["understanding", "preview", "profile"].includes(active)
      : tab === "ml" ? active === "ml" || (active === "playground" && !context.topicId)
      : tab === "scoring" ? ["scoring", "policies", "evaluations"].includes(active)
      : tab === "jobs" ? ["jobs", "ml-jobs"].includes(active) : active === tab;
  // 실행할 수 없는 기능의 메뉴는 표시하지 않는다. 서버 권한 검사는 별도로 유지된다.
  const visible = (item: NavItem) =>
    item.tab === "serving" ? canManageServing
      : item.tab === "storage" ? canInspectStorage
      : item.tab === "audit" ? canViewAudit
      : item.tab === "preparation" ? canViewDataset && canPrepareData
      : canViewDataset;
  return <nav className="global-nav platform-nav" aria-label="플랫폼 메뉴">
    {groups.filter(group => group.items.some(visible))
      .map(group => <div className="platform-nav-group" key={group.title}>
      {group.title && <span className="section-title">{group.title}</span>}
      {group.items.filter(visible).map(item => <a key={item.tab} href={hrefFor(item.tab)}
        className="workspace-link" aria-current={isCurrent(item.tab) ? "page" : undefined}
        onClick={event => {
          if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          onNavigate(item.tab);
        }}>
        {(() => { const Icon = navIcons[item.tab as keyof typeof navIcons]; return Icon ? <Icon size={16} strokeWidth={1.7} aria-hidden="true" /> : null; })()}
        <span>{item.label}</span>
      </a>)}
      {group.taxonomy && taxonomy && canViewDataset && <TopicNavigation
        tree={taxonomy.tree} loading={taxonomy.loading} error={taxonomy.error}
        onRetry={taxonomy.onRetry} links={taxonomy.links} active={active} context={context} resource={resource} />}
    </div>)}
  </nav>;
}

/** 접기 버튼과 실제 링크를 분리해 키보드·보조 기술에서도 같은 탐색을 제공한다. */
function TopicNavigation({ tree, loading, error, onRetry, links, active, context, resource }: {
  tree: ModelLabTree; loading: boolean; error: string; onRetry: () => void; links: TaxonomyLinks;
  active: WorkspaceTab; context: MLNavigationContext; resource: ResourceRoute;
}) {
  const prefix = useId();
  const [closed, setClosed] = useState<Record<string, boolean>>({});
  const selectedLearning = tree.find(group => group.id === context.taxonomyId ||
    group.tasks.some(task => task.id === context.taxonomyId || task.topics.some(topic => topic.id === context.topicId)));
  const selectedTask = selectedLearning?.tasks.find(task => task.id === context.taxonomyId ||
    task.topics.some(topic => topic.id === context.topicId));
  const toggle = (key: string, expanded: boolean) => setClosed(previous => ({ ...previous, [key]: expanded }));
  useEffect(() => {
    // 주소로 선택된 주제의 조상은 자동으로 드러낸다. 사용자의 현재 접기 조작은 유지한다.
    setClosed(previous => ({
      ...previous, ...(selectedLearning ? { ["learning:" + selectedLearning.id]: false } : {}),
      ...(selectedTask ? { ["task:" + selectedTask.id]: false } : {}),
    }));
  }, [active, context.topicId, context.taxonomyId, selectedLearning?.id, selectedTask?.id]);
  const link = (tab: "learning" | "task" | "topic", id: string, label: string) => {
    const next = { ...nextNavigationContext({ tab: active, resource, context }, tab),
      ...(tab === "topic" ? { topicId: id } : { taxonomyId: id }) };
    const current = (active === tab || (tab === "topic" && active === "playground")) && (tab === "topic" ? context.topicId : context.taxonomyId) === id;
    return <a className="topic-navigation-link" href={contextPath(tab, next)} aria-current={current ? "page" : undefined}
      onClick={event => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        if (tab === "learning") links.onOpenLearningType(id);
        else if (tab === "task") links.onOpenTask(id);
        else links.onOpenTopic(id);
      }}><svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.2">
        {tab === "topic" ? <><rect x="4" y="2.5" width="9" height="11" rx="1.5"/><path d="M5.5 9 7 6l2 4 2-3"/></>
          : <path d="M1.8 4.2h4l1.3 1.5h7.1v6.5H1.8z"/>}
      </svg>{label}</a>;
  };
  if (error) return <div className="topic-navigation-status" role="alert">분석 주제 조회 실패
    <button className="ghost" onClick={onRetry}>다시 조회</button></div>;
  if (loading) return <p className="topic-navigation-status" role="status">분석 주제 조회 중…</p>;
  if (!tree.length) return <p className="topic-navigation-status">등록된 분석 주제 없음</p>;
  return <ul className="topic-navigation" aria-label="학습 유형·분석 과제·주제">
    {tree.map(learning => {
      const lk = "learning:" + learning.id, le = !closed[lk], li = prefix + "-" + lk;
      return <li key={lk}>
        <div className="topic-navigation-row">
          <button type="button" className="ghost topic-caret" aria-expanded={le} aria-controls={li}
            aria-label={learning.label + (le ? " 접기" : " 펼치기")} onClick={() => toggle(lk, le)}>{le ? "▾" : "▸"}</button>
          {link("learning", learning.id, learning.label)}
        </div>
        <ul id={li} hidden={!le}>{learning.tasks.map(task => {
          const tk = "task:" + task.id, te = !closed[tk], ti = prefix + "-" + learning.id + "-" + tk;
          return <li key={tk}>
            <div className="topic-navigation-row">
              <button type="button" className="ghost topic-caret" aria-expanded={te} aria-controls={ti}
                aria-label={task.label + (te ? " 접기" : " 펼치기")} onClick={() => toggle(tk, te)}>{te ? "▾" : "▸"}</button>
              {link("task", task.id, task.label)}
            </div>
            <ul id={ti} hidden={!te}>{task.topics.map(topic => <li key={topic.id}>
              {link("topic", topic.id, topic.name)}
            </li>)}</ul>
          </li>;
        })}</ul>
      </li>;
    })}
  </ul>;
}
