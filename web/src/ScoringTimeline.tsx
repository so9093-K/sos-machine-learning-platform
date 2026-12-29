/** 저장된 Scoring 결과의 시간순 탐색. 입력 편집·재계산과 독립된 관측 문맥이다. */
import { useEffect, useMemo, useState } from "react";
import type { EChartsCoreOption } from "echarts";
import { DataChart } from "./DataChart";
import { WorkbenchSelect } from "./WorkbenchSelect";
import { formatError, request } from "./api";
import { formatObservedAt } from "./display-format";
import { featureLabel, featureOverviewNames, featureUnit, formatFeatureValue, type FeaturePresentationContext } from "./feature-presentation";
import { scoreText } from "./ScoreDistribution";
import type { ScoringObservations, ScoringResult, ScoringTimeline as Timeline } from "./types";
import "./scoring-timeline.css";

type Observation = ScoringObservations["items"][number];
type TimeItem = Timeline["items"][number];
type Range = {start: string; end: string};
type TimelineResult = Pick<ScoringResult, "id" | "feature_names" | "row_count" | "score_summary">;

function dateField(value: string | null | undefined): string {
  if (!value) return "";
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 23) : "";
}

function hasTime(value: string | null | undefined): value is string {
  return Boolean(value && Number.isFinite(Date.parse(value)));
}

function around(value: string | null | undefined): Range | null {
  if (!hasTime(value)) return null;
  const ms = Date.parse(value);
  return {start: new Date(ms - 30 * 60000).toISOString(), end: new Date(ms + 30 * 60000).toISOString()};
}

/** 구간의 극값은 표시상 구간의 중심에 놓되 실제 관측 시각으로 표기하지 않는다. */
function chartOption(data: Timeline, sensor: boolean, title: string, unit: string,
                     selectedTime: string | null | undefined): EChartsCoreOption {
  const grouped = data.mode === "intervals";
  const x = (item: TimeItem) => grouped
    ? Date.parse(item.start) + (Date.parse(item.end) - Date.parse(item.start)) / 2
    : Date.parse(item.observation.observed_at ?? item.start);
  const value = (item: TimeItem, high: boolean) => sensor
    ? high ? item.feature_max : item.feature_min
    : high ? item.score_max : item.score_min;
  const series = (high: boolean) => ({
    type: "scatter",
    name: grouped ? high ? "구간 최댓값" : "구간 최솟값" : title,
    data: data.items.map(item => [x(item), value(item, high)]),
    symbol: grouped ? high ? "triangle" : "diamond" : "circle",
    symbolSize: grouped ? 7 : 6,
    ...(high && hasTime(selectedTime) && Date.parse(selectedTime) >= Date.parse(data.start ?? "") &&
      Date.parse(selectedTime) <= Date.parse(data.end ?? "") ? {
        markLine: {silent: true, symbol: ["none", "none"], label: {show: false},
          data: [{xAxis: Date.parse(selectedTime)}]},
      } : {}),
  });
  const start = Date.parse(data.start ?? "");
  const end = Date.parse(data.end ?? "");
  return {
    useUTC: true, animation: false,
    grid: {left: 64, right: 22, top: grouped ? 32 : 12, bottom: 40},
    legend: grouped ? {top: 0} : undefined,
    tooltip: {trigger: "item", renderMode: "richText", formatter: (params: {dataIndex?: number; seriesIndex?: number}) => {
      const item = data.items[params.dataIndex ?? -1];
      if (!item) return "";
      const show = (v: number | null | undefined) => v == null ? "결측" : v.toLocaleString("ko-KR",{maximumSignificantDigits: 7});
      return [
        grouped ? `${formatObservedAt(item.start)} –\n${formatObservedAt(item.end)}` : formatObservedAt(item.observation.observed_at ?? item.start),
        `${title} · ${grouped ? (params.seriesIndex===1 ? "최솟값 " : "최댓값 ") : ""}${show(value(item, params.seriesIndex !== 1))}${unit ? " " + unit : ""}`,
        ...(grouped ? [`구간 관측 ${item.count.toLocaleString("ko-KR")}건`] : []),
      ].join("\n");
    }},
    xAxis: {type: "time", min: start, max: end === start ? end + 1 : end,
      axisLabel: {hideOverlap: true}},
    yAxis: {type: "value", scale: true, axisLabel: {hideOverlap: true}},
    series: grouped ? [series(true), series(false)] : [series(true)],
  };
}

export function ScoringTimeline({result, presentation, selectedRow, selectedTime, onSelectObservation,
  initialWindow="all", disabled=false, selectLabel="관측값 상세 →"}: {
    result: TimelineResult; presentation?: FeaturePresentationContext;
    selectedRow?: number | null; selectedTime?: string | null;
    onSelectObservation?: (observation: Observation) => void | string;
    initialWindow?: "all" | "around"; disabled?: boolean; selectLabel?: string;
  }) {
  const [range, setRange] = useState<Range | null>(() => initialWindow === "around" ? around(selectedTime) : null);
  const [startField, setStartField] = useState("");
  const [endField, setEndField] = useState("");
  const recommended = featureOverviewNames(result.feature_names, presentation);
  const [interest, setInterest] = useState("");
  const feature = result.feature_names.includes(interest) ? interest : (recommended[0] ?? result.feature_names[0] ?? "");
  const [page, setPage] = useState<Timeline | null>(null);
  const [error, setError] = useState("");
  const [rangeError, setRangeError] = useState("");
  const [retry, setRetry] = useState(0);
  const [selectionError,setSelectionError] = useState("");
  const [itemIndex, setItemIndex] = useState<number | null>(null);
  useEffect(()=>{
    setItemIndex(null); setSelectionError("");
    // 같은 분석에서 다른 입력을 복원할 때 현재 범위 밖의 이전 차트에 머물지 않는다.
    // 선택 관측이 범위 안에 있거나 전체 기간을 사용자가 선택했다면 탐색 범위는 보존한다.
    if (initialWindow !== "around" || !hasTime(selectedTime)) return;
    setRange(previous => previous && (Date.parse(selectedTime)<Date.parse(previous.start) ||
      Date.parse(selectedTime)>Date.parse(previous.end)) ? around(selectedTime) : previous);
  },[result.id,selectedRow,selectedTime,initialWindow]);
  useEffect(() => {
    let active = true;
    setPage(null); setError(""); setItemIndex(null); setSelectionError("");
    const query = new URLSearchParams();
    if (feature) query.set("feature", feature);
    if (range) { query.set("start", range.start); query.set("end", range.end); }
    void request<Timeline>(`/api/ml/scoring/results/${encodeURIComponent(result.id)}/timeline?${query}`)
      .then(data => {
        if (!active) return;
        if (data.result_id !== result.id) throw new Error("분석 결과가 일치하지 않습니다.");
        setPage(data);
        setStartField(dateField(data.start)); setEndField(dateField(data.end));
      }).catch(cause => {if (active) setError(formatError(cause));});
    return () => {active = false;};
  }, [result.id, range?.start, range?.end, feature, retry]);

  const label = featureLabel(feature, presentation);
  const unit = featureUnit(feature, presentation);
  const scoreOption = useMemo(() => page ? chartOption(page, false, "이상 점수", "", selectedTime) : null, [page, selectedTime]);
  const featureOption = useMemo(() => page && feature ? chartOption(page, true, label, unit, selectedTime) : null,
    [page, feature, label, unit, selectedTime]);
  const selectedIndex = itemIndex ?? page?.items.findIndex(item => item.observation.row_index === selectedRow) ?? -1;
  const item = page?.items[selectedIndex];
  function choose(index: number) {
    setItemIndex(index); setSelectionError("");
  }
  function changeRange(next: Range | null) {
    setRangeError("");
    if (next?.start === range?.start && next?.end === range?.end) return;
    setRange(next);
  }
  function applyRange() {
    const a = Date.parse(startField + "Z"), b = Date.parse(endField + "Z");
    if (!Number.isFinite(a) || !Number.isFinite(b) || a > b) {
      setRangeError("시간 범위의 시작과 종료를 확인하세요."); return;
    }
    // 브라우저 datetime-local은 밀리초까지만 표시한다. 바꾸지 않은 기존 시간 경계의
    // 마이크로초를 버리면 같은 구간을 적용하는 것만으로 마지막 관측이 빠질 수 있다.
    const originalStart=page?.start, originalEnd=page?.end;
    changeRange({
      start:originalStart&&a===Date.parse(originalStart)?originalStart:new Date(a).toISOString(),
      end:originalEnd&&b===Date.parse(originalEnd)?originalEnd:new Date(b).toISOString(),
    });
  }
  return <section className="scoring-timeline" aria-label="관측 시간 추이">
    <header className="timeline-heading"><div><h4>관측 시간 추이</h4>
      <span className="muted">전체 분석의 점수 및 입력값 · UTC</span>
      {result.score_summary.observation_time_description&&<span className="muted">{result.score_summary.observation_time_description}</span>}</div>
      {feature && <WorkbenchSelect label="추이 특성" value={feature} onChange={setInterest}
        options={result.feature_names.map(name => ({value:name, label:featureLabel(name,presentation)}))}/>}
    </header>
    <div className="timeline-range">
      <label>시작 (UTC)<input type="datetime-local" step="0.001" value={startField} onChange={e=>setStartField(e.target.value)} /></label>
      <label>종료 (UTC)<input type="datetime-local" step="0.001" value={endField} onChange={e=>setEndField(e.target.value)} /></label>
      <button type="button" className="secondary" onClick={applyRange}>시간 범위 적용</button>
      <button type="button" className="ghost" onClick={()=>changeRange(null)} disabled={!range}>전체 기간</button>
      {hasTime(selectedTime) && <button type="button" className="ghost" onClick={()=>changeRange(around(selectedTime))}>선택 관측 전후 30분</button>}
    </div>
    {rangeError && <p role="alert">{rangeError}</p>}
    {error && <p role="alert">시간 추이 조회 실패 · {error} <button type="button" className="ghost" onClick={()=>setRetry(n=>n+1)}>다시 조회</button></p>}
    {!page && !error && <p role="status" className="muted">관측 시간 추이 조회 중</p>}
    {page?.mode === "unavailable" && <p className="muted">이 분석에는 관측 시각이 기록되어 있지 않습니다.</p>}
    {page && page.mode !== "unavailable" && !page.items.length && <p className="muted">선택 범위의 관측값 없음</p>}
    {page && page.items.length > 0 && <>
      <div className="timeline-summary">
        <strong>{page.count.toLocaleString("ko-KR")}건</strong>
        <span>{page.mode === "intervals" ? `${page.items.length}개 시간 구간 · 극값` : "개별 관측"} </span>
        {page.mode === "intervals" && <small>구간 극값은 서로 다른 관측일 수 있습니다.</small>}
      </div>
      {scoreOption && <><h5>이상 점수</h5><DataChart option={scoreOption} ariaLabel="시간 범위의 이상 점수" onDataClick={choose}/></>}
      {featureOption && <><h5>{label}{unit && ` · ${unit}`}</h5><DataChart option={featureOption}
        ariaLabel={`시간 범위의 ${label} 관측값`} onDataClick={choose}/></>}
      <div className="timeline-detail">
        <WorkbenchSelect label={page.mode==="points"?"관측 시각 선택":"시간 구간 선택"} value={item?String(selectedIndex):""}
          onChange={value=>{if(value!=="")choose(Number(value));}} placeholder="그래프 또는 시간 선택"
          options={page.items.map((entry,index)=>({value:String(index),
            label:`${formatObservedAt(entry.start)}${entry.count>1 ? ` · ${entry.count.toLocaleString("ko-KR")}건` : ""} · ${scoreText(entry.score_max)}`}))}/>
        {item && <div className="timeline-details-row">
          <div><strong>{page.mode === "intervals" ? "최고 점수 관측" : "선택 관측"}</strong>
            <span>{formatObservedAt(item.observation.observed_at ?? item.start)}</span></div>
          <div><span>이상 점수</span><strong>{scoreText(item.observation.anomaly_score ?? item.observation.positive_score ?? NaN)}</strong></div>
          {feature && <div><span>{label}</span><strong>{item.observation.features[feature]==null ? "결측값" :
            typeof item.observation.features[feature]==="number" ? formatFeatureValue(feature,Number(item.observation.features[feature]),5,presentation) : String(item.observation.features[feature])}</strong></div>}
          {page.mode==="intervals" && item.start !== item.end && <button type="button" className="secondary"
            onClick={()=>changeRange({start:item.start,end:item.end})}>선택 구간 확대</button>}
          {onSelectObservation && <button type="button" className="secondary" disabled={disabled}
            onClick={()=>setSelectionError(onSelectObservation(item.observation) ?? "")}>{selectLabel}</button>}
        </div>}
        {selectionError && <p role="alert">{selectionError}</p>}
      </div>
    </>}
  </section>;
}
