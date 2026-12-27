/** 관측 상세의 설명 계산·조회와 특성 비교 경험. */
import type { ReactNode } from "react";
import type { MLResourceKind } from "./PlatformNavigation";
import type { ShapContributionData } from "./explanation-contract";
import { useShapExplanation } from "./useShapExplanation";

export function ScoringFeatureExplanation({ candidate, scoringResultId, modelRevisionId, scoreScale, canRun, canCancel, onOpenResource, children }: {
  candidate: { row_index: number; anomaly_score: number; features: Record<string, number | null> };
  scoringResultId: string; modelRevisionId: string; scoreScale?: string;
  canRun: boolean; canCancel: boolean;
  onOpenResource: (kind: MLResourceKind, id: string) => void;
  children: (attribution: ShapContributionData | null) => ReactNode;
}) {
  const explanation = useShapExplanation({
    source: { scoring_result_id: scoringResultId, row_index: candidate.row_index },
    modelRevisionId, scoreScale, score: candidate.anomaly_score, features: candidate.features,
  }, { canRun, canCancel });
  const { result, job, running, resultLoading, error, cancelled, loading } = explanation;
  return <div className="observation-feature-explanation">
    <div className="observation-feature-heading">
      <h5>특성과 점수</h5>
      <div className="observation-feature-actions">
        {result ? <button type="button" className="ghost" onClick={() => onOpenResource("explanation", result.id)}>기여도 상세 →</button>
          : !running && !resultLoading && !error && !cancelled && <button type="button" className="secondary"
            onClick={() => void explanation.start()}>{canRun ? "기여도 계산" : "기여도 조회"}</button>}
        {explanation.canCancel && <button type="button" className="secondary"
          disabled={explanation.cancelling || explanation.cancelRequested}
          onClick={() => void explanation.cancel()}>{explanation.cancelRequested ? "취소 요청됨" : "계산 취소"}</button>}
      </div>
    </div>
    {running && !error && <p className="muted" role="status">{loading ? "기여도 준비 중" : job?.status === "Queued" ? "기여도 계산 대기 중" : "기여도 계산 중"}</p>}
    {resultLoading && <p role="status">기여도 결과 조회 중</p>}
    {(error || cancelled) && <div role={error ? "alert" : "status"} className="observation-explain-error">
      <p>{error || "기여도 계산 취소"}</p>
      {explanation.canRetry && <button type="button" className="secondary" onClick={explanation.retry}>{explanation.retryLabel}</button>}
    </div>}
    {explanation.noResult && !canRun && <p className="muted">저장된 기여도 결과 없음</p>}
    {children(result?.data ?? null)}
    {result && canRun && <button type="button" className="ghost observation-recompute" disabled={loading}
      onClick={() => void explanation.start(true)}>기여도 재계산</button>}
  </div>;
}
