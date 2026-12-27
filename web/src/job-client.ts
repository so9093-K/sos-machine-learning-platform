/** 공통 Job 수명주기. 기능별 제출 내용, 조회 주기, 결과 표시는 각 화면이 결정한다. */
import { request } from "./api";
import type { Job } from "./types";

export function isTerminalJobStatus(status: Job["status"]): boolean {
  return status === "Succeeded" || status === "Failed" || status === "Cancelled";
}

function jobPath(id: string): string {
  return "/api/jobs/" + encodeURIComponent(id);
}

export async function readJob(id: string, signal?: AbortSignal): Promise<Job> {
  const job = await request<Job>(jobPath(id), { signal });
  if (job.id !== id) throw new Error("선택한 작업과 조회 결과가 일치하지 않습니다.");
  return job;
}

export async function cancelJob(id: string): Promise<Job> {
  const job = await request<Job>(jobPath(id) + "/cancel", { method: "POST" });
  if (job.id !== id) throw new Error("선택한 작업과 취소 결과가 일치하지 않습니다.");
  return job;
}
