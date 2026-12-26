/** 사용 가능한 활동과 최근 자원에서 이어서 시작한다. */
import { ArrowUpRight, Database, Plus, ChartNoAxesCombined } from "lucide-react";
import { useEffect, useState } from "react";
import { request } from "./api";
import { formatRecordedAt, jobStatusLabel } from "./display-format";
import { jobModelId, useModelNames } from "./analysis-history";
import type { AnalysisTopic, JobPage } from "./types";
import type { WorkspaceTab } from "./PlatformNavigation";

type DatasetLink = { id: string; name: string; kind: string };
type Props = {
  datasets: DatasetLink[];
  canViewModels?: boolean;
  canViewData?: boolean;
  canManageServing?: boolean;
  canInspectStorage?: boolean;
  canViewAudit?: boolean;
  canWrite?: boolean;
  canPrepare?: boolean;
  onNavigate: (tab: WorkspaceTab) => void;
  topicItems: readonly AnalysisTopic[] | null;
  onOpenResult: (id: string) => void;
  onOpenJob: (id: string) => void;
  datasetsLoading: boolean;
  datasetsError: boolean;
  onOpenDataset: (id: string) => void;
};

const kindLabels: Record<string, string> = { file: "파일", iceberg: "Iceberg 테이블" };

export function PlatformOverview({ datasets, onNavigate, topicItems,
  onOpenResult, onOpenJob, datasetsLoading, datasetsError, onOpenDataset, canViewModels = true,
  canViewData = true, canWrite = true, canPrepare = true }: Props) {
  const [recent, setRecent] = useState<JobPage["items"] | "error" | null>(null);
  useEffect(() => {
    if (!canViewModels) return;
    let active = true;
    void request<JobPage>("/api/jobs?kind=ml_score&limit=3")
      .then(page => { if (active) setRecent(page.items); })
      .catch(() => { if (active) setRecent("error"); });
    return () => { active = false; };
  }, [canViewModels]);
  const modelName = useModelNames(Array.isArray(recent) ? recent.map(jobModelId) : [], topicItems);
  return <div className="platform-home">
    <section className="workspace-launch">
      <div><h2>작업 공간</h2><p>최근 데이터와 분석을 이어서 사용합니다.</p></div>
      <div className="workspace-launch-actions">
        {canViewData && <button className="secondary" type="button" onClick={() => onNavigate("understanding")}><Database size={16} aria-hidden="true" /> 데이터 열기</button>}
        {canViewModels && <button type="button" onClick={() => onNavigate("scoring")}><Plus size={16} aria-hidden="true" /> 새 분석</button>}
      </div>
    </section>
    <div className="workspace-recent">
    {canViewModels && <section className="panel" aria-labelledby="recent-analysis">
      <div className="panel-head">
        <h2 id="recent-analysis"><ChartNoAxesCombined size={18} aria-hidden="true" /> 최근 분석</h2>
        <button className="secondary" type="button" onClick={() => onNavigate("ml-jobs")}>작업 이력</button>
      </div>
      {recent === null ? <p role="status">최근 분석 조회 중…</p>
        : recent === "error" ? <p role="alert">최근 분석을 불러오지 못했습니다. 모델 작업 이력에서 다시 확인하세요.</p>
        : !recent.length ? <p className="muted">아직 모델 분석 이력이 없습니다.</p>
        : <div className="platform-compact-list">{recent.map(job => {
          const result = job.result?.scoring_result_id;
          const name = datasets.find(item => item.id === job.dataset_id)?.name ?? "데이터 분석";
          const model = modelName(jobModelId(job));
          return <button key={job.id} type="button" className="platform-list-link ghost"
            onClick={() => job.status === "Succeeded" && typeof result === "string"
              ? onOpenResult(result) : onOpenJob(job.id)}>
            <span className="platform-analysis">
              <span className="platform-resource-name" title={name}>{name}</span>
              <span className="platform-analysis-meta">
                {model && <span title={jobModelId(job) ?? undefined}>{model}</span>}
                <time dateTime={job.created_at}>{formatRecordedAt(job.created_at)}</time>
              </span>
            </span>
            <span className="home-row-action"><span className={`status ${job.status.toLowerCase()}`}>{jobStatusLabel(job.status)}</span>
              <ArrowUpRight size={15} aria-hidden="true" /></span>
          </button>;
        })}</div>}
    </section>}
    {canViewData && <section className="panel" aria-labelledby="continue-data-heading">
      <div className="panel-head"><div>
        <h2 id="continue-data-heading"><Database size={18} aria-hidden="true" /> 최근 데이터</h2>
        {datasets.length > 0 && datasetsError && <p>마지막으로 확인한 목록입니다.</p>}
      </div>{canPrepare && <button className="secondary" type="button"
        onClick={() => onNavigate("preparation")}>데이터 준비</button>}</div>
      {datasetsLoading && !datasets.length ? <p role="status">데이터 목록 조회 중…</p>
        : datasetsError && !datasets.length ? null
        : datasets.length === 0 ? <p className="muted">{canWrite
        ? "등록된 데이터가 없습니다. 데이터 탐색에서 파일을 등록하거나 Iceberg 테이블을 연결하세요."
        : "이 계정에서 조회할 수 있는 데이터가 없습니다."}</p> :
        <div className="platform-compact-list">
          {datasets.slice(0, 5).map(dataset => <button key={dataset.id} type="button"
            className="platform-list-link ghost" onClick={() => onOpenDataset(dataset.id)}>
            <span className="platform-resource-name" title={dataset.name}>{dataset.name}</span>
            <span className="home-row-action"><small>{kindLabels[dataset.kind] ?? dataset.kind}</small><ArrowUpRight size={15} aria-hidden="true" /></span>
          </button>)}
        </div>}
    </section>}
    </div>
  </div>;
}
