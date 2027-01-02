/** 내부 호스트의 평소 1분과 공격이 기록된 1분의 실제 연결을 비교하고, 고른 1분을 실험 입력으로 넘긴다. */
import { useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { EChartsCoreOption } from "echarts";
import { CHART_COLORS, DataChart } from "./DataChart";
import { ComparisonLoader, RecordBars, scrollToInput, useTimelines, type ComparedRecord } from "./ComparisonParts";
import { featureLabel, groupFeatures, modelFeatureContext } from "./feature-presentation";
import { clock, dateOf, differingFeatures, eventWindow, groupMinuteQueries, groupMinutes, minuteOf, sharedAxis,
  typicalObservation, type GroupObservation, type RecordedEvent } from "./observation-days";
import { analysesWithEvents, analysisReader, timelinePath } from "./playground-analyses";
import { scoredObservationInput, scoringReferenceFor, type ObservationExperiment } from "./playground-input-contract";
import { PLOT, PlotPointer } from "./PlotPointer";
import type { ModelRevision, ScoringObservations, ScoringResult, ScoringTimeline } from "./types";

type Attack = RecordedEvent & { group: string };
type Comparison = { result: ScoringResult; sourceName: string; attacks: Attack[] };

const INTEREST_LIMIT = 6;
const dayLabel = (date: string) => Number(date.slice(5, 7)) + "월 " + Number(date.slice(8)) + "일";

/** 묶음 제목("들어온 연결")과 겹치는 앞말을 뺀 항목 이름. "들어온 연결의 상대 수"는 "상대 수"로 표시한다. */
function labelWithin(label: string, section: string): string {
  const joined = ["의 ", "로 "].map(particle => section + particle).find(prefix => label.startsWith(prefix));
  const lead = section.split(" ")[0] + " ";
  return joined ? label.slice(joined.length) : label.startsWith(lead) ? label.slice(lead.length) : label;
}

/** 호스트별로 점수를 계산한 분석과, 그 기간에 공격이 기록된 호스트를 찾는다. 없으면 null. */
async function loadComparison(model: ModelRevision, signal: AbortSignal, onFound: () => void): Promise<Comparison | null> {
  const { read } = analysisReader(signal);
  for await (const { result, sourceName, source } of analysesWithEvents(model, signal, event => event.group !== null)) {
    if (!result.score_summary.observation_group_column) continue;
    const { range_start: first, range_end: last } =
      await read<ScoringTimeline>(timelinePath(result.id, new URLSearchParams({ limit: "2" })));
    if (!first || !last) continue;
    const attacks = source.events.filter((event): event is Attack => event.group !== null &&
      Date.parse(event.end) > Date.parse(first) && Date.parse(event.start) <= Date.parse(last));
    if (!attacks.length) continue;
    onFound();
    return { result, sourceName, attacks: attacks.sort((a, b) => Date.parse(b.start) - Date.parse(a.start)) };
  }
  return null;
}

export function HostMinuteComparison({ model, disabled, onSelectInput }: {
  model: ModelRevision; disabled: boolean; onSelectInput: (input: ObservationExperiment) => void;
}) {
  return <ComparisonLoader model={model} label="1분 기록 비교" load={loadComparison}>{comparison =>
    <AttackComparison key={comparison.result.id} model={model} comparison={comparison} disabled={disabled} onSelectInput={onSelectInput} />}
  </ComparisonLoader>;
}

function AttackComparison({ model, comparison, disabled, onSelectInput }: {
  model: ModelRevision; comparison: Comparison; disabled: boolean; onSelectInput: (input: ObservationExperiment) => void;
}) {
  const { result, attacks, sourceName } = comparison;
  const [attack, setAttack] = useState(attacks[0]);
  const [retry, setRetry] = useState(0);
  const endRef = useRef<HTMLDivElement>(null);
  const date = dateOf(attack.start);
  const { pages, error } = useTimelines(groupMinuteQueries(attack.group, date).map(query => timelinePath(result.id, query)), retry);
  const loaded = pages.every(page => page !== undefined);
  const minutes = useMemo(() => loaded ? groupMinutes(pages as ScoringTimeline[]) : null, [loaded, attack.group, date]);
  const dates = [...new Set(attacks.map(item => dateOf(item.start)))];

  function apply(record: ScoringObservations["items"][number], interests: string[]) {
    const input = scoredObservationInput(model, scoringReferenceFor(result), record, sourceName);
    if (!input) return;
    onSelectInput(interests.length ? { ...input, interests } : input);
    scrollToInput(endRef);
  }

  return <section className="day-comparison" aria-label="1분 기록 비교">
    <div className="day-comparison-heading"><div><h3>1분 기록 비교</h3>
      <p><strong>{attack.title}</strong> {attack.description} · {attack.group}</p></div></div>
    <div className="group-comparison">
      <div className="group-list attack-list" role="group" aria-label="기록된 공격">
        <span>기록된 공격 · 시작 시각</span>
        <div>{dates.map(day => <div key={day}><small>{dayLabel(day)}</small>
          {attacks.filter(item => dateOf(item.start) === day).map(item => <button key={item.start} type="button" className="ghost"
            aria-pressed={item === attack} onClick={() => setAttack(item)}>
            <strong>{item.title}</strong><small>{clock(minuteOf(item.start))}</small></button>)}</div>)}</div>
      </div>
      <div className="group-days">
        {error && <p role="alert">기록 조회 실패 · {error}{" "}
          <button type="button" className="ghost" onClick={() => setRetry(value => value + 1)}>다시 조회</button></p>}
        {loaded && !minutes?.length && <p className="muted">{minutes ? "이 기기의 기록 없음" : "한 분에 여러 관측이 기록되어 1분 단위로 비교할 수 없음"}</p>}
        {minutes && minutes.length > 0 && <HostMinutes key={attack.start} model={model} minutes={minutes} attack={attack}
          recorded={attacks.filter(item => item.group === attack.group && dateOf(item.start) === date)} disabled={disabled} onApply={apply} />}
      </div>
    </div>
    <div ref={endRef} className="day-comparison-end" />
  </section>;
}

function HostMinutes({ model, minutes, attack, recorded, disabled, onApply }: {
  model: ModelRevision; minutes: GroupObservation[]; attack: Attack; recorded: Attack[]; disabled: boolean;
  onApply: (record: ScoringObservations["items"][number], interests: string[]) => void;
}) {
  const presentation = modelFeatureContext(model), date = dateOf(attack.start);
  const windows = useMemo(() => recorded.map(item => ({ item, ...eventWindow(item, date)! })), [recorded.map(item => item.start).join()]);
  const attackAt = (row: GroupObservation) => {
    const minute = minuteOf(row.observed_at);
    return windows.find(window => minute >= window.start && minute < window.end)?.item;
  };
  // 평소는 공격이 기록되지 않은 시간에서만 고른다. 처음에는 공격 시간 중 점수가 가장 높은 1분을 보인다.
  const quiet = useMemo(() => minutes.filter(row => !attackAt(row) && row.label !== 1), [minutes, windows]);
  const usual = useMemo(() => quiet.length ? typicalObservation(quiet, model.features) : null, [quiet, model]);
  const [index, setIndex] = useState(() => minutes.reduce((best, row, at) => attackAt(row) === attack &&
    (best < 0 || (row.anomaly_score ?? 0) > (minutes[best].anomaly_score ?? 0)) ? at : best, -1));
  const [hovered, setHovered] = useState<number | null>(null);
  const selected = minutes[Math.max(0, index)], pointed = minutes[hovered ?? Math.max(0, index)];
  // 정시 눈금이 축에 놓이도록 표시 범위를 30분 단위로 맞춘다.
  const low = Math.floor((minuteOf(minutes[0].observed_at) - 5) / 30) * 30;
  const span = Math.ceil((minuteOf(minutes[minutes.length - 1].observed_at) + 5) / 30) * 30 - low;
  const position = (row: GroupObservation) => (minuteOf(row.observed_at) - low) / span;
  const nearest = (ratio: number) => minutes.reduce((best, row, at) =>
    Math.abs(position(row) - ratio) < Math.abs(position(minutes[best]) - ratio) ? at : best, 0);

  // 특성마다 크기가 크게 달라 막대는 이 호스트가 그날 기록한 특성별 최댓값을 기준으로 한다. 시각을 옮겨도 눈금은 바뀌지 않는다.
  const { sections, peak } = useMemo(() => {
    const peak = Object.fromEntries(model.features.map(name => [name, Math.max(0, ...minutes.map(row => Number(row.features[name] ?? 0)))]));
    return { peak, sections: groupFeatures(peak, presentation).map(item => ({ title: item.title,
      names: item.entries.map(([name]) => name).filter(name => peak[name]! > 0) })).filter(item => item.names.length) };
  }, [minutes, model]);

  const strip = useMemo<EChartsCoreOption>(() => ({
    animation: false, grid: { ...PLOT, top: 6, bottom: 22 }, tooltip: { show: false },
    xAxis: { type: "value", min: low, max: low + span, interval: 30, splitLine: { show: false }, axisTick: { show: false },
      axisLabel: { hideOverlap: true, formatter: (value: number) => value % 60 ? "" : clock(value) } },
    yAxis: { type: "value", ...sharedAxis([minutes.map(row => [0, row.anomaly_score ?? null])]), axisLine: { show: false }, axisLabel: { hideOverlap: true, fontSize: 11 } },
    series: [{ type: "scatter", silent: true, symbolSize: 5, data: minutes.map(row => {
      const during = attackAt(row);
      return { value: [minuteOf(row.observed_at), row.anomaly_score], itemStyle: {
        color: during ? CHART_COLORS.negative : row === usual ? CHART_COLORS.positive : CHART_COLORS.label, opacity: during || row === usual ? 1 : .45 } };
    }), markArea: { silent: true, itemStyle: { color: CHART_COLORS.negative },
      data: windows.map(window => [{ xAxis: window.start, itemStyle: { opacity: window.item === attack ? .16 : .06 } }, { xAxis: window.end }]) } }],
  }), [minutes, windows, usual, attack, low, span]);

  const time = (row: GroupObservation) => clock(minuteOf(row.observed_at));
  const columns: ComparedRecord[] = [
    ...(usual ? [{ tone: "usual" as const, title: "평소 · " + time(usual), record: usual }] : []),
    { tone: "event", title: (attackAt(selected)?.title ?? "기록된 공격 없음") + " · " + time(selected), record: selected }];
  const different = usual ? differingFeatures(usual, selected, model.features, INTEREST_LIMIT, true) : [];
  const move = (next: number) => setIndex(Math.min(minutes.length - 1, Math.max(0, next)));
  return <>
    <div className="day-strip group-strip">
      <div className="day-strip-heading"><span>1분마다의 이상 점수 · UTC</span>
        <div><button type="button" className="ghost" aria-label="이전 1분" disabled={index <= 0} onClick={() => move(index - 1)}><ChevronLeft size={16} aria-hidden="true" /></button>
          <strong>{time(pointed)} · {pointed.anomaly_score?.toFixed(3) ?? "—"}</strong>
          <button type="button" className="ghost" aria-label="다음 1분" disabled={index >= minutes.length - 1} onClick={() => move(index + 1)}><ChevronRight size={16} aria-hidden="true" /></button></div>
      </div>
      <div className="day-strip-plot"><DataChart option={strip} ariaLabel="1분마다의 이상 점수" />
        <PlotPointer label="시각 선택" onMove={ratio => setIndex(nearest(ratio))} onHover={ratio => setHovered(ratio === null ? null : nearest(ratio))}>
          <i className="day-strip-selected" style={{ left: position(selected) * 100 + "%" }} />
        </PlotPointer></div>
    </div>
    <RecordBars columns={columns} sections={sections} scale={name => peak[name]!} different={different}
      label={(name, section) => labelWithin(featureLabel(name, presentation), section)} note="막대 길이는 항목별 로그 눈금" presentation={presentation}
      action="이 1분 값으로 실험" disabled={disabled}
      onApply={record => onApply(record, different.slice(0, INTEREST_LIMIT))} />
  </>;
}
