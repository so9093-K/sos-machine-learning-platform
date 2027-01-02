/** 모델과 함께 공개한 실제 기록에서 시작하는 실험. 기록의 구성에 맞는 화면을 찾아 표시한다. */
import { useEffect, useState, type ReactNode } from "react";
import "./observation-day-comparison.css";
import { formatError } from "./api";
import type { DirectScoringContext } from "./direct-scoring";
import { findDemandDays } from "./DemandDayPlayground";
import { findGroupDays } from "./GroupDayComparison";
import { findHostMinutes } from "./HostMinuteComparison";
import { findObservationDays } from "./ObservationDayComparison";
import type { LatestPlaygroundRun, ObservationExperiment } from "./playground-input-contract";
import type { ModelRevision } from "./types";

export type RecordViewProps = {
  context: DirectScoringContext; disabled: boolean;
  /** 기록이나 고친 값을 모든 특성을 편집하는 입력으로 넘긴다. */
  onOpenInput: (input: ObservationExperiment) => void;
  /** 마지막으로 계산한 입력. API 요청 예시에 사용한다. */
  onLatestRun?: (run: LatestPlaygroundRun) => void;
};
export type RecordView = (props: RecordViewProps) => ReactNode;
/** 기록을 찾은 즉시 onFound를 호출한다. 기록을 읽는 동안 아래 영역이 밀리지 않게 자리를 먼저 잡는다. */
export type RecordFinder = (model: ModelRevision, signal: AbortSignal, onFound: () => void) => Promise<RecordView | null>;
export type RecordState = "searching" | "found" | "none";

const SCORE_FINDERS: readonly RecordFinder[] = [findObservationDays, findGroupDays, findHostMinutes];
const VALUE_FINDERS: readonly RecordFinder[] = [findDemandDays];

export function RecordPlayground({ onState, ...props }: RecordViewProps & { onState: (modelId: string, state: RecordState) => void }) {
  const { model } = props.context;
  const [loaded, setLoaded] = useState<{ modelId: string; view?: RecordView; error?: string } | null>(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const abort = new AbortController(), modelId = model.id;
    setLoaded(null); onState(modelId, "searching");
    const finders = model.output_type === "value_prediction_v1" ? VALUE_FINDERS : SCORE_FINDERS;
    void Promise.allSettled(finders.map(find => find(model, abort.signal, () => { if (!abort.signal.aborted) setLoaded(previous => previous ?? { modelId }); })))
      .then(results => {
        if (abort.signal.aborted) return;
        const view = results.map(result => result.status === "fulfilled" ? result.value : null).find(found => found !== null);
        const failed = results.find(result => result.status === "rejected");
        setLoaded(view ? { modelId, view } : failed ? { modelId, error: formatError(failed.reason) } : null);
        onState(modelId, view ? "found" : "none");
      });
    return () => abort.abort();
  }, [model.id, retry]);
  if (loaded?.modelId !== model.id) return null;
  if (loaded.error) return <p role="alert" className="day-comparison-error">기록 조회 실패 · {loaded.error}{" "}
    <button type="button" className="ghost" onClick={() => setRetry(value => value + 1)}>다시 조회</button></p>;
  return loaded.view ? <>{loaded.view(props)}</>
    : <section className="day-comparison day-comparison-loading" aria-label="기록 비교"><p role="status" className="muted">기록 조회 중</p></section>;
}
