import { useEffect, useState } from "react";
import { describeError, type ErrorNotice as Notice } from "./api";
import { ErrorNotice } from "./ErrorNotice";
import { policyConditionLabel, policyMetrics, policySourceName } from "./analysis-history";
import { formatRecordedAt } from "./display-format";
import { scoreText } from "./ScoreDistribution";
import { usePagedList } from "./usePagedList";
import type { AppliedPolicy, ScoringResult } from "./types";

export function useAppliedPolicies(scoringId: string) {
  const list = usePagedList<AppliedPolicy>(
    `/api/ml/scoring/results/${encodeURIComponent(scoringId)}/policies?limit=50`, item => item.policy.id);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<Notice | null>(null);
  async function run(read: () => Promise<void>) {
    try { await read(); setLoaded(true); setError(null); }
    catch (cause) { setError(describeError(cause)); }
  }
  return { items: list.items, nextCursor: list.nextCursor, loaded, error,
    refresh: () => run(list.refresh), loadMore: () => run(list.loadMore) };
}

const relationNotes: Record<string, string> = {
  same_scoring_result: "동일 데이터 평가",
  distinct_calibration_test_time_ranges: "시간 구간 비중복",
  different_scoring_result_disjointness_unverified: "데이터 중복 미확인",
};

const count = (value:unknown) => typeof value==="number" && Number.isFinite(value)
  ? value.toLocaleString("ko-KR")+"건" : "—";
const rate = (value:unknown) => typeof value==="number" && Number.isFinite(value)
  ? (value*100).toLocaleString("ko-KR",{maximumSignificantDigits:4})+"%" : "—";

/** 같은 점수의 실제 검토량과 평가 지표를 조건별로 비교한다. 다른 점수의 산정량을 가져오지 않는다. */
export function PolicyComparison({ scoring, policies, onOpenResult, onEvaluate, evaluationBusy }: {
  scoring: ScoringResult;
  policies: ReturnType<typeof useAppliedPolicies>;
  onOpenResult: (kind: "policy" | "evaluation" | "scoring", id: string) => void;
  onEvaluate?: (id:string)=>void;
  evaluationBusy?:boolean;
}) {
  const { items, loaded, error, nextCursor, refresh, loadMore } = policies;
  useEffect(() => { void refresh(); }, [scoring.id]);
  const labeled = Boolean(scoring.label_column);
  return <section className="policy-comparison" aria-labelledby="policy-comparison-heading">
    <div className="policy-comparison-heading"><h4 id="policy-comparison-heading">판정 기준 비교</h4>
      <span className="muted">{items.length.toLocaleString("ko-KR")}개 기준 · 전체 {scoring.row_count.toLocaleString("ko-KR")}건</span>
      <button type="button" className="ghost" onClick={()=>void refresh()}>새로고침</button></div>
    {error && <ErrorNotice title="판정 기준 조회 실패" notice={error}>
      <button type="button" className="secondary" onClick={() => void refresh()}>다시 조회</button>
    </ErrorNotice>}
    {!loaded && !error && <p role="status">판정 기준 조회 중</p>}
    {loaded && !items.length && <p className="muted">저장된 판정 기준 없음</p>}
    {items.length > 0 && <div className={"policy-comparison-list"+(labeled?" has-labels":"")}>
      {items.map(({ policy, review, evaluation, source }) => {
        const metrics = policyMetrics(evaluation, scoring);
        const relation = evaluation?.decision_metrics.policy_reference_relation;
        const alertRate=review.alert_rate;
        return <article key={policy.id} className="policy-comparison-row">
          <div className="policy-condition">
            <button type="button" className="ghost policy-condition-link" onClick={()=>onOpenResult("policy",policy.id)}>{policyConditionLabel(policy)} →</button>
            <span>경계 <strong title={String(policy.threshold)}>{scoreText(policy.threshold)}</strong> · {formatRecordedAt(policy.created_at)}</span>
            {policy.scoring_result_id!==scoring.id&&(source
              ? <button type="button" className="ghost" onClick={()=>onOpenResult("scoring",policy.scoring_result_id)}>{policySourceName(source)} ↗</button>
              : <span>별도 산정 분석</span>)}
          </div>
          <div className="policy-review-amount">
            <span>실제 검토량</span>
            <div><strong>{count("predicted_positive" in review ? review.predicted_positive : review.predicted_anomalies)}</strong><b>{rate(alertRate)}</b></div>
            {typeof alertRate==="number"&&Number.isFinite(alertRate)&&alertRate>=0&&alertRate<=1&&
              <span className="policy-review-bar" role="img" aria-label={"검토 비율 "+rate(alertRate)}><i style={{width:alertRate*100+"%"}}/></span>}
          </div>
          {labeled && <div className="policy-evaluation-metrics">
            {typeof metrics==="string"?<span className="muted">{metrics}</span>:<>
              <div><span>정밀도</span><strong>{metrics.precision}</strong></div>
              <div><span>재현율</span><strong>{metrics.recall}</strong></div>
              {evaluation&&<small>포착 {count(evaluation.decision_metrics.true_positives)} · 누락 {count(evaluation.decision_metrics.false_negatives)}</small>}
            </>}
          </div>}
          <div className="policy-comparison-actions">
            {evaluation?<button type="button" className="secondary" onClick={()=>onOpenResult("evaluation",evaluation.id)}>{labeled?"평가 상세":"적용 상세"} →</button>
             : onEvaluate?<button type="button" className="secondary" disabled={evaluationBusy} onClick={()=>onEvaluate(policy.id)}>평가 설정 →</button>:null}
            {typeof relation==="string"&&relationNotes[relation]&&<small>{relationNotes[relation]}</small>}
          </div>
        </article>;
      })}
    </div>}
    {items.length>0&&<details className="score-meaning"><summary>비교 지표 정보</summary><p>상위 비율은 기준 산정 시 목표 비율이며, 실제 검토량은 현재 분석에 적용한 값입니다. 정밀도·재현율은 평가 레이블 기준입니다.</p></details>}
    {nextCursor && <button type="button" className="secondary" onClick={() => void loadMore()}>이전 판정 기준 조회</button>}
  </section>;
}
