/** 명시적으로 선택한 실험의 영향 특성을 실제 모델 설명 작업으로 보여준다. */
import { useEffect, useState } from "react";
import { formatError, request, submitJob } from "./api";
import { ShapContributionChart } from "./ShapExplanation";
import type { ExplanationResult, Job } from "./types";

const method = "permutation_shap_median_v1";
const terminal = new Set(["Succeeded", "Failed", "Cancelled"]);

export function PlaygroundExplanations({ source, canRun, canCancel }: {
  source: Job; canRun: boolean; canCancel: boolean;
}) {
  const [job, setJob] = useState<Job | null>(null);
  const [result, setResult] = useState<ExplanationResult | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [cancelling, setCancelling] = useState(false);

  useEffect(() => {
    if (!canRun) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    setError(""); setJob(null); setResult(null);
    async function poll(next: Job) {
      if (!live) return;
      setJob(next);
      if (next.status === "Succeeded") {
        const id = next.result?.explanation_result_id;
        if (typeof id !== "string") throw new Error("설명 결과를 확인할 수 없습니다.");
        const value = await request<ExplanationResult>("/api/ml/explanations/" + encodeURIComponent(id));
        if (live) setResult(value);
      } else if (!terminal.has(next.status)) {
        timer = setTimeout(async () => {
          try { await poll(await request<Job>("/api/jobs/" + encodeURIComponent(next.id))); }
          catch (cause) { if (live) setError(formatError(cause)); }
        }, 1000);
      }
    }
    void submitJob<Job>("/api/ml/explanations/jobs", { playground_job_id: source.id, method })
      .then(poll).catch(cause => { if (live) setError(formatError(cause)); });
    return () => { live = false; clearTimeout(timer); };
  }, [source.id, canRun, attempt]);

  async function cancel() {
    if (!job || cancelling) return;
    setCancelling(true);
    try { setJob(await request<Job>("/api/jobs/" + encodeURIComponent(job.id) + "/cancel", { method: "POST" })); }
    catch (cause) { setError(formatError(cause)); }
    finally { setCancelling(false); }
  }

  return <section className="pg-explanation" aria-label="입력 특성의 점수 영향">
    <h3>어떤 입력이 점수에 영향을 주었나요?</h3>
    <p className="hint">학습 중앙값으로 구성한 입력과 비교한 SHAP 기여도입니다. 사건의 원인을 밝히는 것은 아닙니다.</p>
    {!result && !error && job?.status !== "Failed" && job?.status !== "Cancelled" &&
      <p role="status">영향 특성을 계산하고 있습니다…</p>}
    {job && !terminal.has(job.status) && canCancel &&
      <button type="button" className="ghost" disabled={cancelling || job.cancel_requested} onClick={() => void cancel()}>설명 계산 취소</button>}
    {job?.status === "Failed" && <p role="alert">{job.error ?? "설명 계산에 실패했습니다."}</p>}
    {job?.status === "Cancelled" && <p role="status">설명 계산이 취소되었습니다.</p>}
    {error && <p role="alert">{error}</p>}
    {(error || job?.status === "Failed" || job?.status === "Cancelled") &&
      <button type="button" className="secondary" onClick={() => setAttempt(value => value + 1)}>다시 계산</button>}
    {result && <ShapContributionChart result={result} valueLabel="실험 입력값" inputLabel="이 실험 입력" />}
  </section>;
}
