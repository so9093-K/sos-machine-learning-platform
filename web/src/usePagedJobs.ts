import { usePagedList } from "./usePagedList";
import type { JobKind, JobSummary } from "./types";

/** 공통 Job 목록을 종류로 걸러 페이지 단위로 조회한다. */
export function usePagedJobs(...kinds: JobKind[]) {
  return usePagedList<JobSummary>(
    "/api/jobs?" + kinds.map(kind => "kind=" + kind).join("&") + "&limit=20", job => job.id);
}
