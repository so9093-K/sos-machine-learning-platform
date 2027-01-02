/** Playground에서 고친 입력의 점수를 바로 받는 계산. 온라인 추론이 준비되면 입력이 멈춘 뒤 자동으로 계산하고,
 *  준비되지 않았으면 사용자가 요청할 때 기록형 작업으로 계산한다. */
import { useEffect, useRef, useState } from "react";
import { ApiError, formatError, request, submitJob } from "./api";
import { cancelJob, isTerminalJobStatus, latestJobSnapshot, pollJob } from "./job-client";
import { servesModel } from "./ModelApiUsage";
import type { Job, ModelRevision, Prediction, ServingEndpoint } from "./types";

const SETTLE_MS = 160;
export type DirectValues = Record<string, number | string | null>;
/** baseline에 글자별 기여도를 모두 더하면 모델 점수의 log-odds가 된다. */
export type ScoreContributions = { baseline: number; characters: number[] };
/** 비교한 기록의 log2(점수)인 baseline에 특성별 기여도를 모두 더하면 지금 입력의 log2(점수)가 된다. */
export type FeatureContributions = { baseline: number; features: Record<string, number> };
export type DirectResult = {
  key: string; features: DirectValues; score: number;
  predicted?: number;
  /** 정규화 입력이 점수에 준 기여도(log-odds). 문자열 분류 모델만 제공한다. */
  explanation?: ScoreContributions;
  /** 비교한 기록과 점수가 달라진 만큼의 특성별 기여도. 온라인 추론에서만 제공한다. */
  contributions?: FeatureContributions;
  job?: Job;
  /** 지난 분석에서 가져온 점수. 온라인 추론이 준비되면 글자별 기여도까지 다시 계산한다. */
  stored?: boolean;
};
export type DirectScoringContext = {
  model: ModelRevision; endpoint: ServingEndpoint | null; canInfer: boolean; canRun: boolean; canCancel: boolean;
  onRecheckEndpoint: () => void; onBusyChange: (busy: boolean) => void;
};

export const valuesKey = (model: ModelRevision, values: DirectValues) => JSON.stringify(model.features.map(name => values[name] ?? null));

function explanationOf(contributions: unknown): { explanation?: ScoreContributions; contributions?: FeatureContributions } {
  const { scale, baseline, characters, features } = (contributions ?? {}) as { scale?: unknown; baseline?: unknown; characters?: unknown; features?: unknown };
  if (scale === "log2_score" && typeof baseline === "number" && features && typeof features === "object")
    return { contributions: { baseline, features: features as Record<string, number> } };
  return scale === "log_odds" && typeof baseline === "number" && Array.isArray(characters) ? { explanation: { baseline, characters } } : {};
}
function scoreOf(model: ModelRevision, output: { anomaly_score?: unknown; positive_score?: unknown; predicted_class?: unknown } | null | undefined) {
  const score = model.output_type === "binary_classification_v1" ? output?.positive_score : output?.anomaly_score;
  if (typeof score !== "number" || !Number.isFinite(score)) throw new Error("모델의 점수를 확인하지 못했습니다.");
  return { score, ...(typeof output?.predicted_class === "number" ? { predicted: output.predicted_class } : {}) };
}

/** values가 null이면 계산하지 않는다. current는 지금 입력의 결과이고 latest는 마지막으로 계산한 결과다.
 *  reference는 특성별 기여도를 구할 때 비교할 기록이며, 온라인 추론에만 함께 보낸다. */
export function useDirectScoring({ model, endpoint, canInfer, canRun, canCancel, onRecheckEndpoint, onBusyChange }: DirectScoringContext, values: DirectValues | null, reference: DirectValues | null = null) {
  const results = useRef(new Map<string, DirectResult>());
  const [latest, setLatest] = useState<DirectResult | null>(null);
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const working = useRef<AbortController | null>(null);
  const live = canInfer && servesModel(endpoint, model.id);
  const text = model.output_type === "binary_classification_v1";
  const key = values ? valuesKey(model, values) + (reference ? valuesKey(model, reference) : "") : "";
  const current = results.current.get(key) ?? null;

  function remember(result: DirectResult) { results.current.set(result.key, result); setLatest(result); }

  useEffect(() => {
    if (!values || !live || !endpoint) return;
    if (current && !current.stored) { setLatest(current); setFailure(null); return; }
    const abort = new AbortController();
    const timer = window.setTimeout(() => void request<Prediction>("/api/serving/endpoints/" + encodeURIComponent(endpoint.id) + "/predict", {
      method: "POST", headers: { "Content-Type": "application/json" }, signal: abort.signal,
      body: JSON.stringify({ expected_model_revision_id: model.id, inputs: [values],
        ...(text || reference ? { include_contributions: true } : {}), ...(reference ? { contribution_reference: reference } : {}) }),
    }).then(response => {
      if (abort.signal.aborted) return;
      if (response.model_revision_id !== model.id) throw new Error("선택한 모델과 계산 결과가 일치하지 않습니다.");
      remember({ key, features: response.normalized_inputs?.[0] ?? values, ...scoreOf(model, response.outputs[0]), ...explanationOf(response.contributions?.[0]) });
      setFailure(null);
    }).catch(cause => {
      if (abort.signal.aborted) return;
      if (cause instanceof ApiError && ["SOS-SERVING-NOT-READY", "SOS-SERVING-UNAVAILABLE"].includes(cause.code ?? "")) onRecheckEndpoint();
      setFailure({ key, message: formatError(cause) });
    }), SETTLE_MS);
    return () => { window.clearTimeout(timer); abort.abort(); };
  }, [key, live, endpoint?.id]);
  useEffect(() => () => working.current?.abort(), []);

  /** 입력과 결과를 작업 이력에 남기는 계산. */
  async function calculate() {
    if (!values || !canRun || working.current) return;
    const abort = new AbortController();
    working.current = abort; setFailure(null); onBusyChange(true);
    try {
      let next = await submitJob<Job>("/api/ml/playground/jobs", { model_revision_id: model.id, features: values });
      if (abort.signal.aborted) return;
      setJob(next);
      if (!isTerminalJobStatus(next.status)) next = await pollJob(next.id, { signal: abort.signal, intervalMs: 700,
        onSnapshot: snapshot => setJob(previous => latestJobSnapshot(previous, snapshot)), onReadError: () => true });
      if (abort.signal.aborted) return;
      if (next.status !== "Succeeded") throw new Error(next.error ?? "계산이 완료되지 않았습니다.");
      remember({ key, features: (next.spec.features as DirectValues | undefined) ?? values, ...scoreOf(model, next.result),
        ...explanationOf((next.result as Record<string, unknown> | null)?.classification_contributions), job: next });
    } catch (cause) { if (!abort.signal.aborted) setFailure({ key, message: formatError(cause) }); }
    finally { if (working.current === abort) working.current = null; if (!abort.signal.aborted) { setJob(null); onBusyChange(false); } }
  }

  /** 제출한 작업의 취소. 취소할 작업이나 권한이 없으면 null이다. */
  const cancel = canCancel && job && !job.cancel_requested ? () => void cancelJob(job.id)
    .then(next => setJob(previous => previous && latestJobSnapshot(previous, next)))
    .catch(cause => setFailure({ key, message: formatError(cause) })) : null;

  return { current, latest, live, remember, calculate, cancel, calculating: job !== null, error: failure?.key === key ? failure.message : "" };
}
