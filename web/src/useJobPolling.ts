import { useEffect, useRef } from "react";
import { pollJob } from "./job-client";
import type { Job } from "./types";

/** 각 화면은 작업의 결과·표시를 소유하고, 진행 중 조회만 같은 수명주기를 사용한다. */
export function useJobPolling(id: string | undefined, options: {
  enabled?: boolean; intervalMs?: number; initialDelayMs?: number; revision?: number | string;
  onSnapshot: (job: Job) => void; onReadError: (cause: unknown) => boolean;
}) {
  const { enabled = true, intervalMs = 2000, initialDelayMs = intervalMs, revision } = options;
  const scope = JSON.stringify([id, enabled, revision]);
  const current = useRef({ scope, options });
  current.current = { scope, options };
  useEffect(() => {
    if (!id || !enabled) return;
    const controller = new AbortController();
    void pollJob(id, {
      signal: controller.signal, intervalMs, initialDelayMs,
      onSnapshot: job => { if (current.current.scope === scope) current.current.options.onSnapshot(job); },
      onReadError: cause => current.current.scope === scope && current.current.options.onReadError(cause),
    }).catch(() => undefined);
    return () => controller.abort();
  }, [id, enabled, intervalMs, initialDelayMs, revision]);
}
