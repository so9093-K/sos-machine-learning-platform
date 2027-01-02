/** 저장된 Scoring 결과의 시간순 탐색. 입력 편집·재계산과 독립된 관측 문맥이다. */
import { useEffect, useMemo, useState } from "react";
import type { EChartsCoreOption } from "echarts";
import { DataChart } from "./DataChart";
import { WorkbenchSelect } from "./WorkbenchSelect";
import { formatError, request } from "./api";
import { formatObservedAt, type ObservationTimeKind } from "./display-format";
import { featureLabel, featureOverviewNames, featureUnit, formatFeatureValue, type FeaturePresentationContext } from "./feature-presentation";
import { scoreText } from "./ScoreDistribution";
import type { ScoringObservations, ScoringResult, ScoringTimeline as Timeline } from "./types";
import { ContextGroupPicker, ScoringContextList, type ContextGroup } from "./ScoringContextList";
import "./scoring-timeline.css";

type Observation = ScoringObservations["items"][number];
type TimeItem = Timeline["items"][number];
type Range = {start: string; end: string};
type TimelineResult = Pick<ScoringResult, "id" | "feature_names" | "row_count" | "score_summary">;

function dateField(value: string | null | undefined, dateOnly=false): string {
  if (!value) return "";
  if (dateOnly) return value.slice(0,10);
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
                     selectedTime: string | null | undefined, kind?:ObservationTimeKind): EChartsCoreOption {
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
        grouped ? `${formatObservedAt(item.start, kind)} –\n${formatObservedAt(item.end, kind)}` : formatObservedAt(item.observation.observed_at ?? item.start,kind),
        `${title} · ${grouped ? (params.seriesIndex===1 ? "최솟값 " : "최댓값 ") : ""}${show(value(item, params.seriesIndex !== 1))}${unit ? " " + unit : ""}`,
        ...(grouped ? [`구간 관측 ${item.count.toLocaleString("ko-KR")}건`] : []),
      ].join("\n");
    }},
    xAxis: {type: "time", min: start, max: end === start ? end + 1 : end,
      axisLabel: {hideOverlap: true, ...(kind==="calendar_date"?{formatter:(value:number)=>new Date(value).toISOString().slice(0,10)}:{})}},
    yAxis: {type: "value", scale: true, axisLabel: {hideOverlap: true}},
    series: grouped ? [series(true), series(false)] : [series(true)],
  };
}

/** 분류 건수는 모델이 저장한 클래스만 집계하며 레이블 유무와 독립적이다. */
function classCountOption(data:Timeline,names:readonly string[],kind?:ObservationTimeKind):EChartsCoreOption{
  const position=(item:TimeItem)=>Date.parse(item.start)+(Date.parse(item.end)-Date.parse(item.start))/2;
  const series=(positive:boolean)=>({
    type:"bar",name:names[positive?1:0]??(positive?"대상 클래스":"기타 클래스"),stack:"class",
    data:data.items.map(item=>[position(item),positive?item.predicted_positive:item.predicted_negative]),
  });
  const start=Date.parse(data.start??""),end=Date.parse(data.end??"");
  return {useUTC:true,animation:false,grid:{left:64,right:22,top:32,bottom:40},legend:{top:0},
    xAxis:{type:"time",min:start,max:end===start?end+(kind==="calendar_date"?86400000:1):end,
      axisLabel:{hideOverlap:true,...(kind==="calendar_date"?{formatter:(value:number)=>new Date(value).toISOString().slice(0,10)}:{})}},
    yAxis:{type:"value",minInterval:1,axisLabel:{hideOverlap:true}},
    tooltip:{trigger:"item",renderMode:"richText",formatter:(params:{dataIndex?:number})=>{
      const item=data.items[params.dataIndex??-1]; if(!item)return "";
      const dateLabel=item.start===item.end?formatObservedAt(item.start,kind):
        formatObservedAt(item.start,kind)+" – "+formatObservedAt(item.end,kind);
      return [dateLabel,names[1]+" · "+(item.predicted_positive?.toLocaleString("ko-KR")??"—")+"건",
        names[0]+" · "+(item.predicted_negative?.toLocaleString("ko-KR")??"—")+"건"].join("\n");
    }},series:[series(false),series(true)]};
}

export function ScoringTimeline({result, presentation, selectedRow, selectedTime, selectedGroup, followObservationGroup=false, onSelectObservation,
  initialWindow="all", disabled=false, selectLabel="관측값 상세 →", classification=false,classNames,onContextFilter,valueTitle,firstFeature}: {
    result: TimelineResult; presentation?: FeaturePresentationContext;
    selectedRow?: number | null; selectedTime?: string | null;
    selectedGroup?:string|null; followObservationGroup?:boolean;
    onSelectObservation?: (observation: Observation) => void | string;
    initialWindow?: "all" | "around"; disabled?: boolean; selectLabel?: string; classification?:boolean; classNames?:readonly string[];
    onContextFilter?:(query:string)=>void;
    /** 값 예측 결과에서 예측값을 부르는 이름. 이상 점수·클래스 점수 대신 쓴다. */
    valueTitle?:string;
    /** 처음에 함께 그릴 입력. 없으면 입력 메타데이터의 대표 순서를 따른다. */
    firstFeature?:string;
  }) {
  const kind=result.score_summary.observation_time_kind;
  const dateOnly=kind==="calendar_date";
  // 그룹만 기록된 분석에는 관측 시각이 없다. 둘 다 없으면 컬럼 이름을 기록하기 전의 분석일 수 있어 조회 응답으로 판단한다.
  const hasRecordedTime=Boolean(result.score_summary.observation_time_column||!result.score_summary.observation_group_column);
  const groupLabel=result.score_summary.observation_group_label??result.score_summary.observation_group_column;
  const scopeKey=followObservationGroup?result.id+":"+selectedRow+":"+JSON.stringify(selectedGroup):result.id;
  type GroupSelection=Pick<ContextGroup,"value">;
  const [groupSelection,setGroupSelection]=useState<{key:string;group:GroupSelection|undefined}>();
  const group=groupSelection?.key===scopeKey?groupSelection.group:
    followObservationGroup&&groupLabel&&selectedGroup!==undefined?{value:selectedGroup}:undefined;
  const groupValue=group?.value;
  const groupSelected=group!==undefined;
  const sourceInScope=!followObservationGroup||!groupSelected||selectedGroup===undefined||groupValue===selectedGroup;
  const setGroup=(value:GroupSelection|undefined)=>setGroupSelection({key:scopeKey,group:value});
  const [range, setRange] = useState<Range | null>(() => initialWindow === "around"&&!dateOnly ? around(selectedTime) : null);
  const [startField, setStartField] = useState("");
  const [endField, setEndField] = useState("");
  const recommended = firstFeature ? [firstFeature] : featureOverviewNames(result.feature_names, presentation);
  const [interest, setInterest] = useState("");
  const feature = classification?"":result.feature_names.includes(interest) ? interest : (recommended[0] ?? result.feature_names[0] ?? "");
  const [page, setPage] = useState<Timeline | null>(null);
  const [error, setError] = useState("");
  const [rangeError, setRangeError] = useState("");
  const [retry, setRetry] = useState(0);
  const [selectionError,setSelectionError] = useState("");
  const [itemIndex, setItemIndex] = useState<number | null>(null);
  useEffect(()=>{
    if(initialWindow==="around"){setItemIndex(null); setSelectionError("");}
    // 같은 분석에서 다른 입력을 복원할 때 현재 범위 밖의 이전 차트에 머물지 않는다.
    // 선택 관측이 범위 안에 있거나 전체 기간을 사용자가 선택했다면 탐색 범위는 보존한다.
    if (initialWindow !== "around" || dateOnly || !hasTime(selectedTime)) return;
    setRange(previous => previous && (Date.parse(selectedTime)<Date.parse(previous.start) ||
      Date.parse(selectedTime)>Date.parse(previous.end)) ? around(selectedTime) : previous);
  },[result.id,selectedRow,selectedTime,initialWindow,dateOnly]);
  useEffect(() => {
    let active = true;
    setPage(null); setError(""); setItemIndex(null); setSelectionError("");
    if(!hasRecordedTime)return;
    const query = new URLSearchParams();
    if (group!==undefined)group.value===null?query.set("group_missing","true"):query.set("group_value",group.value);
    if (feature) query.set("feature", feature);
    if (range) { query.set(dateOnly?"start_date":"start", range.start); query.set(dateOnly?"end_date":"end", range.end); }
    void request<Timeline>(`/api/ml/scoring/results/${encodeURIComponent(result.id)}/timeline?${query}`)
      .then(data => {
        if (!active) return;
        if (data.result_id !== result.id) throw new Error("분석 결과가 일치하지 않습니다.");
        setPage(data);
        setStartField(dateField(data.start,dateOnly)); setEndField(dateField(data.end,dateOnly));
      }).catch(cause => {if (active) setError(formatError(cause));});
    return () => {active = false;};
  }, [result.id, range?.start, range?.end, feature, retry, groupSelected, groupValue, dateOnly, hasRecordedTime]);

  const label = featureLabel(feature, presentation);
  const unit = featureUnit(feature, presentation);
  const labels=classNames??["기타 클래스","대상 클래스"];
  const shownScore=(value:number)=>valueTitle?value.toLocaleString("ko-KR",{maximumFractionDigits:1}):scoreText(value);
  const scoreTitle=valueTitle??(classification?"대상 클래스 점수":"이상 점수");
  const scoreOption = useMemo(() => page ? chartOption(page, false, scoreTitle, "", sourceInScope?selectedTime:undefined, kind) : null, [page, selectedTime,sourceInScope,scoreTitle,kind]);
  const featureOption = useMemo(() => page && feature ? chartOption(page, true, label, unit, sourceInScope?selectedTime:undefined, kind) : null,
    [page, feature, label, unit, selectedTime,sourceInScope,kind]);
  const classOption=classification&&page?classCountOption(page,labels,kind):null;
  const selectedIndex = itemIndex ?? page?.items.findIndex(item => sourceInScope&&item.observation.row_index === selectedRow) ?? -1;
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
    if(dateOnly){if(!startField||!endField||startField>endField){setRangeError("날짜 범위를 확인하세요.");return;}changeRange({start:startField,end:endField});return;}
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
  const selectedRange=item&&(!onContextFilter||itemIndex!==null)?{start:item.start,end:item.end}:range;
  const listQuery=new URLSearchParams();
  if(selectedRange){listQuery.set(dateOnly?"start_date":"start",selectedRange.start);listQuery.set(dateOnly?"end_date":"end",selectedRange.end);}
  if(group!==undefined)group.value===null?listQuery.set("group_missing","true"):listQuery.set("group_value",group.value);
  const contextFilter=listQuery.toString();
  useEffect(()=>{onContextFilter?.(contextFilter);},[contextFilter,onContextFilter]);
  const scopeLabel=dateOnly?"원본 날짜":kind==="instant"?"UTC":"원본 기록 시각";
  return <section className="scoring-timeline" aria-label="관측 문맥 탐색">
    <header className="timeline-heading"><div><h4>{hasRecordedTime?"관측 시간 추이":"관측 그룹"}</h4>
      {hasRecordedTime&&<span className="muted">{valueTitle ? "예측값" : "점수"} 및 관측값 · {scopeLabel}</span>}
      {result.score_summary.observation_time_description&&<span className="muted">{result.score_summary.observation_time_description}</span>}</div>
      {hasRecordedTime&&feature && <WorkbenchSelect label="추이 특성" value={feature} onChange={setInterest}
        options={result.feature_names.map(name => ({value:name, label:featureLabel(name,presentation)}))}/>}
    </header>
    {groupLabel&&(followObservationGroup&&selectedGroup!==undefined?
      <div className="timeline-scope">
        <div className="pg-actions" role="group" aria-label="관측 그룹 범위">
          <button type="button" className="secondary" aria-pressed={groupSelected&&groupValue===selectedGroup} onClick={()=>setGroup({value:selectedGroup})}>선택 {groupLabel} · {selectedGroup??"결측"}</button>
          <button type="button" className="secondary" aria-pressed={!groupSelected} onClick={()=>setGroup(undefined)}>전체 그룹</button>
        </div>
        {groupSelected&&groupValue!==selectedGroup&&<p className="muted">조회 그룹 · {groupValue??"결측"}</p>}
        <details><summary>다른 그룹 선택</summary><ContextGroupPicker resultId={result.id} label={groupLabel} selected={group} onSelect={setGroup}/></details>
      </div>:
      <ContextGroupPicker resultId={result.id} label={groupLabel} selected={group} onSelect={setGroup}/>) }
    {hasRecordedTime&&page?.mode!=="unavailable"&&<div className="timeline-range">
      <label>시작 ({scopeLabel})<input type={dateOnly?"date":"datetime-local"} step={dateOnly?undefined:"0.001"} value={startField} onChange={e=>setStartField(e.target.value)} /></label>
      <label>종료 ({scopeLabel})<input type={dateOnly?"date":"datetime-local"} step={dateOnly?undefined:"0.001"} value={endField} onChange={e=>setEndField(e.target.value)} /></label>
      <button type="button" className="secondary" onClick={applyRange}>시간 범위 적용</button>
      <button type="button" className="ghost" onClick={()=>changeRange(null)} disabled={!range}>전체 기간</button>
      {!dateOnly&&hasTime(selectedTime) && <button type="button" className="ghost" onClick={()=>changeRange(around(selectedTime))}>선택 관측 전후 30분</button>}
    </div>}
    {rangeError && <p role="alert">{rangeError}</p>}
    {error && <p role="alert">시간 추이 조회 실패 · {error} <button type="button" className="ghost" onClick={()=>setRetry(n=>n+1)}>다시 조회</button></p>}
    {hasRecordedTime&&!page && !error && <p role="status" className="muted">관측 시간 추이 조회 중</p>}
    {page?.mode === "unavailable" && <p className="muted">이 분석에는 관측 시각이 기록되어 있지 않습니다.</p>}
    {page && page.mode !== "unavailable" && !page.items.length && <p className="muted">선택 범위의 관측값 없음</p>}
    {page && page.items.length > 0 && <>
      <div className="timeline-summary">
        <strong>{page.count.toLocaleString("ko-KR")}건</strong>
        <span>{page.mode === "intervals" ? `${page.items.length}개 시간 구간 · 극값` : "개별 관측"} </span>
        {page.mode === "intervals" && <small>구간 극값은 서로 다른 관측일 수 있습니다.</small>}
      </div>
      {classOption&&<><h5>기간별 모델 분류 건수</h5><DataChart option={classOption} ariaLabel="기간별 모델 분류 건수" onDataClick={choose}/></>}
      {scoreOption && <><h5>{scoreTitle}</h5><DataChart option={scoreOption} ariaLabel={`시간 범위의 ${scoreTitle}`} onDataClick={choose}/></>}
      {featureOption && <><h5>{label}{unit && ` · ${unit}`}</h5><DataChart option={featureOption}
        ariaLabel={`시간 범위의 ${label} 관측값`} onDataClick={choose}/></>}
      <div className="timeline-detail">
        <WorkbenchSelect label={page.mode==="points"?"관측 시각 선택":"시간 구간 선택"} value={item?String(selectedIndex):""}
          onChange={value=>{if(value!=="")choose(Number(value));}} placeholder="그래프 또는 시간 선택"
          options={page.items.map((entry,index)=>({value:String(index),
            label:`${formatObservedAt(entry.start,kind)}${entry.count>1 ? ` · ${entry.count.toLocaleString("ko-KR")}건` : ""} · ${shownScore(entry.score_max)}`}))}/>
        {item && <div className="timeline-details-row">
          <div><strong>{page.mode === "intervals" ? valueTitle ? "최대 예측 관측" : "최고 점수 관측" : "선택 관측"}</strong>
            <span>{formatObservedAt(item.observation.observed_at ?? item.start,kind)}</span>
            {groupLabel&&<span>{groupLabel} · {item.observation.observation_group??"결측"}</span>}</div>
          <div><span>{scoreTitle}</span><strong>{shownScore(item.observation.anomaly_score ?? item.observation.positive_score ?? item.observation.predicted_value ?? NaN)}</strong></div>
          {classification&&item.predicted_positive!=null&&<div><span>모델 분류 건수</span><strong>{labels[1]} {item.predicted_positive.toLocaleString("ko-KR")} · {labels[0]} {item.predicted_negative?.toLocaleString("ko-KR")}</strong></div>}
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
    {!onContextFilter&&listQuery.size>0&&<ScoringContextList key={result.id+":"+listQuery.toString()} resultId={result.id} query={listQuery.toString()}
      classification={classification} timeKind={kind} groupLabel={groupLabel} onSelect={onSelectObservation} disabled={disabled} selectLabel={selectLabel} scoreTitle={valueTitle}/>}
  </section>;
}
