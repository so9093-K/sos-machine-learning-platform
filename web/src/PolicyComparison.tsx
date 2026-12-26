import { useEffect, useState } from "react";
import { describeError, type ErrorNotice as Notice } from "./api";
import { ErrorNotice } from "./ErrorNotice";
import { policyConditionLabel, policyMetrics, reviewedLabel } from "./analysis-history";
import { formatRecordedAt } from "./display-format";
import { usePagedList } from "./usePagedList";
import type { AppliedPolicy, ScoringResult } from "./types";

/** 점수 결과로 범위를 제한해 조회하므로 다른 점수의 기준이 페이지를 차지하지 않는다. */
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
  distinct_calibration_test_time_ranges: "시간 구간 겹치지 않음",
  different_scoring_result_disjointness_unverified: "데이터 중복 미확인",
};

/** 같은 점수에 적용한 판정 기준을 검토량과 포착의 관계로 비교한다.
 *
 *  검토량은 항상 이 점수에 적용한 값이다. 기준을 만든 점수는 따로 표시해 재사용한 기준의 목표 비율을
 *  이 점수의 비율로 읽지 않게 한다.
 */
export function PolicyComparison({ scoring, policies, onOpenResult }: {
  scoring: ScoringResult;
  policies: ReturnType<typeof useAppliedPolicies>;
  onOpenResult: (kind: "policy" | "evaluation" | "scoring", id: string) => void;
}) {
  const { items, loaded, error, nextCursor, refresh, loadMore } = policies;
  useEffect(() => { void refresh(); }, [scoring.id]);
  return <section className="policy-comparison" aria-labelledby="policy-comparison-heading">
    <h4 id="policy-comparison-heading">판정 기준 비교</h4>
    {error && <ErrorNotice title="판정 기준 비교를 조회하지 못했습니다" notice={error}>
      <button type="button" className="secondary" onClick={() => void refresh()}>다시 조회</button>
    </ErrorNotice>}
    {!loaded && !error && <p role="status">판정 기준 조회 중…</p>}
    {loaded && !items.length && <p className="muted">저장된 판정 기준 없음</p>}
    {items.length > 0 && <>
      <div className="table-scroll" tabIndex={0} role="region" aria-label="판정 기준 비교 표"><table>
        <thead><tr><th>판정 기준</th><th>임계값</th><th>실제 검토 대상</th><th>정밀도</th><th>재현율</th>
          <th>기준을 만든 점수</th><th>상세</th></tr></thead>
        <tbody>{items.map(({ policy, review, evaluation }) => {
          const metrics = policyMetrics(evaluation, scoring);
          const relation = evaluation?.decision_metrics.policy_reference_relation;
          return <tr key={policy.id}>
            <td>{policyConditionLabel(policy)}<small>{formatRecordedAt(policy.created_at)}</small></td>
            <td>{policy.threshold.toLocaleString("ko-KR", { maximumFractionDigits: 5 })}</td>
            <td><div className="policy-review-amount"><strong>{reviewedLabel(review)}</strong>
              {typeof review.alert_rate === "number" && Number.isFinite(review.alert_rate) && review.alert_rate >= 0 && review.alert_rate <= 1 &&
                <span className="policy-review-bar" aria-hidden="true"><i style={{ width: review.alert_rate * 100 + "%" }} /></span>}</div></td>
            {typeof metrics === "string" ? <td colSpan={2} className="policy-comparison-absent">{metrics}</td>
              : <><td>{metrics.precision}</td><td>{metrics.recall}</td></>}
            <td>{policy.scoring_result_id === scoring.id ? "이 점수"
              : <button type="button" className="secondary resource-link" title={policy.scoring_result_id}
                onClick={() => onOpenResult("scoring", policy.scoring_result_id)}>다른 점수 ↗</button>}
              {typeof relation === "string" && relationNotes[relation] && <small>{relationNotes[relation]}</small>}</td>
            <td><div className="policy-comparison-actions">
              <button type="button" className="secondary" onClick={() => onOpenResult("policy", policy.id)}>기준</button>
              {evaluation && <button type="button" className="secondary"
                onClick={() => onOpenResult("evaluation", evaluation.id)}>평가</button>}
            </div></td>
          </tr>;
        })}</tbody>
      </table></div>
      <details className="score-meaning"><summary>비교 지표 정보</summary><p>상위 비율은 기준 산정 시 목표 비율이며, 실제 검토량은 적용 대상 점수에서 계산한 판정 결과입니다. 정밀도·재현율은 평가 레이블 기준입니다.</p></details>
    </>}
    {nextCursor && <button type="button" className="secondary" onClick={() => void loadMore()}>이전 판정 기준 조회</button>}
  </section>;
}
