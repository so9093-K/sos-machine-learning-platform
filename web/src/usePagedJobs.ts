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
export function useCompletedScorings() {
  return usePagedList<JobSummary>("/api/jobs?kind=ml_score&status=Succeeded&limit=20", job => job.id);
}
