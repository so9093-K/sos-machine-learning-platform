/** Scoring 관측과 저장한 입력 실험이 공유하는 설명 Job의 조회·실행·취소·결과 처리. */
import { useEffect, useRef, useState } from "react";
import { formatError, request, submitJob } from "./api";
import { cancelJob, isTerminalJobStatus, readJob, latestJobSnapshot } from "./job-client";
import { useJobPolling } from "./useJobPolling";
import { explanationJobMatches, SHAP_METHOD, shapDataForTarget, type ShapContributionData, type ShapTarget } from "./explanation-contract";
import type { ExplanationResult, Job, JobPage } from "./types";

type Entry = {
  job: Job | null;
  result: { id: string; data: ShapContributionData } | null;
  error: string;
  loading: boolean;
  searched: boolean;
  cancelling: boolean;
  force: boolean;
};
const empty: Entry = {
  job: null, result: null, error: "", loading: false, searched: false, cancelling: false, force: false,
};

async function existingExplanation(target: ShapTarget): Promise<Job | null> {
  const source = target.source;
  const params = new URLSearchParams({ kind: "ml_explain", limit: "1", explanation_method: SHAP_METHOD });
  if (source.playground_job_id !== undefined) params.set("playground_job_id", source.playground_job_id);
  else {
    params.set("scoring_result_id", source.scoring_result_id);
    params.set("row_index", String(source.row_index));
  }
  for (const status of ["Queued", "Running", "Succeeded"]) params.append("status", status);
  const page = await request<JobPage>("/api/jobs?" + params.toString());
  const prior = page.items[0];
  if (!prior) return null;
  if (!explanationJobMatches(prior, source)) throw new Error("설명 대상과 작업이 일치하지 않습니다.");
  const job = await readJob(prior.id);
  if (!explanationJobMatches(job, source)) throw new Error("설명 대상과 작업이 일치하지 않습니다.");
  // 조회 사이에 실패·취소된 작업은 재사용하지 않는다.
  return job.status === "Failed" || job.status === "Cancelled" ? null : job;
}

export function useShapExplanation(target: ShapTarget | null, { canRun, canCancel, autoStart = false }: {
  canRun: boolean; canCancel: boolean; autoStart?: boolean;
}) {
  const key = target ? JSON.stringify([target.modelRevisionId, target.source]) : "";
  const [entries, setEntries] = useState<Record<string, Entry>>({});
  const entry = key ? entries[key] ?? empty : empty;
  const job = entry.job;
  const mounted = useRef(true);
  const currentKey = useRef(key);
  currentKey.current = key;
  const starting = useRef(new Set<string>());
  const cancelling = useRef(new Set<string>());
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  function patch(id: string, values: Partial<Entry>) {
    if (mounted.current) setEntries(previous => ({
      ...previous, [id]: { ...(previous[id] ?? empty), ...values,
        ...(values.job ? {job:latestJobSnapshot(previous[id]?.job??null,values.job)} : {}) },
    }));
  }

  async function start(force = false) {
    if (!target || starting.current.has(key) || (job && !isTerminalJobStatus(job.status)) ||
        (force && !canRun)) return;
    const id = key;
    starting.current.add(id);
    patch(id, { job: null, result: null, loading: true, searched: false, error: "", force });
    try {
      let next = force ? null : await existingExplanation(target);
      if (!next && canRun) {
        // 조회 중 다른 입력으로 이동했다면 이전 화면을 위한 새 작업을 접수하지 않는다.
        if (!mounted.current || currentKey.current !== id) return;
        next = await submitJob<Job>("/api/ml/explanations/jobs", { ...target.source, method: SHAP_METHOD });
      }
      if (next && !explanationJobMatches(next, target.source)) throw new Error("설명 대상과 작업이 일치하지 않습니다.");
      patch(id, { job: next, searched: true });
    } catch (cause) { patch(id, { error: formatError(cause) }); }
    finally { starting.current.delete(id); patch(id, { loading: false }); }
  }

  // Playground는 사용자가 명시적으로 기여도를 선택한 뒤에만 target을 전달한다.
  useEffect(() => {
    if (autoStart && key && !entry.loading && !entry.searched && !entry.error && !job) void start();
  }, [autoStart, key, entry.loading, entry.searched, entry.error, job]);

  useJobPolling(job?.id,{
    enabled:Boolean(target&&job&&!isTerminalJobStatus(job.status)&&!entry.error&&!entry.cancelling),
    intervalMs:1000, revision:key,
    onSnapshot: next=>{
      if(!target||!explanationJobMatches(next,target.source))throw new Error("설명 대상과 작업이 일치하지 않습니다.");
      patch(key,{job:next});
    },
    onReadError: cause=>{patch(key,{error:formatError(cause)});return false;},
  });
  useEffect(() => {
    if (!target || !job || job.status !== "Succeeded" || entry.error || entry.result || entry.cancelling) return;
    const id = key, resultId=job.result?.explanation_result_id;
    let active=true;
    const fail=(cause:unknown)=>{if(active)patch(id,{error:formatError(cause)});};
    if(typeof resultId!=="string")fail(new Error("기여도 결과를 찾지 못했습니다."));
    else void request<ExplanationResult>("/api/ml/explanations/"+encodeURIComponent(resultId)).then(result=>{
      if(!active)return;
      const data=shapDataForTarget(result,job,target);
      if(!data)throw new Error("선택한 입력과 다른 기여도 결과입니다.");
      patch(id,{result:{id:resultId,data},error:""});
    }).catch(fail);
    return ()=>{active=false;};
  }, [key, job, entry.error, entry.result, entry.cancelling]);

  async function cancel() {
    if (!target || !job || !canCancel || isTerminalJobStatus(job.status) || job.cancel_requested ||
        cancelling.current.has(key)) return;
    const id = key;
    cancelling.current.add(id);
    patch(id, { cancelling: true, error: "" });
    try {
      const next = await cancelJob(job.id);
      if (!explanationJobMatches(next, target.source)) throw new Error("설명 대상과 작업이 일치하지 않습니다.");
      patch(id, { job: next });
    } catch (cause) { patch(id, { error: formatError(cause) }); }
    finally { cancelling.current.delete(id); patch(id, { cancelling: false }); }
  }

  const failed = job?.status === "Failed";
  const cancelled = job?.status === "Cancelled";
  function retry() {
    if (job && !failed && !cancelled) patch(key, { error: "" }); // 기존 작업 또는 결과만 다시 조회
    else void start(canRun && (entry.force || Boolean(failed || cancelled)));
  }

  return {
    job, result: entry.result, start, retry, cancel,
    loading: entry.loading,
    running: entry.loading || Boolean(job && !isTerminalJobStatus(job.status)),
    resultLoading: Boolean(job?.status === "Succeeded" && !entry.result && !entry.error),
    error: entry.error || (failed ? job?.error || "기여도 계산 실패" : ""),
    cancelled: Boolean(cancelled),
    retryLabel: canRun && (failed || cancelled) ? "다시 계산" : job || !canRun ? "다시 조회" : "다시 시도",
    canRetry: Boolean(target),
    noResult: entry.searched && !job && !entry.loading && !entry.error,
    cancelling: entry.cancelling,
    cancelRequested: Boolean(job?.cancel_requested),
    canCancel: Boolean(canCancel && job && !isTerminalJobStatus(job.status)),
  };
}
