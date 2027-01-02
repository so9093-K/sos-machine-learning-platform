/** 제공 모델의 전망 입력으로 계산한 앞으로의 시간별 수요와, 지난 날짜의 실제 수요와 예측을 하루씩 살펴보는 화면. */
import { useMemo, useRef, useState, type CSSProperties } from "react";
import type { EChartsCoreOption } from "echarts";
import "./demand-day.css";
import { useTimelines } from "./ComparisonParts";
import { CHART_COLORS, DataChart } from "./DataChart";
import { demandDay, HOURS, outlookDays, predictsDemandDay, recentDays, regionNames, type DemandDay, type OutlookDay, type PastDay } from "./demand-day";
import { DemandDayExperiment } from "./DemandDayExperiment";
import { inferenceStatus, useDaysPrediction, useRegionPrediction } from "./demand-prediction";
import { quantity } from "./demand-quantity";
import { formatRecordedAt } from "./display-format";
import { dailyQuery, dateOf, dayQuery, sharedAxis } from "./observation-days";
import { publishedRecords, recordReader, timelinePath, unlessMissing } from "./playground-records";
import { PLOT, PlotPointer } from "./PlotPointer";
import type { RecordFinder, RecordViewProps } from "./RecordPlayground";
import { ScoreStrip } from "./ScoreStrip";
import type { ModelOutlook, ModelRevision, PublishedRecord, ScoringTimeline } from "./types";

type Outlook = { source: string; publishedAt: string; days: OutlookDay[]; recent: PastDay[] };
type RecordedRange = { date: string; high: number; low: number };
type Past = PublishedRecord & { days: RecordedRange[] };
type ViewProps = Pick<RecordViewProps, "context" | "disabled" | "onLatestRun">;
const WEEKDAYS = ["월", "화", "수", "목", "금", "토", "일"];

const monthDay = (date: string) => Number(date.slice(5, 7)) + "월 " + Number(date.slice(8)) + "일";
const weekday = (day: DemandDay) => WEEKDAYS[day.records[0].features.weekday];
// -0.4°C를 "-0"으로 표시하지 않는다.
const degrees = (value: number) => String(Math.round(value) || 0);
const values = (day: DemandDay) => day.records.map(record => record.predicted);

type Reader = ReturnType<typeof recordReader>;
async function loadOutlook(model: ModelRevision, read: Reader): Promise<Outlook | null> {
  const outlook = await unlessMissing(read<ModelOutlook>("/api/ml/models/" + encodeURIComponent(model.id) + "/offering/outlook"));
  const days = outlook ? outlookDays(outlook, Date.now()) : [];
  return outlook && days.length ? { source: outlook.source, publishedAt: outlook.published_at, days, recent: recentDays(outlook, days[0].date) } : null;
}

async function loadPast(model: ModelRevision, read: Reader, onFound: () => void): Promise<Past | null> {
  for (const record of await publishedRecords(model, read)) {
    const { result } = record;
    if (result.score_summary.observation_time_kind === "calendar_date") continue;
    const range = await read<ScoringTimeline>(timelinePath(result.id, new URLSearchParams({ limit: "2" })));
    if (!range.range_start || !range.range_end) continue;
    onFound();
    const daily = await read<ScoringTimeline>(timelinePath(result.id, dailyQuery(range.range_start, range.range_end)));
    const days = daily.items.filter(item => item.count === HOURS).map(item => ({ date: dateOf(item.start), high: item.score_max, low: item.score_min }));
    if (days.length) return { ...record, days };
  }
  return null;
}

export const findDemandDays: RecordFinder = async (model, signal, onFound) => {
  if (!predictsDemandDay(model)) return null;
  const read = recordReader(signal);
  const [outlook, past] = await Promise.all([
    loadOutlook(model, read).then(found => { if (found) onFound(); return found; }), loadPast(model, read, onFound)]);
  return outlook || past ? props => <DemandDayPlayground key={model.id} outlook={outlook} past={past} {...props} /> : null;
};

function DemandDayPlayground({ outlook, past, ...props }: RecordViewProps & { outlook: Outlook | null; past: Past | null }) {
  const [view, setView] = useState<"outlook" | "past">(outlook ? "outlook" : "past");
  const years = past ? [...new Set([past.days[0], past.days[past.days.length - 1]].map(day => day.date.slice(0, 4)))].join("~") : "";
  return <section className="day-comparison demand-day" aria-label={props.context.model.runtime.regression!.target.label + " 예측"}>
    {outlook && past && <div className="day-events" role="group" aria-label="기간">
      <button type="button" className="secondary" aria-pressed={view === "outlook"} onClick={() => setView("outlook")}>주간 전망</button>
      <button type="button" className="secondary" aria-pressed={view === "past"} onClick={() => setView("past")}>{years}년 기록</button>
    </div>}
    {view === "outlook" && outlook && <OutlookDays outlook={outlook} {...props} />}
    {view === "past" && past && <PastDays past={past} {...props} />}
  </section>;
}

function OutlookDays({ outlook, ...props }: ViewProps & { outlook: Outlook }) {
  const { label } = quantity(props.context.model);
  const inputs = useMemo(() => outlook.days.map(day => day.inputs), [outlook]);
  const { live, results, error, retry } = useDaysPrediction(props.context, inputs);
  const regions = useRegionPrediction(props.context, inputs, regionNames(props.context.model).length);
  const days = useMemo(() => results?.map((day, index): DemandDay => ({ date: outlook.days[index].date,
    records: day.map(({ value }, hour) => ({ hour, features: inputs[index][hour], predicted: value, actual: outlook.days[index].actual[hour] })) })), [results]);
  const first = outlook.days[0].date, last = outlook.days[outlook.days.length - 1].date;
  return <>
    <div className="day-comparison-heading"><div>
      <h3>{monthDay(first)}~{first.slice(0, 7) === last.slice(0, 7) ? Number(last.slice(8)) + "일" : monthDay(last)} {label} 전망</h3>
      <p>{outlook.source} · {formatRecordedAt(outlook.publishedAt)}</p></div></div>
    {days ? <OutlookWeek days={days} regions={regions?.values ?? null} recent={outlook.recent} today={outlook.days.find(day => day.started)?.date} {...props} /> : <div className="muted demand-loading">
      {error ? <p role="alert">전망 계산 실패 · {error} <button type="button" className="ghost" onClick={retry}>다시 계산</button></p>
        : <p role="status">{live ? "전망 계산 중" : inferenceStatus(props.context)}</p>}</div>}
  </>;
}

/** regions는 [날짜][지역][시각]의 예측값이다. */
function OutlookWeek({ days, regions, recent, today, context, disabled, onLatestRun }: ViewProps & {
  days: DemandDay[]; regions: number[][][] | null; recent: PastDay[]; today?: string;
}) {
  const { label, unit, scaled, hourly } = quantity(context.model);
  const highest = useMemo(() => days.reduce((best, day) => Math.max(...values(day)) > Math.max(...values(best)) ? day : best), [days]);
  const [date, setDate] = useState(highest.date);
  const [region, setRegion] = useState(0);
  const index = Math.max(0, days.findIndex(day => day.date === date)), day = days[index];
  const actual = useMemo(() => [...recent.map(item => item.actual), ...days.map(item => item.records.map(record => record.actual))].flat(), [days, recent]);
  const bounds = useMemo(() => { const all = [...days.flatMap(values), ...actual.flatMap(value => value ?? [])]; return [Math.min(...all), Math.max(...all)] as const; }, [days, actual]);
  const regionBounds = useMemo(() => {
    const all = region && regions ? regions.flatMap(item => item[region]) : null;
    return all ? [Math.min(...all), Math.max(...all)] as const : bounds;
  }, [region, regions, bounds]);
  const count = recent.length + days.length, start = recent.length * HOURS;
  const week = useMemo<EChartsCoreOption>(() => ({
    animation: false, grid: { ...PLOT, top: 8, bottom: 8 }, tooltip: { show: false },
    xAxis: { type: "value", min: 0, max: count * HOURS, interval: HOURS, axisTick: { show: false }, axisLabel: { show: false }, splitLine: { show: true } },
    yAxis: { type: "value", ...sharedAxis([bounds.map((value, at) => [at, scaled(value)])]), axisLine: { show: false }, axisTick: { show: false }, axisLabel: { fontSize: 11 } },
    series: [
      { type: "line", silent: true, showSymbol: false, lineStyle: { color: CHART_COLORS.label, width: 2 },
        data: actual.map((value, at) => [at + .5, value === null ? null : scaled(value)]) },
      { type: "line", silent: true, showSymbol: false, lineStyle: { color: CHART_COLORS.positive, width: 2 },
        data: days.flatMap(values).map((value, at) => [start + at + .5, scaled(value)]) }],
  }), [days, actual]);
  const past = recent.length / count;
  return <>
    <div className="demand-week">
      <div className="demand-week-days" role="group" aria-label="날짜 선택" style={{ "--past": recent.length, "--days": days.length } as CSSProperties}>
        {recent.map(item => <div key={item.date}><span>{Number(item.date.slice(8))}일 {WEEKDAYS[(new Date(item.date).getUTCDay() + 6) % 7]}</span>
          <strong>{hourly(Math.max(...item.actual.flatMap(value => value ?? [])))}</strong></div>)}
        {days.map(item => {
        const temperatures = item.records.map(record => record.features.temperature);
        return <button key={item.date} type="button" className="ghost" aria-pressed={item.date === day.date} onClick={() => setDate(item.date)}>
          <span>{item.date === today ? "오늘" : Number(item.date.slice(8)) + "일"} {weekday(item)}</span><strong>{hourly(Math.max(...values(item)))}</strong>
          <small>{degrees(Math.min(...temperatures))} / {degrees(Math.max(...temperatures))}°C</small></button>; })}</div>
      <div className="demand-plot"><DataChart option={week} ariaLabel={"시간별 " + label + " 전망"} />
        <PlotPointer label="날짜 선택" onMove={ratio => setDate(days[Math.min(days.length - 1, Math.max(0, Math.floor(ratio * count) - recent.length))].date)}>
          <i className="demand-week-selected" style={{ left: (past + index / count) * 100 + "%", width: 100 / count + "%" }} /></PlotPointer></div>
      <p>{actual.some(value => value !== null) && <><i data-line="actual" aria-hidden="true" />실제 <i data-line="predicted" aria-hidden="true" />예측 · </>}{regionNames(context.model)[0]} 날짜별 최대 {label}({unit})<span> · 최저 / 최고 기온</span></p>
    </div>
    <h4>{monthDay(day.date)} {weekday(day)}요일</h4>
    <DemandDayExperiment context={context} day={day} source="예보" bounds={regionBounds} disabled={disabled} onLatestRun={onLatestRun}
      regional={{ region, values: regions?.[index] ?? null, onSelect: setRegion }} />
  </>;
}

function PastDays({ past: { result, note, days }, context, disabled, onLatestRun }: ViewProps & { past: Past }) {
  const { model } = context;
  const { label, unit, scaled, hourly } = quantity(model);
  const highest = useMemo(() => days.reduce((best, day) => day.high > best.high ? day : best), [days]);
  const lowest = useMemo(() => days.reduce((best, day) => day.high < best.high ? day : best), [days]);
  const [date, setDate] = useState(highest.date);
  const [retry, setRetry] = useState(0);
  const query = dayQuery(date);
  query.set("limit", "240");
  const timeline = useTimelines([timelinePath(result.id, query)], retry, 60);
  const page = timeline.pages[0];
  const loaded = useMemo(() => { const records = page && demandDay(page.items); return records ? { date, records } : null; }, [page]);
  // 다른 날짜의 기록을 읽는 동안에는 직전 날짜의 곡선을 유지한다.
  const kept = useRef<DemandDay | null>(null);
  if (loaded) kept.current = loaded;
  const day = kept.current;
  // 세로축은 모든 날짜를 포함해 정한다. 날짜를 옮겨도 곡선의 높이를 서로 비교할 수 있다.
  const bounds = useMemo(() => [Math.min(...days.map(item => item.low)), Math.max(...days.map(item => item.high))] as const, [days]);
  const at = days.findIndex(item => item.date === date);
  const strip = useMemo<EChartsCoreOption>(() => ({
    animation: false, grid: { ...PLOT, top: 6, bottom: 22 }, tooltip: { show: false },
    xAxis: { type: "category", data: days.map(item => item.date), axisTick: { show: false },
      axisLabel: { interval: (_: number, value: string) => value.endsWith("-01"), formatter: (value: string) => Number(value.slice(5, 7)) + "월" } },
    yAxis: { type: "value", ...sharedAxis([days.map((item, index) => [index, scaled(item.high)])]), axisLine: { show: false }, axisLabel: { hideOverlap: true, fontSize: 11 } },
    series: [{ type: "scatter", silent: true, symbolSize: 6, itemStyle: { color: CHART_COLORS.positive, opacity: .7 }, data: days.map(item => scaled(item.high)) }],
  }), [days]);
  return <>
    <div className="day-comparison-heading">
      <div><h3>{date.slice(0, 4)}년 {monthDay(date)} {day?.date === date && weekday(day) + "요일"} {label}</h3>
        <p>{note}</p></div>
      <div className="day-events" role="group" aria-label="대표 날짜">
        {[{ title: "연중 최대", day: highest }, { title: "연중 최소", day: lowest }].map(item => <button key={item.title} type="button" className="secondary"
          aria-pressed={item.day.date === date} onClick={() => setDate(item.day.date)}>{item.title} · {monthDay(item.day.date)}</button>)}</div>
    </div>
    {timeline.error && <p role="alert">기록 조회 실패 · {timeline.error}{" "}
      <button type="button" className="ghost" onClick={() => setRetry(value => value + 1)}>다시 조회</button></p>}
    {day ? <DemandDayExperiment context={context} day={day} source="기록" bounds={bounds}
      adjustable={result.model_revision_id === model.id} disabled={disabled} onLatestRun={onLatestRun} />
      : <p role="status" className="muted demand-loading">기록 조회 중</p>}
    <ScoreStrip title={"날짜별 최대 " + label + " 예측"} step="날짜" target="날짜" option={strip} index={at} count={days.length} position={(at + .5) / days.length}
      nearest={ratio => Math.min(days.length - 1, Math.floor(ratio * days.length))} label={index => monthDay(days[index].date) + " · " + hourly(days[index].high) + unit}
      onSelect={index => setDate(days[index].date)} />
  </>;
}
