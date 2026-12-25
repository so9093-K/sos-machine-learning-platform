/** 제품 영역과 실제 모델 제공 상태를 함께 안내한다. */
import { useEffect, useState } from "react";
import { formatError, request } from "./api";
import { formatRecordedAt, jobStatusLabel } from "./display-format";
import { modelLabLabels, type ModelLabTree } from "./ModelLabTaxonomy";
import { jobModelId, useModelNames } from "./analysis-history";
import type { AnalysisTopic, JobPage, ModelOfferingPage } from "./types";
import type { WorkspaceTab } from "./PlatformNavigation";

type DatasetLink = { id: string; name: string; kind: string };
type Props = {
  datasets: DatasetLink[];
  canViewModels?: boolean;
  canWrite?: boolean;
  canPrepare?: boolean;
  onNavigate: (tab: WorkspaceTab) => void;
  topics: ModelLabTree;
  topicItems: readonly AnalysisTopic[] | null;
  topicsLoading: boolean;
  topicsError: boolean;
  onRetryTopics: () => void;
  onOpenTopic: (id: string) => void;
  onOpenResult: (id: string) => void;
  datasetsLoading: boolean;
  datasetsError: boolean;
  onOpenDataset: (id: string) => void;
};

const kindLabels: Record<string, string> = { file: "파일", iceberg: "Iceberg 테이블" };

export function PlatformOverview({ datasets, onNavigate, topics, topicItems, topicsError, topicsLoading, onRetryTopics,
  onOpenTopic, onOpenResult, datasetsLoading, datasetsError, onOpenDataset, canViewModels = true,
  canWrite = true, canPrepare = true }: Props) {
  const subjects = topics.flatMap(group => group.tasks.flatMap(task => task.topics));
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
  const [modelState, setModelState] = useState<"loading" | "ready" | "empty" | "error">("loading");
  const [modelError, setModelError] = useState("");
  const [reload, setReload] = useState(0);
  useEffect(() => {
    if (!canViewModels) return;
    let active = true;
    setModelState("loading"); setModelError("");
    void request<ModelOfferingPage>("/api/ml/offered-models?limit=1")
      .then(page => { if (active) setModelState(page.items.length ? "ready" : "empty"); })
      .catch(cause => { if (active) { setModelState("error"); setModelError(formatError(cause)); } });
    return () => { active = false; };
  }, [reload, canViewModels]);
  return <div className="platform-home">
    <section aria-labelledby="available-work-heading">
      <h2 className="platform-section-title" id="available-work-heading">주요 기능</h2>
      <div className="platform-destinations">
        <article className="panel platform-destination">
          <h3>데이터 탐색</h3>
          <p>데이터를 등록하고 구조·품질·분포를 확인합니다.</p>
          <button type="button" onClick={() => onNavigate("understanding")}>
            데이터 탐색 →
          </button>
        </article>
        <article className="panel platform-destination">
          <h3>모델 활용</h3>
          <p>모델을 선택해 내 데이터나 직접 입력한 값으로 시험합니다.</p>
          {!canViewModels ? <p>모델 조회 권한 없음</p> : <>
            {modelState !== "ready" && <p role="status">{modelState === "loading" ? "모델 제공 상태 확인 중…"
              : modelState === "empty" ? "현재 사용 가능한 모델 없음"
              : "모델 목록 조회 실패"}</p>}
            {modelState === "error" && <p role="alert">{modelError}</p>}
            {(modelState === "empty" || modelState === "error") &&
              <button type="button" className="secondary" onClick={() => setReload(value => value + 1)}>모델 목록 재조회</button>}
            <button type="button" onClick={() => onNavigate("ml")}>모델 목록 →</button>
          </>}
        </article>
      </div>
    </section>
    <section className="platform-outlook" aria-labelledby="topics-heading">
      <h2 id="topics-heading">분석 주제</h2>
      {topicsError ? <div role="alert">분석 주제를 불러오지 못했습니다.
        <button type="button" className="secondary" onClick={onRetryTopics}>주제 재조회</button>
      </div> : topicsLoading ? <p role="status">분석 주제 조회 중…</p>
        : !subjects.length ? <p>현재 이용 가능한 분석 주제가 없습니다.</p>
        : <div className="platform-outlook-actions">{subjects.map(topic =>
          <button key={topic.id} className="secondary" type="button" onClick={() => onOpenTopic(topic.id)}>
            {modelLabLabels(topic)[2]} →
          </button>)}</div>}
    </section>
    {canViewModels && <section className="panel" aria-labelledby="recent-analysis">
      <div className="panel-head">
        <h2 id="recent-analysis">최근 모델 분석</h2>
        <button className="secondary" type="button" onClick={() => onNavigate("ml-jobs")}>모델 작업 이력 →</button>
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
              ? onOpenResult(result) : onNavigate("ml-jobs")}>
            <span className="platform-analysis">
              <span className="platform-resource-name" title={name}>{name}</span>
              <span className="platform-analysis-meta">
                {model && <span title={jobModelId(job) ?? undefined}>{model}</span>}
                <time dateTime={job.created_at}>{formatRecordedAt(job.created_at)}</time>
              </span>
            </span>
            <small>{jobStatusLabel(job.status)} · {job.status === "Succeeded" && typeof result === "string" ? "결과" : "작업 이력"} →</small>
          </button>;
        })}</div>}
    </section>}
    <section className="panel" aria-labelledby="continue-data-heading">
      <div className="panel-head"><div>
        <h2 id="continue-data-heading">최근 데이터</h2>
        {datasets.length > 0 && datasetsError && <p>마지막으로 확인한 목록입니다.</p>}
      </div>{canPrepare && <button className="secondary" type="button"
        onClick={() => onNavigate("preparation")}>데이터 준비 →</button>}</div>
      {datasetsLoading && !datasets.length ? <p role="status">데이터 목록 조회 중…</p>
        : datasetsError && !datasets.length ? null
        : datasets.length === 0 ? <p className="muted">{canWrite
        ? "등록된 데이터가 없습니다. 데이터 탐색에서 파일을 등록하거나 Iceberg 테이블을 연결하세요."
        : "이 계정에서 조회할 수 있는 데이터가 없습니다."}</p> :
        <div className="platform-compact-list">
          {datasets.slice(0, 5).map(dataset => <button key={dataset.id} type="button"
            className="platform-list-link ghost" onClick={() => onOpenDataset(dataset.id)}>
            <span className="platform-resource-name" title={dataset.name}>{dataset.name}</span>
            <small>{kindLabels[dataset.kind] ?? dataset.kind} · 탐색 →</small>
          </button>)}
        </div>}
    </section>
  </div>;
}
