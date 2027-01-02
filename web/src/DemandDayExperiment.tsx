/** 하루 24시간의 예측 곡선에서 기온과 요일 구분을 바꾸며 곡선과 예측 설명의 변화를 보는 실험. */
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { RotateCcw } from "lucide-react";
import type { EChartsCoreOption } from "echarts";
import { ApiError, formatError, request } from "./api";
import { CHART_COLORS, DataChart } from "./DataChart";
import { changedDay, DAY_KINDS, dayKind, HOURS, hourResults, peakHour, total, type DayKind, type DemandDay, type HourResult } from "./demand-day";
import type { DirectScoringContext } from "./direct-scoring";
import { servesModel } from "./ModelApiUsage";
import { sharedAxis } from "./observation-days";
import type { LatestPlaygroundRun } from "./playground-input-contract";
import { PLOT, PlotPointer } from "./PlotPointer";
import type { ModelRevision, Prediction } from "./types";

const SETTLE_MS = 80;
const SHIFT_LIMIT = 10;
const signed = (value: number, text: string) => (value < 0 ? "\u2212" : "+") + text;

/** 예측 대상의 표시 단위. 한 시간 전력량은 1,000MWh를 1GWh로 읽고, 다른 단위는 기록한 그대로 표시한다. */
export function quantity(model: ModelRevision) {
  const { target } = model.runtime.regression!, gwh = target.unit === "MWh";
  const scaled = (value: number) => gwh ? value / 1000 : value;
  return { label: target.label, unit: gwh ? "GWh" : target.unit, scaled,
    hourly: (value: number) => scaled(value).toLocaleString("ko-KR", { minimumFractionDigits: 1, maximumFractionDigits: 1 }),
    daily: (value: number) => Math.round(scaled(value)).toLocaleString("ko-KR") };
}

/** 하루 24시간을 한 번의 요청으로 계산한다. 새 결과가 오기 전에는 마지막 결과를 유지한다. */
function useDayPrediction({ model, endpoint, canInfer, onRecheckEndpoint }: DirectScoringContext, inputs: Record<string, number>[]) {
  const results = useRef(new Map<string, HourResult[]>());
  const [, setVersion] = useState(0);
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
  const live = canInfer && servesModel(endpoint, model.id);
  const key = model.id + JSON.stringify(inputs);
  useEffect(() => {
    if (!live || !endpoint || results.current.has(key)) return;
    const abort = new AbortController();
    const timer = window.setTimeout(() => void request<Prediction>("/api/serving/endpoints/" + encodeURIComponent(endpoint.id) + "/predict", {
      method: "POST", headers: { "Content-Type": "application/json" }, signal: abort.signal,
      body: JSON.stringify({ expected_model_revision_id: model.id, inputs, include_contributions: true }),
    }).then(response => {
      if (abort.signal.aborted) return;
      if (response.model_revision_id !== model.id || response.outputs.length !== inputs.length) throw new Error("선택한 모델과 계산 결과가 일치하지 않습니다.");
      results.current.set(key, hourResults(response));
      setFailure(null); setVersion(value => value + 1);
    }).catch(cause => {
      if (abort.signal.aborted) return;
      if (cause instanceof ApiError && ["SOS-SERVING-NOT-READY", "SOS-SERVING-UNAVAILABLE"].includes(cause.code ?? "")) onRecheckEndpoint();
      setFailure({ key, message: formatError(cause) });
    }), SETTLE_MS);
    return () => { window.clearTimeout(timer); abort.abort(); };
  }, [key, live, endpoint?.id]);
  return { live, current: results.current.get(key) ?? null, error: failure?.key === key ? failure.message : "" };
}

const CURVE_HOURS = { type: "value", min: 0, max: HOURS, interval: 6, axisTick: { show: false }, splitLine: { show: true },
  axisLabel: { formatter: (value: number) => String(value).padStart(2, "0"), showMinLabel: true, showMaxLabel: true } };
// 수치 축은 막대 폭만큼 양 끝을 넓혀 위 곡선과 시각이 어긋난다. 24칸의 범주 축으로 같은 위치를 유지한다.
const BAR_HOURS = { type: "category", data: Array.from({ length: HOURS }, (_, hour) => hour), axisTick: { show: false }, axisLabel: { show: false },
  axisLine: { onZero: true }, splitLine: { show: true, interval: (hour: number) => hour % 6 === 0 } };
// 테마 색은 화면이 그려진 뒤에 읽을 수 있다.
const groupColors = () => [CHART_COLORS.threshold, CHART_COLORS.third, CHART_COLORS.positive, CHART_COLORS.negative];

type Change = { date: string; shift: number; kind: DayKind | null; hour: number | null };

/** source는 바꾸기 전 입력의 출처, bounds는 함께 비교할 모든 날짜의 최소·최대 예측값이다. */
export function DemandDayExperiment({ context, day, source, bounds, disabled, onLatestRun }: {
  context: DirectScoringContext; day: DemandDay; source: "예보" | "기록"; bounds: readonly [number, number];
  disabled: boolean; onLatestRun?: (run: LatestPlaygroundRun) => void;
}) {
  const { model } = context, { records } = day;
  const { contribution_groups: groups } = model.runtime.regression!;
  const { label, unit, scaled, hourly, daily } = quantity(model);
  // 날짜를 옮기면 바꾼 조건을 이어 쓰지 않는다.
  const [change, setChange] = useState<Change | null>(null);
  const own: Change = change?.date === day.date ? change : { date: day.date, shift: 0, kind: null, hour: null };
  const update = (next: Partial<Change>) => setChange({ ...own, ...next });
  const recordedKind = dayKind(records[0].features), kind = own.kind ?? recordedKind, { shift } = own;
  const changed = shift !== 0 || kind !== recordedKind;
  const inputs = useMemo(() => changedDay(records, shift, kind), [records, shift, kind]);
  const scoring = useDayPrediction(context, inputs);
  const shown = useRef<{ records: typeof records; values: HourResult[] } | null>(null);
  if (scoring.current) shown.current = { records, values: scoring.current };
  const latest = shown.current?.records === records ? shown.current.values : null;

  const actual = records.map(record => record.actual), observed = actual.some(value => value !== null);
  const recorded = records.map(record => record.predicted);
  const altered = changed && latest ? latest.map(item => item.value) : null;
  const explained = latest?.every(item => item.explanation) ? latest.map(item => item.explanation!) : null;
  const hour = own.hour ?? peakHour(recorded);
  useEffect(() => {
    if (scoring.current) onLatestRun?.({ modelRevisionId: model.id, features: inputs[hour], score: scoring.current[hour].value });
  }, [scoring.current, hour]);

  const axis = sharedAxis([[...bounds, ...altered ?? [], ...actual.flatMap(value => value ?? [])].map((value, index) => [index, scaled(value)])])!;
  const curve = useMemo<EChartsCoreOption>(() => {
    const line = (values: (number | null)[], color: string, width: number, opacity: number, type = "solid") => ({
      type: "line", silent: true, showSymbol: false, data: values.map((value, at) => [at + .5, value === null ? null : scaled(value)]),
      lineStyle: { color, width, opacity, type } });
    return { animation: false, grid: { ...PLOT, top: 10, bottom: 24 }, tooltip: { show: false }, xAxis: CURVE_HOURS,
      yAxis: { type: "value", ...axis, axisLine: { show: false }, axisTick: { show: false }, axisLabel: { fontSize: 11 } },
      series: [line(actual, CHART_COLORS.label, 2, altered ? .55 : 1, "dashed"), line(recorded, CHART_COLORS.positive, 2, altered ? .55 : 1),
        ...(altered ? [line(altered, CHART_COLORS.negative, 2.5, 1)] : [])] };
  }, [records, latest, changed, axis.min, axis.max]);
  const explanation = useMemo<EChartsCoreOption | null>(() => {
    if (!explained) return null;
    // 기여도가 작은 날에도 눈금이 지나치게 커지지 않게 수요 변동 폭의 일부를 항상 포함한다.
    const room = (bounds[1] - bounds[0]) / 5;
    const sums = explained.flatMap(({ groups }) => [total(groups.map(item => Math.max(0, item.contribution))), total(groups.map(item => Math.min(0, item.contribution)))]);
    const range = sharedAxis([[-room, room, ...sums].map((value, index) => [index, scaled(value)])])!;
    return { animation: false, grid: { ...PLOT, top: 6, bottom: 6 }, tooltip: { show: false }, xAxis: BAR_HOURS,
      yAxis: { type: "value", ...range, axisLine: { show: false }, axisTick: { show: false }, axisLabel: { fontSize: 11 } },
      series: groups.map((group, index) => ({ type: "bar", silent: true, stack: "groups", barWidth: "58%", itemStyle: { color: groupColors()[index] },
        data: explained.map(item => scaled(item.groups[index].contribution)) })) };
  }, [latest, bounds[0], bounds[1]]);

  const temperatures = records.map(record => record.features.temperature);
  const warmest = Math.max(...temperatures) + shift, coldest = Math.min(...temperatures) + shift;
  const controls = disabled || !scoring.live;
  const reference = groups.map(group => "temperature" in group.reference ? group.reference.temperature + "°C" : "평일").reverse().join(" · ");
  const row = (title: string, values: (number | null)[] | null, swatch: string, sign = false) => {
    const write = (value: number, text: (value: number) => string) => sign ? signed(value, text(Math.abs(value))) : text(value);
    const value = values?.[hour];
    return <tr key={title}><th scope="row"><i data-swatch={swatch} aria-hidden="true" />{title}</th>
      <td>{typeof value === "number" ? write(value, hourly) : "—"}</td>
      <td>{values?.length && values.every(item => item !== null) ? write(total(values as number[]), daily) : "—"}</td></tr>;
  };
  const cursor = { left: (hour + .5) / HOURS * 100 + "%" } as CSSProperties;
  const point = (ratio: number) => update({ hour: Math.min(HOURS - 1, Math.floor(ratio * HOURS)) });
  const pointer = <PlotPointer label="시각 선택" onMove={point} onHover={ratio => { if (ratio !== null) point(ratio); }}>
    <i className="day-cursor" style={cursor} /></PlotPointer>;

  return <>
    <div className="demand-controls" role="group" aria-label="예측 조건">
      <label><span>기온</span>
        <input type="range" min={-SHIFT_LIMIT} max={SHIFT_LIMIT} step={1} value={shift} disabled={controls}
          aria-valuetext={shift ? signed(shift, Math.abs(shift) + "도") : source + " 그대로"} onChange={event => update({ shift: Number(event.target.value) })} />
        <output><strong>{shift ? signed(shift, Math.abs(shift) + "°C") : source}</strong> 최저 {coldest.toFixed(1)} · 최고 {warmest.toFixed(1)}°C</output></label>
      <div className="demand-kinds" role="group" aria-label="요일 구분">{DAY_KINDS.map(item => <button key={item} type="button" className="secondary"
        aria-pressed={item === kind} disabled={controls} onClick={() => update({ kind: item })}>{item}</button>)}</div>
      <button type="button" className="ghost" disabled={!changed} onClick={() => update({ shift: 0, kind: null })}><RotateCcw size={14} aria-hidden="true" /> {source} 복원</button>
    </div>
    <div className="demand-body">
      <div className="demand-plots">
        <div className="demand-plot"><DataChart option={curve} ariaLabel={"시각별 " + label} />{pointer}</div>
        {(explanation || scoring.live) && <div className="demand-plot demand-explanation">{explanation && <DataChart option={explanation} ariaLabel="시각별 예측 설명" />}{pointer}</div>}
      </div>
      <table className="demand-values"><thead><tr><th scope="col"><small>{unit}</small></th><th scope="col">{String(hour).padStart(2, "0")}–{String(hour + 1).padStart(2, "0")}시</th><th scope="col">하루</th></tr></thead>
        <tbody>{observed && row("실제", actual, "actual")}{row("예측", recorded, "predicted")}
          {row("조건 변경", altered, "altered")}</tbody>
        {(explained || scoring.live) && <tbody className="demand-explained"><tr><th scope="rowgroup" colSpan={3}>{changed ? "조건 변경 예측 설명" : "예측 설명"}</th></tr>
          {row("기준 (" + reference + ")", explained?.map(item => item.baseline) ?? null, "")}
          {groups.map((group, index) => row(group.label, explained?.map(item => item.groups[index].contribution) ?? null, "group-" + index, true))}</tbody>}
      </table>
    </div>
    {(scoring.error || !scoring.live) && <p className="demand-notice" role={scoring.error ? "alert" : "status"}>{scoring.error ? "예측 실패 · " + scoring.error
      : (!context.canInfer ? "온라인 추론 권한 없음" : context.endpoint ? "온라인 추론 준비 중" : "온라인 추론 미연결") + " · 저장된 예측 표시"}</p>}
  </>;
}
