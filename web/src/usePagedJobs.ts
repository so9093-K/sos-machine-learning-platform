import { useEffect, useRef } from "react";
import { isTerminalJobStatus } from "./job-client";
import { usePagedList } from "./usePagedList";
import type { JobKind, JobSummary } from "./types";

/** 공통 Job 목록을 종류로 걸러 페이지 단위로 조회한다. */
export function usePagedJobs(...kinds: JobKind[]) {
  return usePagedList<JobSummary>(
    "/api/jobs?" + kinds.map(kind => "kind=" + kind).join("&") + "&limit=20", job => job.id);
}

/** 점수 결과를 직접 참조한 작업만 페이지네이션한다. */
export function useDecisionJobs(kind: JobKind, scoringId?: string) {
  return usePagedList<JobSummary>(
    "/api/jobs?kind=" + kind + "&limit=20" + (scoringId ? "&scoring_result_id=" + encodeURIComponent(scoringId) : ""), job => job.id);
}


/** 결과를 선택하는 화면에서는 실제로 완료한 분석만 페이지 단위로 조회한다. */
export function useCompletedScorings(filters: {datasetId?:string;modelId?:string;createdFrom?:string;createdUntil?:string} = {}) {
  const path="/api/jobs?kind=ml_score&status=Succeeded&limit=20"+
    (filters.datasetId?"&dataset_id="+encodeURIComponent(filters.datasetId):"")+
    (filters.modelId?"&model_revision_id="+encodeURIComponent(filters.modelId):"")+
    (filters.createdFrom?"&created_from="+encodeURIComponent(filters.createdFrom):"")+
    (filters.createdUntil?"&created_until="+encodeURIComponent(filters.createdUntil):"");
  return usePagedList<JobSummary>(path, job => job.id);
}

/** 완료되지 않은 이력이 있을 때만 실제 조회 범위를 갱신한다. */
export function useActiveJobHistory(items: readonly JobSummary[], refresh: () => Promise<unknown>) {
  const active = items.some(item => !isTerminalJobStatus(item.status));
  const latest = useRef(refresh);
  latest.current = refresh;
  useEffect(() => {
    if (!active) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => { if (!stopped) timer = setTimeout(async () => {
      try { await latest.current(); } catch { /* 조회 오류는 호출자가 화면에 보인다. */ } finally { schedule(); }
    }, 2000); };
    schedule();
    return () => { stopped = true; clearTimeout(timer); };
  }, [active]);
}
