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

/** 조회와 취소 응답이 겹쳐도 이미 확인한 종료 또는 취소 상태를 과거 응답으로 덮지 않는다. */
export function latestJobSnapshot(previous: Job | null, next: Job): Job {
  if (!previous || previous.id !== next.id) return next;
  if (Date.parse(previous.updated_at) > Date.parse(next.updated_at)) return previous;
  if (isTerminalJobStatus(previous.status) && !isTerminalJobStatus(next.status)) return previous;
  if (previous.cancel_requested && !next.cancel_requested && !isTerminalJobStatus(next.status)) return previous;
  return next;
}

function waitForPoll(delayMs: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, delayMs);
    signal.addEventListener("abort", abort, { once: true });
  });
}

/** 조회가 끝난 뒤 다음 조회를 예약한다. 취소·화면 이동은 진행 중인 GET과 대기를 중단한다. */
export async function pollJob(id: string, options: {
  signal: AbortSignal; intervalMs: number; initialDelayMs?: number;
  onSnapshot: (job: Job) => void; onReadError?: (cause: unknown) => boolean;
}): Promise<Job> {
  const { signal, intervalMs, initialDelayMs = intervalMs, onSnapshot, onReadError } = options;
  let delay = initialDelayMs;
  while (true) {
    if (delay) await waitForPoll(delay, signal);
    if (signal.aborted) throw signal.reason;
    try {
      const job = await readJob(id, signal);
      if (signal.aborted) throw signal.reason;
      onSnapshot(job);
      if (isTerminalJobStatus(job.status)) return job;
    } catch (cause) {
      if (signal.aborted || !onReadError?.(cause)) throw cause;
    }
    delay = intervalMs;
  }
}
