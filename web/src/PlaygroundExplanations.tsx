/** 사용자가 선택한 실험의 실제 SHAP 계산 상태와 결과를 보존한다. */
import { useEffect, useRef, useState } from "react";
import { formatError, request, submitJob } from "./api";
import { readShapContributionData, type ShapContributionData } from "./ShapExplanation";
import type { ExplanationResult, Job } from "./types";

const method = "permutation_shap_median_v1";
const terminal = new Set(["Succeeded", "Failed", "Cancelled"]);
type State = { sourceId: string; job: Job | null; result: ShapContributionData | null; error: string };

export function usePlaygroundExplanation({ source, modelRevisionId, score, features, canRun, canCancel }: {
  source?: Job; modelRevisionId: string; score: number; features: Record<string, number | null>;
  canRun: boolean; canCancel: boolean;
}) {
  const [state, setState] = useState<State | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [cancelling, setCancelling] = useState(false);
  const remembered = useRef(new Map<string,{job:Job;result?:ShapContributionData}>());
  const pendingSubmissions = useRef(new Map<string,Promise<Job>>());
  const mounted = useRef(true);
  const currentSource = useRef(source?.id);
  currentSource.current = source?.id;
  useEffect(() => { mounted.current = true; return () => { mounted.current=false; }; }, []);
  useEffect(() => {
    if (!source || !canRun) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const cached = remembered.current.get(source.id);
    const prior = cached?.job ?? null;
    const existing = prior && !["Failed","Cancelled"].includes(prior.status) ? prior : null;
    const set = (patch: Partial<Omit<State,"sourceId">>) => {
      if (!live) return;
      setState(previous => ({ sourceId: source.id,
        job: previous?.sourceId === source.id ? previous.job : null,
        result: previous?.sourceId === source.id ? previous.result : null,
        error: previous?.sourceId === source.id ? previous.error : "", ...patch }));
    };
    set({job: existing, result:cached?.result ?? null, error:""});
    if (cached?.result) return;
    setCancelling(false);
    async function poll(next: Job) {
      if (!live || !source) return;
      remembered.current.set(source.id,{job:next});
      set({job:next});
      if (next.status === "Succeeded") {
        const id = next.result?.explanation_result_id;
        if (typeof id !== "string") throw new Error("기여도 결과 없음");
        const value = await request<ExplanationResult>("/api/ml/explanations/" + encodeURIComponent(id));
        const parsed = readShapContributionData(value);
        if (value.method !== method || value.playground_job_id !== source.id ||
            value.scoring_result_id != null || value.row_index != null ||
            value.model_revision_id !== modelRevisionId ||
            value.output.playground_job_id !== source.id || value.output.model_revision_id !== modelRevisionId ||
            value.output.scoring_result_id != null || value.output.row_index != null ||
            !parsed || Math.abs(parsed.score-score) > 1e-10 + 1e-9*Math.abs(score) ||
            parsed.values.length !== Object.keys(features).length ||
            new Set(parsed.values.map(item=>item.feature)).size !== parsed.values.length ||
            parsed.values.some(item=>!(item.feature in features) || features[item.feature] !== item.actual_value)) {
          throw new Error("선택한 실험과 다른 기여도 결과입니다.");
        }
        if (live) remembered.current.set(source.id,{job:next,result:parsed});
        set({result:parsed,error:""});
      } else if (!terminal.has(next.status)) {
        timer = setTimeout(async () => {
          try { await poll(await request<Job>("/api/jobs/" + encodeURIComponent(next.id))); }
          catch (cause) { set({error:formatError(cause)}); }
        },1000);
      }
    }
    let work: Promise<Job>;
    if (existing) work=request<Job>("/api/jobs/" + encodeURIComponent(existing.id));
    else {
      const pending=pendingSubmissions.current.get(source.id);
      if (pending) work=pending;
      else {
        // 화면을 바꾸는 사이 접수된 Job도 세션에서 다시 이어 쓴다.
        work=submitJob<Job>("/api/ml/explanations/jobs",{playground_job_id:source.id,method})
          .then(next=>{ remembered.current.set(source.id,{job:next}); pendingSubmissions.current.delete(source.id); return next; },
            cause=>{ pendingSubmissions.current.delete(source.id); throw cause; });
        pendingSubmissions.current.set(source.id,work);
      }
    }
    void work.then(poll).catch(cause=>set({error:formatError(cause)}));
    return () => { live=false; clearTimeout(timer); };
  }, [source?.id, modelRevisionId, score, canRun, attempt]);
  const current = source && state?.sourceId===source.id ? state : null;
  const job = current?.job;
  async function cancel() {
    if (!source || !job || !canCancel || cancelling || terminal.has(job.status) || job.cancel_requested) return;
    const id = source.id;
    setCancelling(true);
    try {
      const next = await request<Job>("/api/jobs/" + encodeURIComponent(job.id) + "/cancel", {method:"POST"});
      if (mounted.current && currentSource.current===id) {
        remembered.current.set(id,{job:next});
        setState(previous=>previous?.sourceId===id ? {...previous,job:next} : previous);
      }
    } catch (cause) {
      if (mounted.current && currentSource.current===id) setState(previous=>previous?.sourceId===id ? {...previous,error:formatError(cause)} : previous);
    } finally { if (mounted.current && currentSource.current===id) setCancelling(false); }
  }
  const failed = job?.status === "Failed";
  const cancelled = job?.status === "Cancelled";
  return {
    result: current?.result ?? null,
    running: Boolean(source && canRun && !current?.result && !current?.error && !failed && !cancelled),
    error: current?.error || (failed ? job?.error || "기여도 계산 실패" : ""),
    cancelled: Boolean(cancelled), cancelling, cancelRequested: Boolean(job?.cancel_requested),
    canCancel: Boolean(canCancel && job && !terminal.has(job.status)), cancel,
    retry: () => setAttempt(n=>n+1),
  };
}
