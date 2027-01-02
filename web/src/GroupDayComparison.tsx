/** 그룹(계정 등)의 평소 하루와 점수가 높은 날의 실제 기록을 비교하고, 고른 날을 실험 입력으로 넘긴다. */
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, ChevronLeft, ChevronRight } from "lucide-react";
import type { EChartsCoreOption } from "echarts";
import "./observation-day-comparison.css";
import { CHART_COLORS, DataChart } from "./DataChart";
import { formatError, request } from "./api";
import { featureLabel, featureUnit, formatFeatureValue, groupFeatures, modelFeatureContext } from "./feature-presentation";
import { countRatio, differingFeatures, groupDays, sharedAxis, typicalObservation, type GroupObservation } from "./observation-days";
import { analysisReader, completedScores } from "./playground-analyses";
import { scoredObservationInput, scoringReferenceFor, type ObservationExperiment } from "./playground-input-contract";
import { PLOT, PlotPointer } from "./PlotPointer";
import type { ContextGroup } from "./ScoringContextList";
import type { ModelRevision, ScoringObservations, ScoringResult, ScoringTimeline } from "./types";

type RankedGroup = { value: string; date: string; score: number };
type Comparison = { result: ScoringResult; groups: RankedGroup[]; first: ScoringTimeline };

const GROUP_LIMIT = 8;
/** 평소 하루를 정할 수 있는 최소 기록 일수. */
const MINIMUM_DAYS = 10;
const INTEREST_LIMIT = 6;
const DAY_MS = 86_400_000;
const dayLabel = (date: string) => Number(date.slice(5, 7)) + "월 " + Number(date.slice(8)) + "일";
const resultPath = (id: string) => "/api/ml/scoring/results/" + encodeURIComponent(id);
const groupPath = (id: string, group: string) =>
  resultPath(id) + "/timeline?" + new URLSearchParams({ group_value: group, limit: "500" });

/** 그룹별 하루 기록으로 계산한 분석을 찾는다. 없으면 null. */
async function loadComparison(model: ModelRevision, signal: AbortSignal, onFound: () => void): Promise<Comparison | null> {
  const { read, readExisting } = analysisReader(signal);
  for (const { resultId } of await completedScores(model, read)) {
    const result = await readExisting<ScoringResult>(resultPath(resultId));
    if (!result || result.model_revision_id !== model.id || result.score_summary.observation_time_kind !== "calendar_date" ||
        !result.score_summary.observation_group_column) continue;
    onFound();
    const counts = await read<{ items: ContextGroup[] }>(resultPath(resultId) + "/groups?limit=100");
    const recorded = new Set(counts.items.filter(item => item.count >= MINIMUM_DAYS).map(item => item.value));
    const top = await read<ScoringObservations>(resultPath(resultId) + "/observations?limit=100");
    const groups: RankedGroup[] = [];
    for (const row of top.items) {
      const value = row.observation_group;
      if (value && row.observed_at && recorded.has(value) && typeof row.anomaly_score === "number" &&
          !groups.some(group => group.value === value)) groups.push({ value, date: row.observed_at, score: row.anomaly_score });
    }
    if (!groups.length) continue;
    const first = await read<ScoringTimeline>(groupPath(resultId, groups[0].value));
    if (groupDays(first)) return { result, groups: groups.slice(0, GROUP_LIMIT), first };
  }
  return null;
}

export function GroupDayComparison({ model, disabled, onSelectInput }: {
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
  return loaded.comparison ? <GroupComparison key={loaded.comparison.result.id} model={model} comparison={loaded.comparison}
    disabled={disabled} onSelectInput={onSelectInput} /> : null;
}

function GroupComparison({ model, comparison, disabled, onSelectInput }: {
  model: ModelRevision; comparison: Comparison; disabled: boolean; onSelectInput: (input: ObservationExperiment) => void;
}) {
  const { result, groups } = comparison;
  const label = result.score_summary.observation_group_label ?? result.score_summary.observation_group_column;
  const [group, setGroup] = useState(groups[0]);
  const [pages, setPages] = useState<Record<string, ScoringTimeline>>({ [groups[0].value]: comparison.first });
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const endRef = useRef<HTMLDivElement>(null);
  const page = pages[group.value];
  useEffect(() => {
    if (page) return;
    const abort = new AbortController();
    setError("");
    void request<ScoringTimeline>(groupPath(result.id, group.value), { signal: abort.signal })
      .then(next => setPages(previous => ({ ...previous, [group.value]: next })))
      .catch(cause => { if (!abort.signal.aborted) setError(formatError(cause)); });
    return () => abort.abort();
  }, [group.value, retry]);
  const days = useMemo(() => page ? groupDays(page) : null, [page]);

  function apply(observation: GroupObservation, interests: string[]) {
    const input = scoredObservationInput(model, scoringReferenceFor(result), observation);
    if (!input) return;
    onSelectInput(interests.length ? { ...input, interests } : input);
    requestAnimationFrame(() => endRef.current?.scrollIntoView({ block: "start",
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }));
  }

  return <section className="day-comparison" aria-label="하루 기록 비교">
    <h3>하루 기록 비교</h3>
    <div className="group-comparison">
      <div className="group-list" role="group" aria-label={"점수가 높은 " + label}>
        <span>점수가 높은 {label}</span>
        <div>{groups.map(item => <button key={item.value} type="button" className="ghost" aria-pressed={item === group} onClick={() => setGroup(item)}>
          <strong>{item.value}</strong><small>{dayLabel(item.date)} · {item.score.toFixed(3)}</small></button>)}</div>
      </div>
      <div className="group-days">
        {error && <p role="alert">기록 조회 실패 · {error}{" "}
          <button type="button" className="ghost" onClick={() => setRetry(value => value + 1)}>다시 조회</button></p>}
        {page && !days && <p className="muted">하루에 여러 관측이 기록되어 하루 단위로 비교할 수 없음</p>}
        {page && days && <GroupDays key={group.value} model={model} page={page} days={days} initialDate={group.date}
          disabled={disabled} onApply={apply} />}
      </div>
    </div>
    <div ref={endRef} className="day-comparison-end" />
  </section>;
}

function GroupDays({ model, page, days, initialDate, disabled, onApply }: {
  model: ModelRevision; page: ScoringTimeline; days: GroupObservation[]; initialDate: string;
  disabled: boolean; onApply: (observation: GroupObservation, interests: string[]) => void;
}) {
  const presentation = modelFeatureContext(model);
  const usual = useMemo(() => typicalObservation(days, model.features), [days, model]);
  const [index, setIndex] = useState(() => Math.max(0, days.findIndex(day => day.observed_at === initialDate)));
  const [hovered, setHovered] = useState<number | null>(null);
  const selected = days[index], pointed = days[hovered ?? index];
  const first = Date.parse(page.range_start ?? days[0].observed_at), last = Date.parse(page.range_end ?? days[days.length - 1].observed_at);
  // 양 끝 날짜의 점이 잘리지 않게 반나절씩 넓힌다.
  const low = first - DAY_MS / 2, span = last - first + DAY_MS;
  const position = (day: GroupObservation) => (Date.parse(day.observed_at) - low) / span;
  const nearest = (ratio: number) => days.reduce((best, day, at) =>
    Math.abs(position(day) - ratio) < Math.abs(position(days[best]) - ratio) ? at : best, 0);

  // 이 그룹이 한 번이라도 기록한 특성을 모두 유지해 날짜를 옮겨도 행의 위치가 바뀌지 않는다.
  const { totals, sections, max } = useMemo(() => {
    const peak = Object.fromEntries(model.features.map(name => [name, Math.max(0, ...days.map(day => Number(day.features[name] ?? 0)))]));
    const grouped = groupFeatures(peak, presentation).map(item => ({ title: item.title, names: item.entries.map(([name]) => name) }));
    // 단위가 섞인 묶음은 막대 길이로 비교할 수 없어 숫자로만 표시한다.
    const mixed = (names: string[]) => new Set(names.map(name => featureUnit(name, presentation))).size > 1;
    const sections = grouped.filter(item => !mixed(item.names))
      .map(item => ({ ...item, names: item.names.filter(name => peak[name]! > 0).sort((a, b) => peak[b]! - peak[a]!) }))
      .filter(item => item.names.length).sort((a, b) => peak[b.names[0]]! - peak[a.names[0]]!);
    return { totals: grouped.filter(item => mixed(item.names)).flatMap(item => item.names), sections,
      max: Math.max(0, ...sections.flatMap(item => item.names.map(name => peak[name]!))) };
  }, [days, model]);

  const strip = useMemo<EChartsCoreOption>(() => ({
    useUTC: true, animation: false, grid: { ...PLOT, top: 6, bottom: 22 }, tooltip: { show: false },
    xAxis: { type: "time", min: low, max: low + span, minInterval: 28 * DAY_MS, splitLine: { show: false }, axisTick: { show: false },
      axisLabel: { hideOverlap: true, formatter: (value: number) => new Date(value).getUTCMonth() + 1 + "월" } },
    yAxis: { type: "value", ...sharedAxis([days.map(day => [0, day.anomaly_score ?? null])]), axisLine: { show: false }, axisLabel: { hideOverlap: true, fontSize: 11 } },
    series: [{ type: "scatter", silent: true, symbolSize: 7, data: days.map(day => ({
      value: [Date.parse(day.observed_at), day.anomaly_score],
      itemStyle: { color: day === usual ? CHART_COLORS.positive : day.observed_at === initialDate ? CHART_COLORS.negative : CHART_COLORS.label,
        opacity: day === usual || day.observed_at === initialDate ? 1 : .55 },
    })) }],
  }), [days, usual, initialDate, low, span]);

  const columns = [{ tone: "usual", title: "평소 · " + dayLabel(usual.observed_at), day: usual },
    { tone: "event", title: dayLabel(selected.observed_at), day: selected }];
  const text = (day: GroupObservation, name: string) => {
    const value = day.features[name];
    return typeof value === "number" ? formatFeatureValue(name, value, 4, presentation) : "결측";
  };
  return <>
    <div className="day-strip group-strip">
      <div className="day-strip-heading"><span>날짜별 이상 점수</span>
        <div><button type="button" className="ghost" aria-label="이전 날짜" disabled={index <= 0} onClick={() => setIndex(index - 1)}><ChevronLeft size={16} aria-hidden="true" /></button>
          <strong>{dayLabel(pointed.observed_at)} · {pointed.anomaly_score?.toFixed(3) ?? "—"}</strong>
          <button type="button" className="ghost" aria-label="다음 날짜" disabled={index >= days.length - 1} onClick={() => setIndex(index + 1)}><ChevronRight size={16} aria-hidden="true" /></button></div>
      </div>
      <div className="day-strip-plot"><DataChart option={strip} ariaLabel="날짜별 이상 점수" />
        <PlotPointer label="날짜 선택" onMove={ratio => setIndex(nearest(ratio))} onHover={ratio => setHovered(ratio === null ? null : nearest(ratio))}>
          <i className="day-strip-selected" style={{ left: position(selected) * 100 + "%" }} />
        </PlotPointer></div>
    </div>
    <div className="day-counts">
      <div className="day-counts-head"><span />
        {columns.map(column => <div key={column.tone} className={"day-panel-" + column.tone}>
          <h4>{column.title}</h4>
          <dl><div><dt>이상 점수</dt><dd>{column.day.anomaly_score?.toFixed(3) ?? "—"}</dd></div>
            {totals.map(name => <div key={name}><dt>{featureLabel(name, presentation)}</dt><dd>{text(column.day, name)}</dd></div>)}</dl>
        </div>)}
      </div>
      {sections.map(section => <div className="day-count-section" key={section.title} role="group" aria-label={section.title}>
        <h5>{section.title}</h5>
        {section.names.map(name => <div className="day-count-row" key={name}>
          <span>{featureLabel(name, presentation)}</span>
          {columns.map(column => {
            const value = Number(column.day.features[name] ?? 0);
            return <div key={column.tone} className={"day-count day-count-" + column.tone} data-empty={!value || undefined}>
              <div><i style={{ width: countRatio(value, max) * 100 + "%" }} /></div><strong>{text(column.day, name)}</strong></div>;
          })}
        </div>)}
      </div>)}
      <div className="day-counts-actions"><small>막대 길이는 로그 눈금</small>
        {columns.map(column => <button key={column.tone} type="button" className="secondary" disabled={disabled} 
          onClick={() => onApply(column.day, differingFeatures(usual, selected, model.features, INTEREST_LIMIT))}>
          이 날 값으로 실험 <ArrowRight size={14} aria-hidden="true" /></button>)}</div>
    </div>
  </>;
}
