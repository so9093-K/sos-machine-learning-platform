/** 독립 Scoring 결과는 점수 분포와 실제 관측값을 한 문맥에서 탐구한다. */
import { useEffect, useRef, useState } from "react";
import { WorkbenchSelect } from "./WorkbenchSelect";
import { Maximize2, ArrowLeft, ChevronRight } from "lucide-react";
import { formatError, request } from "./api";
import { ScoreDistribution, ScoreMeaning, scoreText } from "./ScoreDistribution";
import { verifiedScoreHistogram, histogramBinStart } from "./score-distribution";
import { EvidenceFacts } from "./EvidenceFacts";
import { featureLabel, formatFeatureValue, modelFeatureContext } from "./feature-presentation";
import { formatObservedAt } from "./display-format";
import { ObservationInvestigation, type RankedObservation } from "./ObservationInvestigation";
import { ScoringTimeline } from "./ScoringTimeline";
import { useModelRevision } from "./ModelInputPreparation";
import { rankScopeCount, ScoringRankScope, type RankScope } from "./ScoringRankScope";
import type { MLResourceKind } from "./PlatformNavigation";
import type { ScoringObservations, ScoringResult } from "./types";

function observationPageSize(width: number) {
  return width <= 650 ? 10 : 25;
}

function observationNeedsScroll(stacked: boolean, top: number, height: number) {
  return stacked || top < 0 || top >= height - 120;
}

function shortIdentifier(value: string, limit = 12): string {
  return value.length > limit ? value.slice(0, limit) + "…" : value;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
/** 요약 카드는 비교에 충분한 3자리로 보이고, 전체 값은 title과 관측값 상세에서 확인한다. */
function summaryScore(value: unknown): string {
  const number = finiteNumber(value);
  return number === null ? "미산정" : number.toFixed(3);
}
function readable(value: unknown): string {
  const number = finiteNumber(value);
  return number === null ? "미산정" : number.toLocaleString("ko-KR", { maximumFractionDigits: 6 });
}

/** 최초 상위 관측값의 기본 표시와 명시적 사용자 선택을 구별한다. */
function observationSelectionLabel(userSelected: boolean): string {
  return userSelected ? "선택 관측값" : "기본 선택";
}

export function ScoringObservationExplorer({ result, canRun, canCancel, onOpenResource, onTryObservation, onOpenDataset,
  onSetPolicy, showHeading = true }: {
  result: ScoringResult;
  /** 화면 제목이 이미 점수 결과일 때는 같은 제목을 반복하지 않는다. */
  showHeading?: boolean;
  canRun: boolean;
  canCancel: boolean;
  onOpenResource: (kind: MLResourceKind, id: string) => void;
  onOpenDataset?: (datasetId: string)=>void;
  onSetPolicy?: (alertFraction?: number)=>void;
  onTryObservation?: (
    features: Record<string, number | null>, rowIndex: number, score: number,
    scoringResultId: string, modelRevisionId: string, datasetId: string,
  ) => string | null;
}) {
  const [loaded, setLoaded] = useState<ScoringObservations | null>(null);
  const [selectedRow, setSelectedRow] = useState<number | null>(null);
  const [hasTime, setHasTime] = useState(false);
  const [timelineOpened,setTimelineOpened] = useState(false);
  const [timelineObservation, setTimelineObservation] = useState<ScoringObservations["items"][number] | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [selectedBin, setSelectedBin] = useState<number | undefined>();
  // 순위 조회 범위는 저장된 판정과 독립적이다. 전체 결과가 점수 순위대로 조회되는 기존 계약을 활용한다.
  const [rankScope, setRankScope] = useState<RankScope>({mode:"all"});
  const [comparison,setComparison]=useState<RankedObservation|null>(null);
  const modelState=useModelRevision(result.model_revision_id);
  const presentation=modelFeatureContext(modelState.model);
  const [rowLimit, setRowLimit] = useState(() =>
    observationPageSize(typeof window === "undefined" ? Infinity : window.innerWidth));
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const pendingMore = useRef<number|null>(null);
  const pageRequest = useRef(0);
  const selectedButton = useRef<HTMLButtonElement>(null);
  const detailRef = useRef<HTMLElement>(null);
  const summary = result.score_summary as Record<string, unknown>;
  const scope = summary.temporal_scope && typeof summary.temporal_scope === "object"
    ? summary.temporal_scope as Record<string, unknown> : null;
  const partitionLabel = scope?.partition === "test" ? "평가 시간 구간"
    : scope?.partition === "calibration" ? "판정 기준 산정 시간 구간"
    : scope?.partition === "train" ? "학습 시간 구간" : null;
  const selected = timelineObservation ?? (loaded?.items.find(item => item.row_index === selectedRow) ??
    (selectedRow === null ? loaded?.items[0] : undefined));
  const userSelected = selectedRow !== null && selected?.row_index === selectedRow;
  const selectedScore = finiteNumber(selected?.anomaly_score);
  const histogram = verifiedScoreHistogram(summary, result.row_count);
  const activeBin = histogram && selectedBin !== undefined && histogram.counts[selectedBin] > 0 ? selectedBin : undefined;
  const firstRank = histogram && activeBin !== undefined ? histogramBinStart(histogram.counts, activeBin) : 0;
  const rankCount = rankScopeCount(rankScope,result.row_count);
  const binCount = histogram && activeBin !== undefined ? histogram.counts[activeBin] : result.row_count;
  const availableCount = Math.max(0, Math.min(binCount, rankCount - firstRank));
  const fractionLabel=(availableCount/result.row_count*100).toLocaleString("ko-KR",{maximumSignificantDigits:3});
  const scopePercent=availableCount<result.row_count&&fractionLabel==="100"?"<100%":fractionLabel+"%";
  const selectedRankIndex = selected && loaded ? loaded.items.findIndex(item=>item.row_index === selected.row_index) : -1;
  const scoreOrder = selectedRankIndex >= 0 ? firstRank + selectedRankIndex + 1 : undefined;

  // 상세 분석에 넓은 공간이 필요할 때 사용자가 목록을 접는다. 자동으로 숨기지 않는다.
  const [listCollapsed, setListCollapsed] = useState(false);
  const [interest, setInterest] = useState("");
  const loadedItems = loaded?.items ?? [];
  const featureNames = result.feature_names;
  const interestFeature = featureNames.includes(interest) ? interest : "";
  const selectedIndex = selected ? loadedItems.findIndex(item => item.row_index === selected.row_index) : -1;
  const previousItem = selectedIndex > 0 ? loadedItems[selectedIndex - 1] : null;
  const nextItem = selectedIndex >= 0 ? loadedItems[selectedIndex + 1] ?? null : null;

  useEffect(()=>{setHasTime(false);setTimelineOpened(false);},[result.id]);
  useEffect(() => {
    pageRequest.current += 1; pendingMore.current=null; setLoadingMore(false);
    let active = true;
    setLoaded(null); setSelectedRow(null); setTimelineObservation(null); setLoading(availableCount > 0); setError("");
    if (!availableCount) return;
    void request<ScoringObservations>(
      "/api/ml/scoring/results/" + encodeURIComponent(result.id) + "/observations?limit=" + Math.min(rowLimit, availableCount) + "&start_rank=" + firstRank,
    ).then(page => {
      if (!active) return;
      if (page.result_id !== result.id) throw new Error("조회 결과 버전이 일치하지 않습니다.");
      setLoaded(page); if (page.items.some(item=>item.observed_at)) setHasTime(true);
    }).catch(cause => { if (active) setError(formatError(cause)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [result.id, retry, rowLimit, firstRank, availableCount]);

  function showDetail() {
    window.requestAnimationFrame(() => {
      const detail = detailRef.current;
      if (!detail) return;
      const stacked = (detail.parentElement?.clientWidth ?? 0)<=780;
      if (!observationNeedsScroll(stacked, detail.getBoundingClientRect().top, window.innerHeight)) return;
      detail.focus({ preventScroll: true });
      detail.scrollIntoView({
        behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
        block: "start",
      });
    });
  }

  function chooseObservation(rowIndex: number) {
    // 기본 미리보기와 같은 행도 직접 선택하면 상세로 이동한다.
    setTimelineObservation(null); setSelectedRow(rowIndex);
    showDetail();
  }

  function returnToList() {
    if(timelineObservation && selectedRankIndex < 0) {setTimelineObservation(null); setSelectedRow(null);}
    setListCollapsed(false);
    window.requestAnimationFrame(() => {
      const row = selectedButton.current;
      if (!row) return;
      row.focus({ preventScroll: true });
      row.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
  }

  const canLoadMore=Boolean(loaded?.next_cursor&&loaded.items.length<availableCount);
  async function more(selectNext=false) {
    if (!loaded?.next_cursor || pendingMore.current!==null || loaded.items.length >= availableCount) return;
    const generation = pageRequest.current;
    pendingMore.current = generation; setLoadingMore(true); setError("");
    try {
      const next = await request<ScoringObservations>(
        "/api/ml/scoring/results/" + encodeURIComponent(result.id) +
        "/observations?limit=" + Math.min(rowLimit, availableCount - loaded.items.length) + "&cursor=" + encodeURIComponent(loaded.next_cursor),
      );
      if (next.result_id !== result.id) throw new Error("조회 결과 버전이 변경됐습니다.");
      if (generation !== pageRequest.current) return;
      const additions=next.items.filter(item=>!loaded.items.some(old=>old.row_index===item.row_index));
      setLoaded(previous => previous?.result_id === result.id ? {
        ...next, items: [...previous.items,...additions],
      } : previous);
      if(selectNext&&additions.length)chooseObservation(additions[0].row_index);
    } catch (cause) { if (generation === pageRequest.current) setError(formatError(cause)); }
    finally { if(pendingMore.current===generation){pendingMore.current=null;setLoadingMore(false);} }
  }

  return <section className="scoring-observation-explorer" aria-label="모델 적용 분석 결과">
    {showHeading && <header className="scoring-workspace-heading">
      <h3>점수 결과</h3>
    </header>}
    <div className="scoring-scope-bar">
      <div className="scoring-scope-title">
        <strong>{result.row_count.toLocaleString("ko-KR")}건</strong><span>전체 관측값</span>
        {partitionLabel && <span className="chip">{partitionLabel}</span>}
        {summary.training_data_reused === true && <span className="chip">동일 학습 데이터</span>}
      </div>
      <div className="scoring-scope-count" aria-live="polite"><span>탐색 대상</span>
        <strong>{availableCount.toLocaleString("ko-KR")}건</strong>
        <span>{scopePercent}</span>
      </div>
    </div>
    <section className="scoring-distribution" aria-label="전체 이상 점수 분포">
      <div className="scoring-rank-action-row"><ScoringRankScope key={rankScope.mode==="all"?"all":rankScope.mode+":"+rankScope.value} scope={rankScope} total={result.row_count}
        onChange={scope=>{setRankScope(scope);setListCollapsed(false);}}/>
      {canRun && onSetPolicy && <div className="scoring-policy-transition">
        <button type="button" className="ghost" onClick={()=>onSetPolicy(activeBin===undefined && rankCount<result.row_count && rankCount>0
          ? rankScope.mode==="percent"?rankScope.value/100:rankCount/result.row_count : undefined)}>
          {activeBin===undefined && rankCount<result.row_count && rankCount>0 ? "이 탐색 비율로 판정 기준 설정" : "판정 기준 설정"} →
        </button>
      </div>}</div>
      {histogram ? <>
        <ScoreDistribution histogram={histogram} label="이상 점수 분포"
          markers={[...(selectedScore!==null?[{label:userSelected?"선택 관측값":"기본 선택",shortLabel:"현재",score:selectedScore}]:[]),
            ...(comparison&&comparison.observation.row_index!==selected?.row_index?[{label:"기준 관측",shortLabel:"기준",score:comparison.observation.anomaly_score,kind:"comparison" as const}]:[])]}
          rankRange={rankCount<result.row_count||activeBin!==undefined?{start:firstRank,count:availableCount}:undefined}
          directMarkers showLegend={false} selectedBin={activeBin} onSelect={bin => { setSelectedBin(activeBin === bin ? undefined : bin); setListCollapsed(false); }} />
        <div className="distribution-filter">
          <div className="scoring-scope-control"><span>점수 구간</span>
            <WorkbenchSelect label="점수 구간 선택" value={activeBin === undefined ? "all" : String(activeBin)}
              options={[{ value: "all", label: "전체 구간" },
                ...histogram.counts.flatMap((count, i) => count > 0 ? [{ value: String(i),
                  label: `${scoreText(histogram.edges[i])}–${scoreText(histogram.edges[i + 1])} · ${count.toLocaleString("ko-KR")}건` }] : [])]}
              onChange={value => { setSelectedBin(value === "all" ? undefined : Number(value)); setListCollapsed(false); }} />
          </div>
          {(rankCount<result.row_count||activeBin!==undefined)&&<span className="scoring-scope-legend"><i/> 탐색 관측 수</span>}
          <ScoreMeaning />
        </div>
      </> : <p className="hint">점수 분포 미집계 · 순위별 탐색 가능</p>}
    </section>
    {hasTime && <details key={result.id} className="scoring-timeline-disclosure" onToggle={event=>{if(event.currentTarget.open)setTimelineOpened(true);}}>
      <summary>시간순 탐색</summary>
      {timelineOpened && <ScoringTimeline key={result.id} result={result} presentation={presentation}
        selectedRow={selected?.row_index} selectedTime={selected?.observed_at}
        onSelectObservation={observation=>{setTimelineObservation(observation);setSelectedRow(observation.row_index);setListCollapsed(false);showDetail();}}/>}
    </details>}
    <div className={"scoring-observation-workspace" + (listCollapsed ? " list-collapsed" : "")}>
      {listCollapsed && selected && <div className="scoring-observation-compact-nav" role="group"
        aria-label="관측값 이동">
        <span>{observationSelectionLabel(userSelected)} · {scoreOrder !== undefined ? "점수 순위 " + scoreOrder.toLocaleString("ko-KR") : "시간순 관측값"}
          {" "}/ 전체 {result.row_count.toLocaleString("ko-KR")}건 · 점수 {readable(selected.anomaly_score)}</span>
        <button type="button" className="secondary" disabled={!previousItem}
          onClick={() => previousItem && chooseObservation(previousItem.row_index)}>← 이전 관측값</button>
        <button type="button" className="secondary" disabled={selectedIndex < 0 || loadingMore||(!nextItem&&!canLoadMore)}
          onClick={() => nextItem?chooseObservation(nextItem.row_index):void more(true)}>다음 관측값 →</button>
        {error&&<span role="alert">{error}</span>}
        <button type="button" className="ghost" onClick={returnToList}><ArrowLeft size={15} aria-hidden="true" /> 목록 복귀</button>
      </div>}
      <section className="scoring-observation-list-panel" aria-label="점수순 관측값 목록"
        hidden={listCollapsed}>
        <div className="scoring-observation-list-heading">
          <div className="scoring-observation-list-title">
            <h4>{activeBin === undefined ? "점수 상위 관측값" : "선택 구간 관측값"}</h4>
            <WorkbenchSelect label="관측값 조회 단위" value={String(rowLimit)}
              options={[10,25,50,100].map(n => ({ value:String(n), label:`${n}건씩` }))}
              onChange={value => setRowLimit(Number(value))} />
            {selected && <button type="button" className="ghost" onClick={() => { setListCollapsed(true); showDetail(); }}>
              <Maximize2 size={15} aria-hidden="true" /> 상세 확대</button>}
          </div>
          <p>{availableCount.toLocaleString("ko-KR")}건 · {loaded?.items.length ? `전체 순위 ${(firstRank + 1).toLocaleString("ko-KR")}–${(firstRank + loaded.items.length).toLocaleString("ko-KR")}` : loading ? "조회 중" : "조회 대상 없음"}</p>
          {featureNames.length > 0 && <div className="scoring-scope-control"><span>관심 특성</span>
            <WorkbenchSelect label="관심 특성" value={interestFeature}
              options={[{value:"",label:"선택 안 함"},...featureNames.map(name=>({value:name,label:featureLabel(name,presentation)}))]} onChange={setInterest}/>
          </div>}
          <div className="observation-table-head" aria-hidden="true"><span>순위</span><span>관측값</span><span>이상 점수</span></div>
        </div>
        {loading && <p role="status">관측값 조회 중</p>}
        {error && <div role="alert" className="notice-blocked">
          <strong>관측값 조회 실패</strong>
          <details><summary>오류 진단 정보</summary><p>{error}</p></details>
          {!loaded && <button type="button" className="secondary"
            onClick={() => setRetry(n => n + 1)}>관측값 다시 조회</button>}
        </div>}
        {(!availableCount || loaded && loaded.items.length === 0) && <div className="scoring-empty"><p>현재 범위의 관측값 없음</p><div className="pg-actions">
          {rankCount<result.row_count&&<button className="secondary" onClick={()=>setRankScope({mode:"all"})}>전체 순위</button>}
          {activeBin!==undefined&&<button className="secondary" onClick={()=>setSelectedBin(undefined)}>전체 구간</button>}
        </div></div>}
        <div className="scoring-observation-list">
          {loaded?.items.map((item, index) =>
            <button key={item.row_index} type="button"
              ref={selected?.row_index === item.row_index ? selectedButton : undefined}
              className="surface-button scoring-observation-choice"
              aria-current={selected?.row_index === item.row_index ? "true" : undefined}
              aria-pressed={userSelected && selected?.row_index === item.row_index}
              onClick={() => chooseObservation(item.row_index)}>
              <span className="scoring-observation-rank">{firstRank + index + 1}</span>
              <span className="scoring-observation-identity">
                <strong title={item.observed_at ?? undefined}>{item.observed_at
                  ? formatObservedAt(item.observed_at) : "결과 행 #" + item.row_index.toLocaleString("ko-KR")}</strong>
                {(item.observation_id || item.observed_at) && <small>
                  {item.observation_id ? "관측 ID " + item.observation_id.slice(0, 8) + "… · " : ""}
                  결과 행 #{item.row_index.toLocaleString("ko-KR")}</small>}
                {comparison?.observation.row_index===item.row_index&&<span className="scoring-reference-pill">비교 기준</span>}
                {interestFeature && <small title={interestFeature}>{featureLabel(interestFeature,presentation)} · {typeof item.features[interestFeature] === "number" ? formatFeatureValue(interestFeature,item.features[interestFeature] as number,4,presentation) : "결측값"}</small>}
              </span>
              <span className="scoring-observation-score">
                <strong title={String(item.anomaly_score)}>{summaryScore(item.anomaly_score)}</strong>
              </span><ChevronRight size={14} className="observation-row-chevron" aria-hidden="true" />
            </button>)}
          {loaded?.next_cursor && loaded.items.length < availableCount && <button type="button" className="secondary"
            disabled={loadingMore} onClick={() => void more()}>
            {loadingMore ? "다음 관측값 불러오는 중…" : `관측값 ${Math.min(rowLimit,availableCount-loaded.items.length)}건 추가 조회`}
          </button>}
        </div>
      </section>
      <section className="scoring-observation-detail" ref={detailRef} tabIndex={-1}
        aria-label="현재 표시 중인 관측값 상세">
        {selected && !listCollapsed && <button type="button" className="secondary observation-return"
          onClick={returnToList}>← 관측값 목록</button>}
        {selected
          ? <ObservationInvestigation
              key={result.id + ":" + selected.row_index}
              candidate={selected} result={result} onOpenDataset={onOpenDataset} scoreOrder={scoreOrder}
              model={modelState.model?.id===result.model_revision_id?modelState.model:null}
              modelError={modelState.error||(modelState.model&&modelState.model.id!==result.model_revision_id?"모델 판본 불일치":"")}
              modelRetry={modelState.retry} comparison={comparison}
              onPin={()=>setComparison({observation:selected,rank:scoreOrder})}
              onClearPin={()=>setComparison(null)}
              isDefaultObservation={!userSelected}
              canRun={canRun} canCancel={canCancel} onOpenResource={onOpenResource}
              onTryObservation={onTryObservation ? (features, rowIndex, score) =>
                onTryObservation(features, rowIndex, score, result.id, result.model_revision_id, result.dataset_id) : undefined} />
          : <p className="hint">{loading ? "관측값 상세 조회 중"
            : "관측값 미선택"}</p>}
      </section>
    </div>
    <details className="scoring-result-provenance">
      <summary>분석 정보</summary>
      <EvidenceFacts compact facts={[
        { label: "데이터셋", value: shortIdentifier(result.dataset_id, 8),
          title: result.dataset_id },
        { label: "데이터셋 버전", value: shortIdentifier(result.dataset_version),
          title: result.dataset_version },
        { label: "모델 버전", value: shortIdentifier(result.model_revision_id, 8),
          title: result.model_revision_id },
        { label: "결과 생성", value: new Date(result.created_at).toLocaleString("ko-KR") },
      ]} />
      <dl className="scoring-provenance-identifiers">
          <div><dt>최고 이상 점수</dt><dd>{readable(summary.score_max)}</dd></div>
          <div><dt>평균 이상 점수</dt><dd>{readable(summary.score_mean)}</dd></div>
          <div><dt>데이터셋 ID</dt><dd>{result.dataset_id}</dd></div>
          <div><dt>데이터셋 버전</dt><dd>{result.dataset_version}</dd></div>
          <div><dt>모델 버전 ID</dt><dd>{result.model_revision_id}</dd></div>
          <div><dt>분석 결과 ID</dt><dd>{result.id}</dd></div>
      </dl>
    </details>
  </section>;
}
