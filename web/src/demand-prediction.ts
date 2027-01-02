/** 시간별 전력수요 입력을 온라인 추론으로 계산한다. */
import { useEffect, useRef, useState } from "react";
import { ApiError, formatError, request } from "./api";
import { hourResults, type HourResult } from "./demand-day";
import type { DirectScoringContext } from "./direct-scoring";
import { servesModel } from "./ModelApiUsage";
import type { ModelRevision, Prediction, ServingEndpoint } from "./types";

const SETTLE_MS = 80;
type HourInputs = readonly Record<string, number>[];

const isLive = ({ model, endpoint, canInfer }: DirectScoringContext) => canInfer && servesModel(endpoint, model.id);

export function inferenceStatus({ canInfer, endpoint }: DirectScoringContext): string {
  return !canInfer ? "온라인 추론 권한 없음" : endpoint ? "온라인 추론 준비 중" : "온라인 추론 미연결";
}

async function predictHours(model: ModelRevision, endpoint: ServingEndpoint, inputs: HourInputs, signal: AbortSignal): Promise<HourResult[]> {
  const response = await request<Prediction>("/api/serving/endpoints/" + encodeURIComponent(endpoint.id) + "/predict", {
    method: "POST", headers: { "Content-Type": "application/json" }, signal,
    body: JSON.stringify({ expected_model_revision_id: model.id, inputs, include_contributions: true }),
  });
  if (response.model_revision_id !== model.id || response.outputs.length !== inputs.length) throw new Error("선택한 모델과 계산 결과가 일치하지 않습니다.");
  return hourResults(response);
}

const servingStopped = (cause: unknown) => cause instanceof ApiError && ["SOS-SERVING-NOT-READY", "SOS-SERVING-UNAVAILABLE"].includes(cause.code ?? "");

/** 하루 24시간을 한 번의 요청으로 계산한다. 새 결과가 오기 전에는 마지막 결과를 유지한다. */
export function useDayPrediction(context: DirectScoringContext, inputs: HourInputs) {
  const { model, endpoint, onRecheckEndpoint } = context;
  const results = useRef(new Map<string, HourResult[]>());
  const [, setVersion] = useState(0);
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
  const live = isLive(context);
  const key = model.id + JSON.stringify(inputs);
  useEffect(() => {
    if (!live || !endpoint || results.current.has(key)) return;
    const abort = new AbortController();
    const timer = window.setTimeout(() => void predictHours(model, endpoint, inputs, abort.signal).then(values => {
      if (abort.signal.aborted) return;
      results.current.set(key, values);
      setFailure(null); setVersion(value => value + 1);
    }).catch(cause => {
      if (abort.signal.aborted) return;
      if (servingStopped(cause)) onRecheckEndpoint();
      setFailure({ key, message: formatError(cause) });
    }), SETTLE_MS);
    return () => { window.clearTimeout(timer); abort.abort(); };
  }, [key, live, endpoint?.id]);
  return { live, current: results.current.get(key) ?? null, error: failure?.key === key ? failure.message : "" };
}

/** 여러 날의 입력을 하루씩 나누어 함께 계산한다. 계산한 뒤에는 추론 서비스가 멈춰도 결과를 유지한다. */
export function useDaysPrediction(context: DirectScoringContext, days: readonly HourInputs[]) {
  const { model, endpoint, onRecheckEndpoint } = context;
  const [results, setResults] = useState<HourResult[][] | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const live = isLive(context);
  useEffect(() => {
    if (!live || !endpoint) return;
    const abort = new AbortController();
    setError("");
    void Promise.all(days.map(inputs => predictHours(model, endpoint, inputs, abort.signal))).then(values => {
      if (!abort.signal.aborted) setResults(values);
    }).catch(cause => {
      if (abort.signal.aborted) return;
      if (servingStopped(cause)) onRecheckEndpoint();
      setError(formatError(cause));
    });
    return () => abort.abort();
  }, [live, endpoint?.id, days, retry]);
  return { live, results, error, retry: () => setRetry(value => value + 1) };
}
