/** 독립 Scoring 결과는 점수 분포와 실제 관측값을 한 문맥에서 탐구한다. */
import { useEffect, useRef, useState } from "react";
import { formatError, request } from "./api";
import { ScoreDistribution, scoreText } from "./ScoreDistribution";
import { verifiedScoreHistogram, histogramBinStart } from "./score-distribution";
import { EvidenceFacts } from "./EvidenceFacts";
import { formatObservedAt } from "./display-format";
import { ObservationInvestigation } from "./ObservationInvestigation";
import type { MLResourceKind } from "./PlatformNavigation";
import type { ScoringObservations, ScoringResult } from "./types";

export function observationPageSize(width: number) {
  return width <= 650 ? 10 : 25;
}

export function observationNeedsScroll(stacked: boolean, top: number, height: number) {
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
  return number === null ? "근거 없음" : number.toFixed(3);
}
function readable(value: unknown): string {
  const number = finiteNumber(value);
  return number === null ? "근거 없음" : number.toLocaleString("ko-KR", { maximumFractionDigits: 6 });
}

/** 최초 상위 관측값의 기본 표시와 명시적 사용자 선택을 구별한다. */
export function observationSelectionLabel(userSelected: boolean): string {
  return userSelected ? "현재 선택" : "기본 표시";
}

export function ScoringObservationExplorer({ result, canRun, canCancel, onOpenResource, onTryObservation,
  showHeading = true }: {
  result: ScoringResult;
  /** 화면 제목이 이미 점수 결과일 때는 같은 제목을 반복하지 않는다. */
  showHeading?: boolean;
  canRun: boolean;
  canCancel: boolean;
  onOpenResource: (kind: MLResourceKind, id: string) => void;
  onTryObservation?: (
    features: Record<string, number | null>, rowIndex: number, score: number,
    scoringResultId: string, modelRevisionId: string, datasetId: string,
  ) => string | null;
}) {
  const [loaded, setLoaded] = useState<ScoringObservations | null>(null);
  const [selectedRow, setSelectedRow] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [selectedBin, setSelectedBin] = useState<number | undefined>();
  const [rowLimit, setRowLimit] = useState(() =>
    observationPageSize(typeof window === "undefined" ? Infinity : window.innerWidth));
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const pendingMore = useRef(false);
  const pageRequest = useRef(0);
  const selectedButton = useRef<HTMLButtonElement>(null);
  const detailRef = useRef<HTMLElement>(null);
  const summary = result.score_summary as Record<string, unknown>;
  const scope = summary.temporal_scope && typeof summary.temporal_scope === "object"
    ? summary.temporal_scope as Record<string, unknown> : null;
  const partitionLabel = scope?.partition === "test" ? "Test 시간 구간"
    : scope?.partition === "calibration" ? "판정 기준 산정 시간 구간"
    : scope?.partition === "train" ? "학습 시간 구간" : null;
  const selected = loaded?.items.find(item => item.row_index === selectedRow) ??
    (selectedRow === null ? loaded?.items[0] : undefined);
  const userSelected = selectedRow !== null && selected?.row_index === selectedRow;
  const selectedScore = finiteNumber(selected?.anomaly_score);
  const histogram = verifiedScoreHistogram(summary, result.row_count);
  const activeBin = histogram && selectedBin !== undefined && histogram.counts[selectedBin] > 0 ? selectedBin : undefined;
  const firstRank = histogram && activeBin !== undefined ? histogramBinStart(histogram.counts, activeBin) : 0;
  const availableCount = histogram && activeBin !== undefined ? histogram.counts[activeBin] : result.row_count;
  const scoreOrder = selected && loaded
    ? firstRank + loaded.items.findIndex(item => item.row_index === selected.row_index) + 1 : undefined;
  const binLabel = histogram && activeBin !== undefined
    ? scoreText(histogram.edges[activeBin]) + "–" + scoreText(histogram.edges[activeBin + 1]) : "";
  // 상세 분석에 넓은 공간이 필요할 때 사용자가 목록을 접는다. 자동으로 숨기지 않는다.
  const [listCollapsed, setListCollapsed] = useState(false);
  const loadedItems = loaded?.items ?? [];
  const selectedIndex = selected ? loadedItems.findIndex(item => item.row_index === selected.row_index) : -1;
  const previousItem = selectedIndex > 0 ? loadedItems[selectedIndex - 1] : null;
  const nextItem = selectedIndex >= 0 ? loadedItems[selectedIndex + 1] ?? null : null;

  useEffect(() => {
    pageRequest.current += 1;
    let active = true;
    setLoaded(null); setSelectedRow(null); setLoading(true); setError("");
    void request<ScoringObservations>(
      "/api/ml/scoring/results/" + encodeURIComponent(result.id) + "/observations?limit=" + Math.min(rowLimit, availableCount || rowLimit) + "&start_rank=" + firstRank,
    ).then(page => {
      if (!active) return;
      if (page.result_id !== result.id) throw new Error("조회 결과 판본이 일치하지 않습니다.");
      setLoaded(page);
    }).catch(cause => { if (active) setError(formatError(cause)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [result.id, retry, rowLimit, firstRank, availableCount]);

  function showDetail() {
    window.requestAnimationFrame(() => {
      const detail = detailRef.current;
      if (!detail) return;
      const stacked = window.matchMedia("(max-width: 1080px)").matches;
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
    setSelectedRow(rowIndex);
    showDetail();
  }

  function returnToList() {
    setListCollapsed(false);
    window.requestAnimationFrame(() => {
      const row = selectedButton.current;
      if (!row) return;
      row.focus({ preventScroll: true });
      row.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
  }

  async function more() {
    if (!loaded?.next_cursor || pendingMore.current || loaded.items.length >= availableCount) return;
    const generation = pageRequest.current;
    pendingMore.current = true; setLoadingMore(true); setError("");
    try {
      const next = await request<ScoringObservations>(
        "/api/ml/scoring/results/" + encodeURIComponent(result.id) +
        "/observations?limit=" + Math.min(rowLimit, availableCount - loaded.items.length) + "&cursor=" + encodeURIComponent(loaded.next_cursor),
      );
      if (next.result_id !== result.id) throw new Error("조회 결과 판본이 변경됐습니다.");
      if (generation !== pageRequest.current) return;
      setLoaded(previous => previous?.result_id === result.id ? {
        ...next, items: [...previous.items,
          ...next.items.filter(item => !previous.items.some(old => old.row_index === item.row_index))],
      } : previous);
    } catch (cause) { if (generation === pageRequest.current) setError(formatError(cause)); }
    finally { pendingMore.current = false; setLoadingMore(false); }
  }

  return <section className="scoring-observation-explorer" aria-label="모델 적용 분석 결과">
    {showHeading && <header className="scoring-workspace-heading">
      <h3>점수 결과</h3>
    </header>}
    {partitionLabel && <p className="scoring-scope">계산 범위 · {partitionLabel} · {result.row_count.toLocaleString("ko-KR")}건</p>}
    {summary.training_data_reused === true && <p className="hint">학습에 사용한 데이터와 같은 버전입니다. 독립 검증 데이터의 성능을 나타내지 않습니다.</p>}
    <div className="scoring-result-summary" aria-label="분석 결과 요약">
      <div><span>분석 대상</span><strong>{result.row_count.toLocaleString("ko-KR")}건</strong></div>
      <div><span>최고 이상 점수</span><strong title={readable(summary.score_max)}>{summaryScore(summary.score_max)}</strong></div>
      <div><span>평균 이상 점수</span><strong title={readable(summary.score_mean)}>{summaryScore(summary.score_mean)}</strong></div>
    </div>
    <p className="scoring-result-interpretation"><small>이상 점수 순위 · 판정 기준 미적용. 점수는 사건 발생 확률을 뜻하지 않습니다.</small></p>
    <section className="scoring-distribution" aria-label="전체 이상 점수 분포">
      {histogram ? <>
        <ScoreDistribution histogram={histogram} label="전체 관측값의 점수 분포"
          markers={selectedScore !== null ? [{ label: userSelected ? "선택한 관측값" : "미리보기", score: selectedScore }] : []}
          selectedBin={activeBin} onSelect={bin => { setSelectedBin(bin); setListCollapsed(false); }} />
        <div className="distribution-filter">
          <label>관측값 탐색 <select aria-label="점수 구간 선택" value={activeBin ?? "all"} onChange={e => { setSelectedBin(e.target.value === "all" ? undefined : Number(e.target.value)); setListCollapsed(false); }}>
            <option value="all">전체 · 높은 점수부터</option>
            {histogram.counts.map((count, i) => count > 0 && <option key={i} value={i}>{scoreText(histogram.edges[i])}–{scoreText(histogram.edges[i + 1])} · {count.toLocaleString("ko-KR")}건</option>)}
          </select></label>
          <p>{activeBin === undefined ? "분포의 구간을 선택해 해당 관측값을 탐색할 수 있습니다." : binLabel + " · " + availableCount.toLocaleString("ko-KR") + "건"}</p>
        </div></> : <p className="hint">점수 분포 기록이 없습니다. 관측값 목록은 탐색할 수 있습니다.</p>}
    </section>
    <div className={"scoring-observation-workspace" + (listCollapsed ? " list-collapsed" : "")}>
      {listCollapsed && selected && <div className="scoring-observation-compact-nav" role="group"
        aria-label="관측값 이동">
        <span>{observationSelectionLabel(userSelected)} · 점수순 {scoreOrder?.toLocaleString("ko-KR")}번째
          {" "}/ 전체 {result.row_count.toLocaleString("ko-KR")}건 · 점수 {readable(selected.anomaly_score)}</span>
        <button type="button" className="secondary" disabled={!previousItem}
          onClick={() => previousItem && chooseObservation(previousItem.row_index)}>← 이전 관측값</button>
        <button type="button" className="secondary" disabled={!nextItem}
          onClick={() => nextItem && chooseObservation(nextItem.row_index)}>다음 관측값 →</button>
        <button type="button" className="ghost" onClick={returnToList}>목록 복귀</button>
      </div>}
      <section className="scoring-observation-list-panel" aria-label="점수순 관측값 목록"
        hidden={listCollapsed}>
        <div className="scoring-observation-list-heading">
          <div className="scoring-observation-list-title">
            <h4>{activeBin === undefined ? "점수 상위 관측값" : "선택 구간 관측값"}</h4>
            <label className="observation-page-size">조회 단위
              <select aria-label="관측값 조회 단위" value={rowLimit} onChange={event => setRowLimit(Number(event.target.value))}>
                {[10, 25, 50, 100].map(n => <option key={n} value={n}>{n}건</option>)}
              </select>
            </label>
            {selected && <button type="button" className="ghost" onClick={() => { setListCollapsed(true); showDetail(); }}>
              상세 확대</button>}
          </div>
          <p>{activeBin === undefined ? "전체" : "선택 구간"} {availableCount.toLocaleString("ko-KR")}건 ·
            {loaded ? ` 순위 ${(firstRank + 1).toLocaleString("ko-KR")}–${(firstRank + loaded.items.length).toLocaleString("ko-KR")}` : " 조회 중"}</p>
          {selected && <p className="scoring-observation-current" role="status">
            {observationSelectionLabel(userSelected)} · 점수순 {scoreOrder?.toLocaleString("ko-KR")}번째 ·
            결과 행 #{selected.row_index.toLocaleString("ko-KR")} · 점수 {readable(selected.anomaly_score)}
          </p>}
        </div>
        {loading && <p role="status">점수가 높은 관측값을 불러오는 중입니다.</p>}
        {error && <div role="alert" className="notice-blocked">
          <strong>관측값 조회를 완료하지 못했습니다.</strong>
          <details><summary>오류 진단 정보</summary><p>{error}</p></details>
          {!loaded && <button type="button" className="secondary"
            onClick={() => setRetry(n => n + 1)}>관측값 다시 조회</button>}
        </div>}
        {loaded && loaded.items.length === 0 && <p>조회할 관측값이 없습니다.</p>}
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
                  {item.observation_id ? "관측치 ID " + item.observation_id.slice(0, 8) + "… · " : ""}
                  결과 행 #{item.row_index.toLocaleString("ko-KR")}</small>}
              </span>
              <span className="scoring-observation-score">
                <small>점수</small>
                <strong>{readable(item.anomaly_score)}</strong>
              </span>
            </button>)}
          {loaded?.next_cursor && loaded.items.length < availableCount && <button type="button" className="secondary"
            disabled={loadingMore} onClick={() => void more()}>
            {loadingMore ? "다음 관측값 불러오는 중…" : `관측값 ${rowLimit}건 추가 조회`}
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
              candidate={selected} scoreOrder={scoreOrder} scoringResultId={result.id}
              isDefaultObservation={!userSelected}
              modelRevisionId={result.model_revision_id}
              canRun={canRun} canCancel={canCancel} onOpenResource={onOpenResource}
              onTryObservation={onTryObservation ? (features, rowIndex, score) =>
                onTryObservation(features, rowIndex, score, result.id, result.model_revision_id, result.dataset_id) : undefined} />
          : <p className="hint">{loading ? "관측값 상세를 준비하고 있습니다."
            : "선택한 관측값이 없습니다. 조회 가능한 관측값을 확인해 주세요."}</p>}
      </section>
    </div>
    <details className="scoring-result-provenance">
      <summary>결과 식별자</summary>
      <EvidenceFacts compact facts={[
        { label: "Dataset", value: shortIdentifier(result.dataset_id, 8),
          title: result.dataset_id },
        { label: "Dataset 판본", value: shortIdentifier(result.dataset_version),
          title: result.dataset_version },
        { label: "모델 판본", value: shortIdentifier(result.model_revision_id, 8),
          title: result.model_revision_id },
        { label: "결과 생성", value: new Date(result.created_at).toLocaleString("ko-KR") },
      ]} />
      <dl className="scoring-provenance-identifiers">
          <div><dt>Dataset ID</dt><dd>{result.dataset_id}</dd></div>
          <div><dt>Dataset 판본</dt><dd>{result.dataset_version}</dd></div>
          <div><dt>Model Revision</dt><dd>{result.model_revision_id}</dd></div>
          <div><dt>Scoring Result</dt><dd>{result.id}</dd></div>
      </dl>
    </details>
  </section>;
}
