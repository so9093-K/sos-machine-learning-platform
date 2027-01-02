/** Playground에서 실제 기록을 나란히 비교하는 화면들이 함께 쓰는 조회와 표시. */
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { ArrowRight } from "lucide-react";
import "./observation-day-comparison.css";
import { formatError, request } from "./api";
import { featureLabel, formatFeatureValue, type FeaturePresentationContext } from "./feature-presentation";
import { countRatio } from "./observation-days";
import type { ModelRevision, ScoringObservations, ScoringTimeline } from "./types";

type Loaded<T> = { modelId: string; state: "found" | "done"; comparison?: T | null; error?: string };

/** 모델에 맞는 비교 기록을 찾아 표시한다. 비교할 기록이 없는 모델에서는 아무것도 표시하지 않는다.
 *  load는 분석을 찾은 즉시 onFound를 호출한다. 기록을 읽는 동안 아래 입력 영역이 밀리지 않게 자리를 먼저 잡는다. */
export function ComparisonLoader<T>({ model, label, height = 760, load, children }: {
  model: ModelRevision; label: string;
  /** 기록을 읽은 뒤의 높이(px). 읽는 동안 같은 자리를 잡아 아래 입력 영역의 이동을 줄인다. */
  height?: number;
  load: (model: ModelRevision, signal: AbortSignal, onFound: () => void) => Promise<T | null>;
  children: (comparison: T) => ReactNode;
}) {
  const [loaded, setLoaded] = useState<Loaded<T> | null>(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const abort = new AbortController(), modelId = model.id;
    setLoaded(null);
    void load(model, abort.signal, () => setLoaded({ modelId, state: "found" }))
      .then(comparison => { if (!abort.signal.aborted) setLoaded({ modelId, state: "done", comparison }); })
      .catch(cause => { if (!abort.signal.aborted) setLoaded({ modelId, state: "done", error: formatError(cause) }); });
    return () => abort.abort();
  }, [model.id, retry]);
  if (loaded?.modelId !== model.id) return null;
  if (loaded.state === "found") return <section className="day-comparison day-comparison-loading" aria-label={label} style={{ minHeight: height }}>
    <p role="status" className="muted">기록 조회 중</p></section>;
  if (loaded.error) return <p role="alert" className="day-comparison-error">{label} 조회 실패 · {loaded.error}{" "}
    <button type="button" className="ghost" onClick={() => setRetry(value => value + 1)}>다시 조회</button></p>;
  return loaded.comparison ? <>{children(loaded.comparison)}</> : null;
}

/** 조회를 하나씩 순서대로 실행한다. 저장 결과 조회는 동시 실행 수가 제한되어 한꺼번에 요청하면 거절될 수 있다.
 *  이미 읽은 구간은 다시 읽지 않으며, 더 이상 표시하지 않는 구간의 대기는 중단한다. */
export function useTimelines(paths: readonly string[], retry: number, delay = 0) {
  const cache = useRef(new Map<string, ScoringTimeline>());
  const [, setVersion] = useState(0);
  const [error, setError] = useState("");
  const key = paths.join("\n");
  useEffect(() => {
    const abort = new AbortController();
    setError("");
    const timer = window.setTimeout(() => void (async () => {
      try {
        for (const path of paths) {
          if (cache.current.has(path)) continue;
          cache.current.set(path, await request<ScoringTimeline>(path, { signal: abort.signal }));
          setVersion(value => value + 1);
        }
      } catch (cause) { if (!abort.signal.aborted) setError(formatError(cause)); }
    })(), delay);
    return () => { window.clearTimeout(timer); abort.abort(); };
  }, [key, retry]);
  return { pages: paths.map(path => cache.current.get(path)), error };
}

/** 고른 기록을 적용한 실험 입력이 보이도록 비교 영역의 끝으로 이동한다. */
export function scrollToInput(end: RefObject<HTMLElement | null>) {
  requestAnimationFrame(() => end.current?.scrollIntoView({ block: "start",
    behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }));
}

type Row = ScoringObservations["items"][number];
export type ComparedRecord = { tone: "usual" | "event"; title: string; record: Row };

/** 두 기록의 특성값을 묶음별 막대로 나란히 표시한다. scale은 그 특성의 막대가 가득 차는 값이다.
 *  different는 두 기록의 차이가 큰 특성이며, 나머지 특성을 흐리게 표시해 달라진 값을 먼저 읽게 한다. */
export function RecordBars({ columns, totals = [], sections, scale, label, different, note, presentation, action, disabled, onApply }: {
  columns: readonly ComparedRecord[]; totals?: readonly string[];
  sections: readonly { title: string; names: readonly string[] }[];
  scale: (name: string) => number; label?: (name: string, section: string) => string; different: readonly string[];
  note: string; presentation?: FeaturePresentationContext;
  action: string; disabled: boolean; onApply: (record: Row) => void;
}) {
  const text = (record: Row, name: string) => {
    const value = record.features[name];
    return typeof value === "number" ? formatFeatureValue(name, value, Math.abs(value) < .1 ? 1 : 3, presentation) : "결측";
  };
  return <div className="day-counts">
    <div className="day-counts-head"><span />
      {columns.map(column => <div key={column.tone} className={"day-panel-" + column.tone}>
        <h4>{column.title}</h4>
        <dl><div><dt>이상 점수</dt><dd>{column.record.anomaly_score?.toFixed(3) ?? "—"}</dd></div>
          {totals.map(name => <div key={name}><dt>{featureLabel(name, presentation)}</dt><dd>{text(column.record, name)}</dd></div>)}</dl>
      </div>)}
    </div>
    {sections.map(section => <div className="day-count-section" key={section.title} role="group" aria-label={section.title}>
      <h5>{section.title}</h5>
      {section.names.map(name => <div className="day-count-row" key={name} data-similar={different.length > 0 && !different.includes(name) || undefined}>
        <span>{label ? label(name, section.title) : featureLabel(name, presentation)}</span>
        {columns.map(column => {
          const value = Number(column.record.features[name] ?? 0);
          return <div key={column.tone} className={"day-count day-count-" + column.tone} data-empty={!value || undefined}>
            <div><i style={{ width: countRatio(value, scale(name)) * 100 + "%" }} /></div><strong>{text(column.record, name)}</strong></div>;
        })}
      </div>)}
    </div>)}
    <div className="day-counts-actions"><small>{different.length > 0 && <>진한 항목 · 큰 차이<br /></>}{note}</small>
      {columns.map(column => <button key={column.tone} type="button" className="secondary" disabled={disabled}
        onClick={() => onApply(column.record)}>{action} <ArrowRight size={14} aria-hidden="true" /></button>)}</div>
  </div>;
}
