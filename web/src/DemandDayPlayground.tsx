/** 일기예보로 계산한 앞으로의 시간별 수요와, 실제 수요가 기록된 지난 날짜의 예측을 하루씩 살펴보는 화면. */
import { useMemo, useRef, useState } from "react";
import type { EChartsCoreOption } from "echarts";
import "./demand-day.css";
import { request } from "./api";
import { useTimelines } from "./ComparisonParts";
import { CHART_COLORS, DataChart } from "./DataChart";
import { demandDay, demandDays, HOURS, predictsDemandDay, type DemandDay } from "./demand-day";
import { DemandDayExperiment, quantity } from "./DemandDayExperiment";
import type { DirectScoringContext } from "./direct-scoring";
import { formatRecordedAt, modelVersionLabel } from "./display-format";
import { servesModel } from "./ModelApiUsage";
import { dailyQuery, dateOf, dayQuery, sharedAxis } from "./observation-days";
import { analysisReader, completedScores, timelinePath } from "./playground-analyses";
import { PLOT, PlotPointer } from "./PlotPointer";
import type { RecordFinder, RecordViewProps } from "./RecordPlayground";
import { ScoreStrip } from "./ScoreStrip";
import type { ModelRevision, ScoringResult, ScoringTimeline, ServingEndpoint } from "./types";

type Outlook = { result: ScoringResult; days: DemandDay[] };
type PastDay = { date: string; high: number; low: number };
type Past = { model: ModelRevision; result: ScoringResult; days: PastDay[] };
type Found = { outlook: Outlook | null; past: Past | null; pastEndpoint: ServingEndpoint | null };
type Reader = ReturnType<typeof analysisReader>;
const MAX_HOURS = "500";
const WEEKDAYS = ["월", "화", "수", "목", "금", "토", "일"];

const monthDay = (date: string) => Number(date.slice(5, 7)) + "월 " + Number(date.slice(8)) + "일";
const weekday = (day: DemandDay) => WEEKDAYS[day.records[0].features.weekday];
// -0.4°C를 "-0"으로 표시하지 않는다.
const degrees = (value: number) => String(Math.round(value) || 0);
const values = (day: DemandDay) => day.records.map(record => record.predicted);

/** 이 모델의 분석에서 앞으로의 날짜를 계산한 전망과 지난 기록을 찾는다. 계산한 시점보다 뒤의 날짜로만 이루어진 분석이 전망이다. */
async function loadAnalyses(model: ModelRevision, { read, readExisting }: Reader, onFound: () => void) {
  let outlook: Outlook | null = null, past: Past | null = null;
  for (const { resultId, labeled } of await completedScores(model, read)) {
    // 전망은 매일 쌓인다. 최근 전망을 찾은 뒤에는 실제값이 있는 분석만 읽는다.
    if (labeled ? past : outlook) continue;
    const result = await readExisting<ScoringResult>("/api/ml/scoring/results/" + encodeURIComponent(resultId));
    if (!result || result.model_revision_id !== model.id || result.score_summary.observation_time_kind === "calendar_date") continue;
    const range = await read<ScoringTimeline>(timelinePath(result.id, new URLSearchParams({ limit: "2" })));
    if (!range.range_start || !range.range_end) continue;
    if (!labeled && Date.parse(range.range_start) > Date.parse(result.created_at)) {
      onFound();
      const days = demandDays(await read<ScoringTimeline>(timelinePath(result.id, new URLSearchParams({ limit: MAX_HOURS }))));
      if (days.length) outlook = { result, days };
    } else if (!past) {
      onFound();
      const daily = await read<ScoringTimeline>(timelinePath(result.id, dailyQuery(range.range_start, range.range_end)));
      const days = daily.items.filter(item => item.count === HOURS).map(item => ({ date: dateOf(item.start), high: item.score_max, low: item.score_min }));
      if (days.length) past = { model, result, days };
    }
  }
  return { outlook, past };
}

export const findDemandDays: RecordFinder = async (model, signal, onFound) => {
  if (!predictsDemandDay(model)) return null;
  const reader = analysisReader(signal);
  const own = await loadAnalyses(model, reader, onFound);
  const endpoints = (id: string) => request<ServingEndpoint[]>("/api/serving/endpoints?model_revision_id=" + encodeURIComponent(id), { signal });
  const learned = learnedUntil(model);
  // 이미 학습한 기록은 예측과 비교할 수 없다. 같은 추론 서비스의 직전 버전이 학습하지 않은 기록으로 남긴 분석을 쓴다.
  let past = own.past && learned && learned >= own.past.days[0].date ? null : own.past, pastEndpoint: ServingEndpoint | null = null;
  if (!past) {
    const previousId = (await endpoints(model.id)).find(item => item.active_model_revision_id === model.id)?.previous_model_revision_id;
    const previous = previousId ? await reader.readExisting<ModelRevision>("/api/ml/models/" + encodeURIComponent(previousId)) : null;
    if (previous && predictsDemandDay(previous)) {
      past = (await loadAnalyses(previous, reader, onFound)).past;
      pastEndpoint = past ? (await endpoints(previous.id)).find(item => servesModel(item, previous.id)) ?? null : null;
    }
  }
  if (!own.outlook && !past) return null;
  const found: Found = { outlook: own.outlook, past, pastEndpoint };
  return props => <DemandDayPlayground key={model.id} found={found} {...props} />;
};

function DemandDayPlayground({ found: { outlook, past, pastEndpoint }, context, disabled, onLatestRun }: RecordViewProps & { found: Found }) {
  const [view, setView] = useState<"outlook" | "past">(outlook ? "outlook" : "past");
  const own = past?.model.id === context.model.id;
  const pastContext: DirectScoringContext = past && !own ? { ...context, model: past.model, endpoint: pastEndpoint } : context;
  const years = past ? [...new Set([past.days[0], past.days[past.days.length - 1]].map(day => day.date.slice(0, 4)))].join("~") : "";
  return <section className="day-comparison demand-day" aria-label={context.model.runtime.regression!.target.label + " 예측"}>
    {outlook && past && <div className="day-events" role="group" aria-label="기간">
      <button type="button" className="secondary" aria-pressed={view === "outlook"} onClick={() => setView("outlook")}>{outlook.days.length}일 전망</button>
      <button type="button" className="secondary" aria-pressed={view === "past"} onClick={() => setView("past")}>{years}년 기록</button>
    </div>}
    {view === "outlook" && outlook && <OutlookDays outlook={outlook} context={context} disabled={disabled} onLatestRun={onLatestRun} />}
    {view === "past" && past && <PastDays past={past} context={pastContext} disabled={disabled} onLatestRun={own ? onLatestRun : undefined} />}
  </section>;
}

function OutlookDays({ outlook: { result, days }, context, disabled, onLatestRun }: Pick<RecordViewProps, "context" | "disabled" | "onLatestRun"> & { outlook: Outlook }) {
  const { label, unit, scaled, hourly } = quantity(context.model);
  const highest = useMemo(() => days.reduce((best, day) => Math.max(...values(day)) > Math.max(...values(best)) ? day : best), [days]);
  const [date, setDate] = useState(highest.date);
  const index = Math.max(0, days.findIndex(day => day.date === date)), day = days[index];
  const bounds = useMemo(() => { const all = days.flatMap(values); return [Math.min(...all), Math.max(...all)] as const; }, [days]);
  const week = useMemo<EChartsCoreOption>(() => ({
    animation: false, grid: { ...PLOT, top: 8, bottom: 8 }, tooltip: { show: false },
    xAxis: { type: "value", min: 0, max: days.length * HOURS, interval: HOURS, axisTick: { show: false }, axisLabel: { show: false }, splitLine: { show: true } },
    yAxis: { type: "value", ...sharedAxis([bounds.map((value, at) => [at, scaled(value)])]), axisLine: { show: false }, axisTick: { show: false }, axisLabel: { fontSize: 11 } },
    series: [{ type: "line", silent: true, showSymbol: false, lineStyle: { color: CHART_COLORS.positive, width: 2 },
      data: days.flatMap((item, at) => values(item).map((value, hour) => [at * HOURS + hour + .5, scaled(value)])) }],
  }), [days]);
  const first = days[0].date, last = days[days.length - 1].date;
  const columns = { gridTemplateColumns: `repeat(${days.length},minmax(0,1fr))`, marginLeft: PLOT.left, marginRight: PLOT.right };
  return <>
    <div className="day-comparison-heading"><div>
      <h3>{monthDay(first)}~{first.slice(0, 7) === last.slice(0, 7) ? Number(last.slice(8)) + "일" : monthDay(last)} {label} 전망</h3>
      <p>일기예보 기준 · {formatRecordedAt(result.created_at)} 계산</p></div></div>
    <div className="demand-week">
      <div className="demand-week-days" role="group" aria-label="날짜 선택" style={columns}>{days.map(item => {
        const temperatures = item.records.map(record => record.features.temperature);
        return <button key={item.date} type="button" className="ghost" aria-pressed={item.date === day.date} onClick={() => setDate(item.date)}>
          <span>{Number(item.date.slice(8))}일 {weekday(item)}</span><strong>{hourly(Math.max(...values(item)))}</strong>
          <small>{degrees(Math.min(...temperatures))} / {degrees(Math.max(...temperatures))}°C</small></button>; })}</div>
      <div className="demand-plot"><DataChart option={week} ariaLabel={"시간별 " + label + " 전망"} />
        <PlotPointer label="날짜 선택" onMove={ratio => setDate(days[Math.min(days.length - 1, Math.floor(ratio * days.length))].date)}>
          <i className="demand-week-selected" style={{ left: index / days.length * 100 + "%", width: 100 / days.length + "%" }} /></PlotPointer></div>
      <p>날짜별 최대 {label}({unit})<span> · 최저 / 최고 기온</span></p>
    </div>
    <h4>{monthDay(day.date)} {weekday(day)}요일</h4>
    <DemandDayExperiment context={context} day={day} source="예보" bounds={bounds} disabled={disabled} onLatestRun={onLatestRun} />
  </>;
}

/** 모델이 학습한 마지막 날짜. 생산 기록을 볼 수 없는 계정에서는 알 수 없다. */
function learnedUntil(model: ModelRevision): string | undefined {
  const source = ("source" in model ? model.source : null) as { training?: { evaluation?: { periods?: Record<string, string[]> } } } | null | undefined;
  const periods = source?.training?.evaluation?.periods;
  return (periods?.refit ?? periods?.train)?.[1]?.slice(0, 10);
}

function PastDays({ past: { model, result, days }, context, disabled, onLatestRun }: Pick<RecordViewProps, "context" | "disabled" | "onLatestRun"> & { past: Past }) {
  const { label, unit, scaled, hourly } = quantity(model);
  const highest = useMemo(() => days.reduce((best, day) => day.high > best.high ? day : best), [days]);
  const lowest = useMemo(() => days.reduce((best, day) => day.high < best.high ? day : best), [days]);
  const learned = learnedUntil(model);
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
        <p>{result.label_column ? "실제와 예측" : "예측"} · {modelVersionLabel(model)}{learned && ` (${learned.slice(0, 4)}년 ${Number(learned.slice(5, 7))}월까지 학습)`}</p></div>
      <div className="day-events" role="group" aria-label="대표 날짜">
        {[{ title: "연중 최대", day: highest }, { title: "연중 최소", day: lowest }].map(item => <button key={item.title} type="button" className="secondary"
          aria-pressed={item.day.date === date} onClick={() => setDate(item.day.date)}>{item.title} · {monthDay(item.day.date)}</button>)}</div>
    </div>
    {timeline.error && <p role="alert">기록 조회 실패 · {timeline.error}{" "}
      <button type="button" className="ghost" onClick={() => setRetry(value => value + 1)}>다시 조회</button></p>}
    {day ? <DemandDayExperiment context={context} day={day} source="기록" bounds={bounds} disabled={disabled} onLatestRun={onLatestRun} />
      : <p role="status" className="muted demand-loading">기록 조회 중</p>}
    <ScoreStrip title={"날짜별 최대 " + label + " 예측"} step="날짜" target="날짜" option={strip} index={at} count={days.length} position={(at + .5) / days.length}
      nearest={ratio => Math.min(days.length - 1, Math.floor(ratio * days.length))} label={index => monthDay(days[index].date) + " · " + hourly(days[index].high) + unit}
      onSelect={index => setDate(days[index].date)} />
  </>;
}
