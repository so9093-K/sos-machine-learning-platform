/** 그룹(계정 등)의 평소 하루와 고른 날의 실제 기록을 나란히 놓고, 고른 날의 값을 고치며 실험한다. */
import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { EChartsCoreOption } from "echarts";
import { scrollToInput } from "./ComparisonParts";
import { CHART_COLORS, DataChart } from "./DataChart";
import { formatError, request } from "./api";
import { featureUnit, groupFeatures, modelFeatureContext } from "./feature-presentation";
import { differingFeatures, groupDays, sharedAxis, typicalObservation, type GroupObservation } from "./observation-days";
import { analysisReader, completedScores } from "./playground-analyses";
import { recordInput } from "./playground-input-contract";
import { PLOT, PlotPointer } from "./PlotPointer";
import { RecordExperiment } from "./RecordExperiment";
import { linkedTotals } from "./record-experiment";
import type { RecordFinder, RecordViewProps } from "./RecordPlayground";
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

export const findGroupDays: RecordFinder = async (model, signal, onFound) => {
  const comparison = await loadComparison(model, signal, onFound);
  return comparison && (props => <GroupComparison key={comparison.result.id} comparison={comparison} {...props} />);
};

function GroupComparison({ comparison, context, disabled, onOpenInput }: RecordViewProps & { comparison: Comparison }) {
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

  function open(observation: ScoringObservations["items"][number], edited: Record<string, number | null> | null, interests: string[]) {
    const input = recordInput(context.model, result, observation, undefined, edited);
    if (!input) return;
    onOpenInput(interests.length ? { ...input, interests } : input);
    scrollToInput(endRef);
  }

  return <section className="day-comparison" aria-label="하루 기록 실험">
    <h3>하루 기록 실험</h3>
    <div className="group-comparison">
      <div className="group-list" role="group" aria-label={"이상 점수 상위 " + label}>
        <span>이상 점수 상위 {label}</span>
        <div>{groups.map(item => <button key={item.value} type="button" className="ghost" aria-pressed={item === group} onClick={() => setGroup(item)}>
          <strong>{item.value}</strong><small>{dayLabel(item.date)} · {item.score.toFixed(3)}</small></button>)}</div>
      </div>
      <div className="group-days">
        {error && <p role="alert">기록 조회 실패 · {error}{" "}
          <button type="button" className="ghost" onClick={() => setRetry(value => value + 1)}>다시 조회</button></p>}
        {page && !days && <p className="muted">하루 단위 비교 불가 · 하루에 여러 관측</p>}
        {page && days && <GroupDays key={group.value} context={context} page={page} days={days} initialDate={group.date}
          disabled={disabled} onOpen={open} />}
      </div>
    </div>
    <div ref={endRef} className="day-comparison-end" />
  </section>;
}

function GroupDays({ context, page, days, initialDate, disabled, onOpen }: {
  context: RecordViewProps["context"]; page: ScoringTimeline; days: GroupObservation[]; initialDate: string; disabled: boolean;
  onOpen: (observation: ScoringObservations["items"][number], edited: Record<string, number | null> | null, interests: string[]) => void;
}) {
  const { model } = context;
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
  const { totals, links, sections, max } = useMemo(() => {
    const peak = Object.fromEntries(model.features.map(name => [name, Math.max(0, ...days.map(day => Number(day.features[name] ?? 0)))]));
    const grouped = groupFeatures(peak, presentation).map(item => ({ title: item.title, names: item.entries.map(([name]) => name) }));
    // 단위가 섞인 묶음은 막대 길이로 비교할 수 없어 숫자로만 표시한다.
    const mixed = (names: string[]) => new Set(names.map(name => featureUnit(name, presentation))).size > 1;
    const sections = grouped.filter(item => !mixed(item.names))
      .map(item => ({ ...item, names: item.names.filter(name => peak[name]! > 0).sort((a, b) => peak[b]! - peak[a]!) }))
      .filter(item => item.names.length).sort((a, b) => peak[b.names[0]]! - peak[a.names[0]]!);
    const totals = grouped.filter(item => mixed(item.names)).flatMap(item => item.names);
    return { totals, links: linkedTotals(days.map(day => day.features), totals, model.features.filter(name => !totals.includes(name))), sections,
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

  const different = differingFeatures(usual, selected, sections.flatMap(item => item.names), INTEREST_LIMIT, true);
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
    <RecordExperiment key={selected.row_index} context={context} usual={{ title: "평소 · " + dayLabel(usual.observed_at), record: usual }} record={{ title: dayLabel(selected.observed_at), record: selected }}
      totals={totals} links={links} sections={sections} scale={() => ({ min: 0, max, log: true })} different={different} note="막대 길이 · 로그 눈금" presentation={presentation}
      disabled={disabled} onOpenInput={(record, edited) => onOpen(record, edited, differingFeatures(usual, selected, model.features, INTEREST_LIMIT))} />
  </>;
}
