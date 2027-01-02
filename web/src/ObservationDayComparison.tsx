/** 평소 하루와 고른 날의 실제 관측을 같은 시각으로 나란히 놓고, 고른 시점의 값을 고치며 실험한다. */
import { useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { EChartsCoreOption } from "echarts";
import { scrollToInput, useTimelines } from "./ComparisonParts";
import { CHART_COLORS, DataChart } from "./DataChart";
import { featureLabel, formatFeatureValue, groupFeatures, modelFeatureContext, type FeaturePresentationContext } from "./feature-presentation";
import { DAY_MINUTES, clock, dailyQuery, dateOf, dayQuery, dayTrace, eventDay, eventOn, eventWindow, nearestObservation,
  observationDays, sharedAxis, traceValue, usualDay, type MinuteWindow, type ObservationDay, type RecordedEvent } from "./observation-days";
import { analysesWithEvents, analysisReader, timelinePath } from "./playground-analyses";
import { recordInput } from "./playground-input-contract";
import { PLOT, PlotPointer } from "./PlotPointer";
import { RecordExperiment } from "./RecordExperiment";
import type { ValueScale } from "./record-experiment";
import type { RecordFinder, RecordViewProps } from "./RecordPlayground";
import type { ModelRevision, ScoringObservations, ScoringResult, ScoringTimeline } from "./types";

type Trace = [number, number | null][];
type Moment = ScoringObservations["items"][number];
type Comparison = {
  result: ScoringResult; sourceName: string; events: RecordedEvent[]; features: string[];
  days: ObservationDay[]; usual: string;
};
const SCORE = "";
const MOMENT_DELAY_MS = 150;

const dayLabel = (date: string) => Number(date.slice(5, 7)) + "월 " + Number(date.slice(8)) + "일";

/** 이 모델로 계산한 분석 중 제공처의 사건 기록이 있는 원본을 찾는다. 없으면 null. */
async function loadComparison(model: ModelRevision, signal: AbortSignal, onFound: () => void): Promise<Comparison | null> {
  const { read } = analysisReader(signal);
  for await (const { result, sourceName, source } of analysesWithEvents(model, signal, event => event.group === null)) {
    onFound();
    const range = await read<ScoringTimeline>(timelinePath(result.id, new URLSearchParams({ limit: "2" })));
    if (!range.range_start || !range.range_end) continue;
    const days = observationDays(await read<ScoringTimeline>(timelinePath(result.id, dailyQuery(range.range_start, range.range_end))));
    const events = source.events.filter(event => eventDay(event, days));
    const features = [...new Set(events.flatMap(event => event.features))].filter(name => result.feature_names.includes(name));
    const usual = usualDay(days, events);
    if (events.length && features.length && usual) return { result, sourceName, events, features, days, usual };
  }
  return null;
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

export const findObservationDays: RecordFinder = async (model, signal, onFound) => {
  const comparison = await loadComparison(model, signal, onFound);
  return comparison && (props => <DayComparison key={comparison.result.id} comparison={comparison} {...props} />);
};

/** 측정값의 막대 눈금은 학습 데이터의 최솟값부터 최댓값까지다. 두 기록이 그 밖에 있으면 함께 보이도록 넓힌다. */
function measuredScale(model: ModelRevision, name: string, values: readonly number[]): ValueScale {
  const trained = model.runtime.feature_training_profile?.features?.[name];
  return { log: false, min: Math.min(...values, ...(trained ? [trained.min] : [])), max: Math.max(...values, ...(trained ? [trained.max] : [])) };
}

function DayComparison({ comparison, context, disabled, onOpenInput }: RecordViewProps & { comparison: Comparison }) {
  const { model } = context;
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

  // 시각을 옮겨 다음 관측을 읽는 동안에는 직전 시점의 값을 유지한다.
  const moment = useRef<readonly Moment[] | null>(null);
  if (observations.every(item => item !== null)) moment.current = observations as Moment[];
  const pair = moment.current;
  const sections = useMemo(() => groupFeatures(Object.fromEntries(model.features.map(name => [name, 0])), presentation)
    .map(item => ({ title: item.title, names: item.entries.map(([name]) => name) })), [model]);
  const momentTitle = (name: string, row: Moment) => name + " · " + row.observed_at!.slice(11, 16);
  function open(row: Moment, edited: Record<string, number | null> | null) {
    const input = recordInput(model, result, row, comparison.sourceName, edited);
    if (!input) return;
    onOpenInput(input);
    scrollToInput(endRef);
  }

  return <section className="day-comparison" aria-label="하루 기록 실험">
    <div className="day-comparison-heading">
      <div><h3>하루 기록 실험</h3><p><strong>{(event ?? latest.event).title}</strong> {(event ?? latest.event).description}</p></div>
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
        title={(column === 0 ? "평소" : event?.title ?? "사건 기록 없음") + " · " + dayLabel(day)}
        note={recorded ? "기록 " + clock(recorded.start) + "–" + clock(recorded.end) : ""}
        time={observation?.observed_at?.slice(11, 19) ?? (moments.pages[column] ? "기록 없음" : clock(minute))}
        minute={minute} onMinute={setMinute}
        rows={rows.map((row, position) => ({ key: row || "score", label: row ? featureLabel(row, presentation) : "이상 점수",
          value: momentValue(row, observation ? row === SCORE ? observation.anomaly_score : observation.features[row]
            : moments.pages[column] ? null : traceValue(series[column][position] ?? [], minute), presentation), trace: series[column][position], axis: axes[position] }))}
        event={recorded} />;
    })}</div>
    <label className="day-time"><span>시각</span>
      <input type="range" min={0} max={DAY_MINUTES - 1} step={1} value={minute} aria-valuetext={clock(minute)}
        onChange={change => setMinute(Number(change.target.value))} />
      <output>{clock(minute)}</output></label>
    {pair && <div className="day-moment"><RecordExperiment key={pair[1].row_index} context={context} usual={{ title: momentTitle("평소", pair[0]), record: pair[0] }}
      record={{ title: momentTitle(eventOn(events, dateOf(pair[1].observed_at!))?.title ?? "사건 기록 없음", pair[1]), record: pair[1] }}
      sections={sections} scale={name => measuredScale(model, name, pair.map(row => Number(row.features[name] ?? 0)))} different={[]}
      note="막대 범위 · 학습 데이터의 최솟값–최댓값" presentation={presentation} disabled={disabled} onOpenInput={open} /></div>}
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

function DayPanel({ tone, title, note, time, minute, onMinute, rows, event }: {
  tone: "usual" | "event"; title: string; note: string; time: string; minute: number; onMinute: (minute: number) => void;
  rows: { key: string; label: string; value: string; trace: Trace | null; axis: ReturnType<typeof sharedAxis> }[];
  event: MinuteWindow | null;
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
  </article>;
}
