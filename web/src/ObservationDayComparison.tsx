/** 평소 하루와 사건이 기록된 날의 실제 관측을 같은 시각으로 비교하고, 고른 시점을 실험 입력으로 넘긴다. */
import { useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from "react";
import { ArrowRight, ChevronLeft, ChevronRight } from "lucide-react";
import type { EChartsCoreOption } from "echarts";
import "./observation-day-comparison.css";
import { CHART_COLORS, DataChart } from "./DataChart";
import { ApiError, formatError, request } from "./api";
import { featureLabel, formatFeatureValue, modelFeatureContext, type FeaturePresentationContext } from "./feature-presentation";
import { DAY_MINUTES, dailyQuery, dayQuery, dayTrace, eventDay, eventOn, eventWindow, nearestObservation,
  observationDays, sharedAxis, traceValue, usualDay, type MinuteWindow, type ObservationDay, type RecordedEvent } from "./observation-days";
import { scoredObservationInput, scoringReferenceFor, type ObservationExperiment } from "./playground-input-contract";
import type { Dataset, Job, JobPage, ModelRevision, PublicSource, ScoringResult, ScoringTimeline } from "./types";

type Trace = [number, number | null][];
type Comparison = {
  result: ScoringResult; sourceName: string; events: RecordedEvent[]; features: string[];
  days: ObservationDay[]; usual: string;
};
/** 그래프 안쪽 좌우 여백. 시각 표시선·눈금과 같은 값을 사용한다. */
const PLOT = { left: 42, right: 10 };
const SCORE = "";
const MOMENT_DELAY_MS = 150;

const timelinePath = (resultId: string, query: URLSearchParams) =>
  "/api/ml/scoring/results/" + encodeURIComponent(resultId) + "/timeline?" + query;
const clock = (minute: number) =>
  String(Math.floor(minute / 60)).padStart(2, "0") + ":" + String(Math.floor(minute % 60)).padStart(2, "0");
const dayLabel = (date: string) => Number(date.slice(5, 7)) + "월 " + Number(date.slice(8)) + "일";

/** 이 모델로 계산한 분석 중 제공처의 사건 기록이 있는 원본을 찾는다. 없으면 null.
 *  onFound는 분석을 찾은 즉시 호출한다. 기록을 읽는 동안 아래 입력 영역이 밀리지 않게 자리를 먼저 잡는다. */
async function loadComparison(model: ModelRevision, signal: AbortSignal, onFound: () => void): Promise<Comparison | null> {
  const read = <T,>(path: string) => request<T>(path, { signal });
  // 삭제했거나 권한이 없는 지난 자원은 건너뛰고 다음 분석을 찾는다.
  const readExisting = <T,>(path: string) => read<T>(path).catch((cause: unknown) => {
    if (cause instanceof ApiError && (cause.status === 403 || cause.status === 404)) return null;
    throw cause;
  });
  const sources = (await read<PublicSource[]>("/api/public-datasets"))
    .filter(source => source.topic === model.topic_id && source.events.length);
  if (!sources.length) return null;
  const jobs = await read<JobPage>("/api/jobs?kind=ml_score&status=Succeeded&limit=20&model_revision_id=" + encodeURIComponent(model.id));
  const checked = new Map<string, { name: string; source?: PublicSource }>();
  for (const job of jobs.items) {
    const resultId = job.result?.scoring_result_id;
    if (typeof resultId !== "string" || !job.dataset_id) continue;
    let origin = checked.get(job.dataset_id);
    if (!origin) {
      const dataset = await readExisting<Dataset>("/api/datasets/" + encodeURIComponent(job.dataset_id));
      const producer = dataset?.source_job_id
        ? await readExisting<Job>("/api/jobs/" + encodeURIComponent(dataset.source_job_id)) : null;
      const provenance = producer?.result?.public_source as { id?: unknown } | undefined;
      origin = { name: dataset?.name ?? "", source: sources.find(source => source.id === provenance?.id) };
      checked.set(job.dataset_id, origin);
    }
    if (!origin.source) continue;
    const result = await readExisting<ScoringResult>("/api/ml/scoring/results/" + encodeURIComponent(resultId));
    if (!result || result.model_revision_id !== model.id || result.score_summary.observation_time_kind === "calendar_date") continue;
    onFound();
    const range = await read<ScoringTimeline>(timelinePath(resultId, new URLSearchParams({ limit: "2" })));
    if (!range.range_start || !range.range_end) continue;
    const days = observationDays(await read<ScoringTimeline>(timelinePath(resultId, dailyQuery(range.range_start, range.range_end))));
    const events = origin.source.events.filter(event => eventDay(event, days));
    const features = [...new Set(events.flatMap(event => event.features))].filter(name => result.feature_names.includes(name));
    const usual = usualDay(days, events);
    if (events.length && features.length && usual)
      return { result, sourceName: origin.name, events, features, days, usual };
  }
  return null;
}

/** 조회를 하나씩 순서대로 실행한다. 저장 결과 조회는 동시 실행 수가 제한되어 한꺼번에 요청하면 거절될 수 있다.
 *  이미 읽은 구간은 다시 읽지 않으며, 더 이상 표시하지 않는 구간의 대기는 중단한다. */
function useTimelines(paths: readonly string[], retry: number, delay = 0) {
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

/** 그래프 위의 위치를 0~1 비율로 읽는다. 누른 채 움직이는 동안 이어서 전달한다. */
function PlotPointer({ label, onMove, onHover, children }: {
  label: string; onMove: (ratio: number) => void; onHover?: (ratio: number | null) => void; children?: ReactNode;
}) {
  function ratio(event: PointerEvent<HTMLDivElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    return Math.min(1, Math.max(0, (event.clientX - box.left) / box.width));
  }
  return <div className="day-plot-pointer" title={label} style={{ left: PLOT.left, right: PLOT.right }}
    onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); onMove(ratio(event)); }}
    onPointerMove={event => { const at = ratio(event); onHover?.(at); if (event.buttons) onMove(at); }}
    onPointerLeave={() => onHover?.(null)}>{children}</div>;
}

function traceOption(trace: Trace, axis: NonNullable<ReturnType<typeof sharedAxis>>, color: string, event: MinuteWindow | null): EChartsCoreOption {
  return {
    animation: false, grid: { ...PLOT, top: 8, bottom: 6 }, tooltip: { show: false },
    xAxis: { type: "value", min: 0, max: DAY_MINUTES, interval: 360, axisLabel: { show: false }, axisTick: { show: false }, splitLine: { show: true } },
    yAxis: { type: "value", ...axis, axisLine: { show: false }, axisTick: { show: false }, axisLabel: { hideOverlap: true, fontSize: 11 } },
    series: [{
      type: "line", data: trace, showSymbol: false, silent: true, connectNulls: false,
      lineStyle: { width: 1.5, color },
      // 0에서 시작하는 축에서만 면적이 양을 나타낸다.
      ...(axis.min === 0 ? { areaStyle: { color, opacity: .2 } } : {}),
      ...(event ? { markArea: { silent: true, itemStyle: { color: CHART_COLORS.negative, opacity: .12 },
        data: [[{ xAxis: event.start }, { xAxis: event.end }]] } } : {}),
    }],
  };
}

function DayTrace({ trace, axis, color, event, ariaLabel }: {
  trace: Trace; axis: NonNullable<ReturnType<typeof sharedAxis>>; color: string; event: MinuteWindow | null; ariaLabel: string;
}) {
  const option = useMemo(() => traceOption(trace, axis, color, event),
    [trace, axis.min, axis.max, color, event?.start, event?.end]);
  return <DataChart option={option} ariaLabel={ariaLabel} />;
}

export function ObservationDayComparison({ model, disabled, onSelectInput }: {
  model: ModelRevision; disabled: boolean; onSelectInput: (input: ObservationExperiment) => void;
}) {
  const [loaded, setLoaded] = useState<{ modelId: string; state: "found" | "done"; comparison?: Comparison | null; error?: string } | null>(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const abort = new AbortController(), modelId = model.id;
    setLoaded(null);
    void loadComparison(model, abort.signal, () => setLoaded({ modelId, state: "found" }))
      .then(comparison => { if (!abort.signal.aborted) setLoaded({ modelId, state: "done", comparison }); })
      .catch(cause => { if (!abort.signal.aborted) setLoaded({ modelId, state: "done", error: formatError(cause) }); });
    return () => abort.abort();
  }, [model.id, retry]);
  if (loaded?.modelId !== model.id) return null;
  if (loaded.state === "found") return <section className="day-comparison day-comparison-loading" aria-label="하루 기록 비교">
    <p role="status" className="muted">하루 기록 불러오는 중</p></section>;
  if (loaded.error) return <p role="alert" className="day-comparison-error">하루 기록 조회 실패 · {loaded.error}{" "}
    <button type="button" className="ghost" onClick={() => setRetry(value => value + 1)}>다시 조회</button></p>;
  return loaded.comparison ? <DayComparison key={loaded.comparison.result.id} model={model} comparison={loaded.comparison}
    disabled={disabled} onSelectInput={onSelectInput} /> : null;
}

function DayComparison({ model, comparison, disabled, onSelectInput }: {
  model: ModelRevision; comparison: Comparison; disabled: boolean; onSelectInput: (input: ObservationExperiment) => void;
}) {
  const { result, events, features, days, usual } = comparison;
  const presentation = modelFeatureContext(model);
  const eventDays = events.map(event => ({ event, date: eventDay(event, days)! }));
  const latest = eventDays[eventDays.length - 1];
  const [date, setDate] = useState(latest.date);
  const [minute, setMinute] = useState(() => {
    const window = eventWindow(latest.event, latest.date)!;
    return Math.round((window.start + window.end) / 2);
  });
  const [hovered, setHovered] = useState<number | null>(null);
  const [retry, setRetry] = useState(0);
  const endRef = useRef<HTMLDivElement>(null);
  const shown = [usual, date];
  const event = eventOn(events, date);
  const rows = [...features, SCORE];

  // 점수는 모든 특성 조회에 함께 오므로 특성 수만큼만 읽는다.
  const traces = useTimelines(shown.flatMap(day => features.map(feature => {
    const query = dayQuery(day);
    query.set("feature", feature); query.set("limit", "480");
    return timelinePath(result.id, query);
  })), retry);
  const pageOf = (day: number, row: string) => traces.pages[day * features.length + Math.max(0, features.indexOf(row))];
  const series = useMemo(() => shown.map((_, day) => rows.map(row => {
    const page = pageOf(day, row);
    return page ? dayTrace(page, row !== SCORE) : null;
  })), traces.pages);
  const axes = useMemo(() => rows.map((_, row) => sharedAxis(series.flatMap(day => day[row] ? [day[row]!] : []))), [series]);

  // 실제 관측은 시각이 속한 한 시간만 읽는다. 시각을 옮기는 동안에는 그래프의 값을 보이고, 멈추면 그 시점의 관측으로 바꾼다.
  const hour = Math.min(23, Math.floor(minute / 60));
  const moments = useTimelines(shown.map(day => {
    const from = day + "T" + String(hour).padStart(2, "0");
    return timelinePath(result.id, new URLSearchParams({ start: from + ":00:00Z", end: from + ":59:59.999999Z", limit: "500" }));
  }), retry, MOMENT_DELAY_MS);
  const observations = moments.pages.map(page => page ? nearestObservation(page, minute) : null);

  const index = days.findIndex(day => day.date === date);
  const pointed = days[hovered ?? index];
  const strip = useMemo<EChartsCoreOption>(() => ({
    animation: false, grid: { ...PLOT, top: 6, bottom: 22 }, tooltip: { show: false },
    xAxis: { type: "category", data: days.map(day => day.date), axisTick: { show: false },
      axisLabel: { interval: (_: number, value: string) => value.endsWith("-01"), formatter: (value: string) => Number(value.slice(5, 7)) + "월" } },
    yAxis: { type: "value", ...sharedAxis([days.map(day => [0, day.score])]), axisLine: { show: false }, axisLabel: { hideOverlap: true, fontSize: 11 } },
    series: [{ type: "scatter", silent: true, symbolSize: 6, data: days.map(day => ({
      value: day.score, itemStyle: { color: eventOn(events, day.date) ? CHART_COLORS.negative : day.date === usual ? CHART_COLORS.positive : CHART_COLORS.label,
        opacity: eventOn(events, day.date) || day.date === usual ? 1 : .55 },
    })) }],
  }), [days, events, usual]);
  const dayAt = (ratio: number) => Math.min(days.length - 1, Math.floor(ratio * days.length));

  function applyMoment(day: number) {
    const row = observations[day];
    const input = row && scoredObservationInput(model, scoringReferenceFor(result), row, comparison.sourceName);
    if (!input) return;
    onSelectInput(input);
    requestAnimationFrame(() => endRef.current?.scrollIntoView({ block: "start",
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }));
  }

  return <section className="day-comparison" aria-label="하루 기록 비교">
    <div className="day-comparison-heading">
      <div><h3>하루 기록 비교</h3><p><strong>{(event ?? latest.event).title}</strong> {(event ?? latest.event).description}</p></div>
      <div className="day-events" role="group" aria-label={latest.event.title + " 기록"}>
        {eventDays.map(item => <button key={item.event.start} type="button" className="secondary" aria-pressed={item.event === event}
          onClick={() => setDate(item.date)}>{dayLabel(item.date)}</button>)}
      </div>
    </div>
    {(traces.error || moments.error) && <p role="alert">기록 조회 실패 · {traces.error || moments.error}{" "}
      <button type="button" className="ghost" onClick={() => setRetry(value => value + 1)}>다시 조회</button></p>}
    <div className="day-panels">{shown.map((day, column) => {
      const recorded = column === 1 && event ? eventWindow(event, day) : null;
      const observation = observations[column];
      return <DayPanel key={column} tone={column ? "event" : "usual"}
        title={(column === 0 ? "평소" : event?.title ?? "기록된 사건 없음") + " · " + dayLabel(day)}
        note={recorded ? "기록 " + clock(recorded.start) + "–" + clock(recorded.end) : ""}
        time={observation?.observed_at?.slice(11, 19) ?? (moments.pages[column] ? "기록 없음" : clock(minute))}
        minute={minute} onMinute={setMinute}
        rows={rows.map((row, position) => ({ key: row || "score", label: row ? featureLabel(row, presentation) : "이상 점수",
          value: momentValue(row, observation ? row === SCORE ? observation.anomaly_score : observation.features[row]
            : moments.pages[column] ? null : traceValue(series[column][position] ?? [], minute), presentation), trace: series[column][position], axis: axes[position] }))}
        event={recorded}
        action={<button type="button" className="secondary" disabled={disabled || !observation} onClick={() => applyMoment(column)}>
          이 시점 값으로 실험 <ArrowRight size={14} aria-hidden="true" /></button>} />;
    })}</div>
    <label className="day-time"><span>시각</span>
      <input type="range" min={0} max={DAY_MINUTES - 1} step={1} value={minute} aria-valuetext={clock(minute)}
        onChange={change => setMinute(Number(change.target.value))} />
      <output>{clock(minute)}</output></label>
    <div className="day-strip">
      <div className="day-strip-heading"><span>날짜별 평균 이상 점수</span>
        <div><button type="button" className="ghost" aria-label="이전 날짜" disabled={index <= 0} onClick={() => setDate(days[index - 1].date)}><ChevronLeft size={16} aria-hidden="true" /></button>
          <strong>{dayLabel(pointed.date)} · {pointed.score.toFixed(3)}</strong>
          <button type="button" className="ghost" aria-label="다음 날짜" disabled={index >= days.length - 1} onClick={() => setDate(days[index + 1].date)}><ChevronRight size={16} aria-hidden="true" /></button></div>
      </div>
      <div className="day-strip-plot"><DataChart option={strip} ariaLabel="날짜별 평균 이상 점수" />
        <PlotPointer label="날짜 선택" onMove={ratio => setDate(days[dayAt(ratio)].date)} onHover={ratio => setHovered(ratio === null ? null : dayAt(ratio))}>
          <i className="day-strip-selected" style={{ left: (index + .5) / days.length * 100 + "%" }} />
        </PlotPointer></div>
    </div>
    <div ref={endRef} className="day-comparison-end" />
  </section>;
}

function momentValue(row: string, value: unknown, presentation?: FeaturePresentationContext): string {
  if (typeof value !== "number") return "—";
  return row === SCORE ? value.toFixed(3) : formatFeatureValue(row, value, 3, presentation);
}

function DayPanel({ tone, title, note, time, minute, onMinute, rows, event, action }: {
  tone: "usual" | "event"; title: string; note: string; time: string; minute: number; onMinute: (minute: number) => void;
  rows: { key: string; label: string; value: string; trace: Trace | null; axis: ReturnType<typeof sharedAxis> }[];
  event: MinuteWindow | null; action: ReactNode;
}) {
  const color = tone === "usual" ? CHART_COLORS.positive : CHART_COLORS.negative;
  return <article className={"day-panel day-panel-" + tone} aria-label={title}>
    <div className="day-panel-heading"><h4>{title}</h4>{note && <span>{note}</span>}<time>{time}</time></div>
    <div className="day-traces">
      {rows.map(row => <div className="day-trace" key={row.key}>
        <div><span>{row.label}</span><strong>{row.value}</strong></div>
        {row.trace && row.axis ? <DayTrace trace={row.trace} axis={row.axis} color={color} event={event} ariaLabel={title + " " + row.label} />
          : <div className="chart" aria-busy="true" />}
      </div>)}
      <PlotPointer label="시각 선택" onMove={ratio => onMinute(Math.min(DAY_MINUTES - 1, Math.round(ratio * DAY_MINUTES)))}>
        <i className="day-cursor" style={{ left: minute / DAY_MINUTES * 100 + "%" }} />
      </PlotPointer>
    </div>
    <div className="day-hours" aria-hidden="true" style={{ marginLeft: PLOT.left, marginRight: PLOT.right }}>
      {["00", "06", "12", "18", "24"].map(hour => <span key={hour}>{hour}</span>)}</div>
    <div className="day-panel-action">{action}</div>
  </article>;
}
