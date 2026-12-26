import { useEffect, useState, type ReactNode } from "react";
import { Popover } from "@base-ui/react/popover";
import { PanelLeft, UserRound, ChevronDown, ExternalLink, LogOut } from "lucide-react";
import type { Identity } from "./types";
import { InstanceBrand } from "./InstanceBrand";
import { dagsterUrl, feastUrl, isLocalOperatorHost, mlflowUrl, rayDashboardUrl } from "./operator-tools";
import { PlatformNavigation, ModelAreaNavigation, isModelsArea,
  type WorkspaceTab, type MLNavigationContext, type ResourceRoute } from "./PlatformNavigation";

const pageLabels: Record<WorkspaceTab, { title: string }> = {
  overview: { title: "Workspace" },
  understanding: { title: "데이터 탐색" },
  preview: { title: "데이터 탐색" },
  profile: { title: "데이터 탐색" },
  preparation: { title: "데이터 준비" },
  learning: { title: "학습 유형" },
  task: { title: "분석 과제" },
  topic: { title: "분석 주제" },
  ml: { title: "모델 탐색" },
  playground: { title: "Playground" },
  scoring: { title: "분석 및 결과" },
  policies: { title: "판정 기준" },
  evaluations: { title: "평가 결과" },
  explanations: { title: "점수 설명" },
  jobs: { title: "작업 이력" },
  "ml-jobs": { title: "작업 이력" },
  serving: { title: "온라인 서빙" },
  storage: { title: "저장소 상태" },
  audit: { title: "보안 감사" },
};

/** 모든 페이지에 공통인 탐색·인증 문맥을 업무 화면에서 분리한다. */
export function PlatformShell({ actor, section, pageTitle, onNavigate, onSignOut, canConfigure,
  brandName, brandReady, brandLoadError, onBrandChange, onBrandRetry,
  canInspectStorage, canViewAudit, modelContext, modelResource, taxonomy, onOpenScoring, children }: {
  actor: Identity;
  section: WorkspaceTab;
  /** 분류 ID처럼 화면 내용에 따라 정해지는 제목. */
  pageTitle?: string;
  modelContext: MLNavigationContext;
  modelResource: ResourceRoute;
  taxonomy?: React.ComponentProps<typeof PlatformNavigation>["taxonomy"];
  onNavigate: (tab: WorkspaceTab) => void;
  onOpenScoring?: (id: string) => void;
  onSignOut: () => void;
  canConfigure: boolean;
  brandName: string;
  brandReady: boolean;
  brandLoadError: string;
  onBrandChange: (name: string) => void;
  onBrandRetry: () => void;
  canInspectStorage: boolean;
  canViewAudit: boolean;
  children: ReactNode;
}) {
  const [localOperatorHost, setLocalOperatorHost] = useState(false);
  // 좁은 화면에서는 메뉴가 업무 화면을 밀어내지 않도록 접어 두고, 화면 이동 후 다시 접는다.
  const [menuOpen, setMenuOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  useEffect(() => { setMenuOpen(false); }, [section, modelContext.datasetId, modelContext.modelId, modelContext.topicId, modelContext.taxonomyId, modelContext.dataJobId, modelResource?.id]);
  useEffect(() => {
    setLocalOperatorHost(isLocalOperatorHost());
  }, []);
  const label = pageLabels[section];
  const title = section === "overview" ? "홈" : pageTitle ?? label.title;
  useEffect(() => {
    document.title = `${title} · ${brandName}`;
  }, [section, title, brandName]);
  return <div className={"shell" + (sidebarCollapsed ? " sidebar-collapsed" : "") + (section === "topic" || section === "playground" ? " experience-shell" : ["scoring", "policies", "evaluations", "explanations"].includes(section) ? " analysis-shell" : "")}>
    <aside className="sidebar" id="workspace-sidebar">
      <div className="sidebar-top">
        <InstanceBrand canEdit={canConfigure} brandName={brandName}
          brandReady={brandReady} brandLoadError={brandLoadError} onBrandChange={onBrandChange}
          onBrandRetry={onBrandRetry} />
        <button type="button" className="secondary sidebar-menu-toggle" aria-expanded={menuOpen}
          aria-controls="sos-sidebar-menu" onClick={() => setMenuOpen(open => !open)}>
          <PanelLeft size={17} aria-hidden="true" /> {menuOpen ? "메뉴 닫기" : "메뉴"}
        </button>
      </div>
      <div id="sos-sidebar-menu" className={"sidebar-menu" + (menuOpen ? " open" : "")}>
      <PlatformNavigation active={section} context={modelContext} resource={modelResource} onNavigate={onNavigate} taxonomy={taxonomy}
        canInspectStorage={canInspectStorage} canViewAudit={canViewAudit}
        canViewDataset={actor.capabilities.includes("dataset.read")}
        canPrepareData={actor.capabilities.includes("job.create")}
        canManageServing={actor.capabilities.includes("model.manage")} />
      {localOperatorHost && (canInspectStorage || canViewAudit) && <div className="operator-tools">
        <details className="operator-tool-menu"><summary>로컬 운영 도구</summary>
        <a href={dagsterUrl()} target="_blank" rel="noopener noreferrer">
          Dagster · 모델 생산 Run/실행 로그 ↗
        </a>
        <a href={mlflowUrl()} target="_blank" rel="noopener noreferrer">
          MLflow · 연구 Run/모델 Registry ↗
        </a>
        <a href={feastUrl()} target="_blank" rel="noopener noreferrer">
          Feast · Feature Catalog/Lineage ↗
        </a>
        <a href={rayDashboardUrl()} target="_blank" rel="noopener noreferrer">
          Ray · 온라인 서빙 복제본/로그 ↗
        </a>
        <small>운영자용 별도 관리 UI입니다. 같은 PC에서만 접속할 수 있으며
          SOS 로그인 권한이 이 도구에 적용되는 것은 아닙니다.</small></details>
      </div>}
      </div>
      <div className="sidebar-bottom">
        <a href="/docs" target="_blank" rel="noreferrer"><ExternalLink size={13} aria-hidden="true" /> API 문서</a>
      </div>
    </aside>
    <main className="main">
      <header className="workspace-header">
        <div className="workspace-heading">
          <button type="button" className="ghost desktop-sidebar-toggle" aria-controls="workspace-sidebar"
            aria-label={sidebarCollapsed ? "탐색 메뉴 펼치기" : "탐색 메뉴 접기"}
            aria-expanded={!sidebarCollapsed} onClick={() => setSidebarCollapsed(value => !value)}>
            <PanelLeft size={19} aria-hidden="true" />
          </button>
          <div>
            <h1 id="sos-page-heading" tabIndex={-1}>{title}</h1>
          </div>
        </div>
        <div className="header-meta">
          <Popover.Root>
            <Popover.Trigger className="secondary account-menu-trigger" aria-label="계정 정보">
              <UserRound size={16} aria-hidden="true" /><span>계정</span><ChevronDown size={14} aria-hidden="true" />
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Positioner className="wb-popup-positioner" align="end" sideOffset={8}>
                <Popover.Popup className="wb-popup account-popup">
                  <Popover.Title className="account-popup-title">계정 정보</Popover.Title>
                  <dl>
                    <div><dt>사용자</dt><dd>{actor.actor_id}</dd></div>
                    <div><dt>역할</dt><dd>{actor.roles.map(role => ({ administrator: "관리자", researcher: "분석 사용자", viewer: "조회 사용자", operator: "운영자" }[role] ?? role)).join(" · ")}</dd></div>
                    <div><dt>인증</dt><dd>{actor.mode === "development" ? "로컬 인증" : "토큰 인증"}</dd></div>
                  </dl>
                  {actor.mode !== "development" && <button type="button" className="secondary" onClick={onSignOut}>
                    <LogOut size={15} aria-hidden="true" /> 로그아웃
                  </button>}
                </Popover.Popup>
              </Popover.Positioner>
            </Popover.Portal>
          </Popover.Root>
        </div>
      </header>
      {isModelsArea(section) && (!modelResource || modelResource.kind === "scoring") && <ModelAreaNavigation active={section}
        context={modelContext} resource={modelResource} onNavigate={onNavigate} onOpenScoring={onOpenScoring} />}
      {children}
    </main>
  </div>;
}
