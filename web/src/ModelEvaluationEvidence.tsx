import { useEffect, useState } from "react";
import { ApiError, formatError, request } from "./api";
import { appliedPolicyLabel, modelEvaluationLabel } from "./analysis-history";
import { EvaluationSummary } from "./EvaluationSummary";
import { EvaluationMetricCells, EvaluationMetricHeaders } from "./PublishedEvaluations";
import { formatRecordedAt, policyModeLabel, scoreDirectionLabel } from "./display-format";
import type { MLResourceKind } from "./PlatformNavigation";
import type { DecisionPolicyRevision, ModelEvaluation, ModelEvaluationPage, ScoringResult } from "./types";

type Failure = { message: string; restricted: boolean };
function failure(cause: unknown): Failure {
  return { message: formatError(cause), restricted: cause instanceof ApiError && [403, 404].includes(cause.status) };
}

function EvidenceFailure({ error, onRetry }: { error: Failure; onRetry: () => void }) {
  return <div role="alert">
    <p>{error.restricted ? "평가 접근 제한" : "평가 조회 실패"} · {error.message}</p>
    <p className="hint">{error.restricted
      ? "이 계정의 열람 권한 또는 결과의 현재 상태를 확인하세요. 모델 제공은 공급자의 비공개 평가를 공개하지 않습니다."
      : "평가 부재로 판단할 수 없습니다. 다시 조회해 주세요."}</p>
    <button type="button" className="secondary" onClick={onRetry}>재조회</button>
  </div>;
}

/** 평가·점수·정책의 불변 참조를 대조한 뒤 실제 조건과 지표만 표시한다. */
function EvaluationEvidenceDetails({ modelId, evaluation, onOpenResource }: {
  modelId: string; evaluation: ModelEvaluation;
  onOpenResource: (kind: MLResourceKind, id: string) => void;
}) {
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<{
    scoring: ScoringResult; policy: DecisionPolicyRevision | null;
  } | null>(null);
  const [error, setError] = useState<Failure | null>(null);
  useEffect(() => {
    let active = true;
    setState(null); setError(null);
    void Promise.all([
      request<ScoringResult>(`/api/ml/scoring/results/${encodeURIComponent(evaluation.scoring_result_id)}`),
      evaluation.policy_revision_id
        ? request<DecisionPolicyRevision>(`/api/ml/policies/${encodeURIComponent(evaluation.policy_revision_id)}`)
        : Promise.resolve(null),
    ]).then(([scoring, policy]) => {
      if (scoring.id !== evaluation.scoring_result_id || scoring.model_revision_id !== modelId ||
        (policy && policy.id !== evaluation.policy_revision_id)) {
        throw new Error("평가·점수·모델의 판본 참조가 일치하지 않습니다. 근거를 표시하지 않습니다.");
      }
      if (active) setState({ scoring, policy });
    }).catch(cause => { if (active) setError(failure(cause)); });
    return () => { active = false; };
  }, [modelId, evaluation.id, revision]);
  if (error) return <EvidenceFailure error={error} onRetry={() => setRevision(value => value + 1)} />;
  if (!state) return <p role="status">평가 상세 조회 중</p>;
  const { scoring, policy } = state;
  const scope = scoring.score_summary.temporal_scope as Record<string, unknown> | undefined;
  const start = scope?.partition === "test" ? scope.calibration_end : scope?.partition === "calibration" ? scope.train_end : null;
  const end = scope?.partition === "calibration" ? scope.calibration_end : null;
  return <div className="md-eval-detail">
    <h4>{scope?.partition === "test" ? "평가 구간 결과" : "선택 평가"}</h4>
    <p className="md-eval-subject">{modelEvaluationLabel(evaluation)}</p>
    <p className="hint">평가 · {formatRecordedAt(evaluation.created_at)}</p>
    <EvaluationSummary evaluation={evaluation} />
    <div className="ml-resource-actions">
      <button type="button" className="secondary" onClick={() => onOpenResource("evaluation", evaluation.id)}>평가 상세 →</button>
      <button type="button" className="secondary" onClick={() => onOpenResource("scoring", scoring.id)}>
        {scope?.partition === "test" ? "평가 구간 결과 →" : "분석 결과 →"}</button>
      {policy && <button type="button" className="secondary" onClick={() => onOpenResource("policy", policy.id)}>판정 기준 →</button>}
    </div>
    <details>
      <summary>분석 및 판정 조건</summary>
      <p>데이터 판본 · {scoring.dataset_id} · {scoring.dataset_version}</p>
      <p>점수화 범위 · {scoring.row_count.toLocaleString("ko-KR")}행 · {scoreDirectionLabel(scoring.score_direction)}</p>
      {scope ? <p>기록된 시간 구간 · {String(scope.partition ?? "미확인")} · 시간 컬럼 {String(scope.timestamp_column ?? "미확인")}
        {typeof start === "string" && ` · ${formatRecordedAt(start)} 이상`}
        {typeof end === "string" && ` · ${formatRecordedAt(end)} 미만`}</p>
        : <p>시간 분할 미기록</p>}
      {scoring.score_summary.training_data_reused === true && <p>학습 데이터와 동일 판본</p>}
      <p>평가 레이블 컬럼 · {scoring.label_column ?? "없음"}</p>
      <p>{policy ? `판정 기준 · ${policyModeLabel(policy.mode)} · 임계값 ${policy.threshold.toLocaleString("ko-KR", { maximumSignificantDigits: 6 })}`
        : "판정 기준 미적용"}</p>
      {policy && scoring.score_direction === "higher_is_more_anomalous" &&
        <p>판정 조건: 이상 점수 ≥ 임계값</p>}
    </details>
    <details className="score-meaning"><summary>평가 범위 정보</summary><p>검토량은 판정 기준 적용 결과이며, 탐지 성능 지표는 평가 레이블 기준입니다. 시간 구간 분리는 시간적 중복 여부를 나타냅니다.</p></details>
  </div>;
}

/** 목록 진입·새로고침에서도 모델의 기존 평가를 소유권 범위 안에서 조회한다. */
export function ModelEvaluationEvidence({ modelId, onOpenResource, supplierEvidenceVisible }: {
  modelId: string; onOpenResource: (kind: MLResourceKind, id: string) => void;
  supplierEvidenceVisible: boolean | null;
}) {
  const [cursor, setCursor] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [selectedId, setSelectedId] = useState("");
  const [state, setState] = useState<{ key: string; page: ModelEvaluationPage | null; error: Failure | null } | null>(null);
  const key = `${modelId}:${cursor ?? ""}:${revision}`;
  useEffect(() => {
    let active = true;
    void request<ModelEvaluationPage>(`/api/ml/models/${encodeURIComponent(modelId)}/evaluations?limit=10` +
      (cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""))
      .then(page => { if (active) setState({ key, page, error: null }); })
      .catch(cause => { if (active) setState({ key, page: null, error: failure(cause) }); });
    return () => { active = false; };
  }, [key]);
  const current = state?.key === key ? state : null;
  const page = current?.page;
  const selected = page?.items.find(item => item.id === selectedId);
  return <section className="md-model-evaluations" aria-label="모델 평가 이력">
    <div className="md-section-title"><div><h3>평가 이력</h3>
      <p>{supplierEvidenceVisible === false ? "내 평가 기록" : "접근 가능한 평가 기록"}</p></div></div>
    {!current && <p role="status" className="muted">평가 목록 조회 중</p>}
    {current?.error && <EvidenceFailure error={current.error} onRetry={() => setRevision(value => value + 1)} />}
    {page && <>
      {!page.items.length ? <p className="md-empty">평가 기록 없음</p> :
        <div className="table-scroll md-eval-scroll" tabIndex={0} role="region" aria-label="평가 이력 비교표">
          <table className="md-eval-table"><thead><tr>
            <th scope="col">데이터</th><th scope="col">판정 기준</th><EvaluationMetricHeaders /><th scope="col">상세</th>
          </tr></thead><tbody>{page.items.map(item => <tr key={item.id} data-selected={selected?.id === item.id}>
            <td className="md-eval-subject"><strong>{item.dataset_name}</strong>
              <small>{formatRecordedAt(item.created_at)}{item.label_coverage === "none" ? " · 레이블 없음" : ""}</small></td>
            <td>{item.policy ? appliedPolicyLabel(item.policy,item.scoring_result_id) : "기준 미적용"}</td>
            <EvaluationMetricCells decision={item.decision_metrics} ranking={item.ranking_metrics}/>
            <td><button type="button" className="secondary" aria-expanded={selected?.id===item.id}
              onClick={() => setSelectedId(id => id===item.id ? "" : item.id)}>{selected?.id===item.id ? "닫기" : "상세"}</button></td>
          </tr>)}</tbody></table>
        </div>}
      {page.items.length > 0 && <p className="md-caption">— 미계산 또는 미정의 · 평가별 데이터 및 기준</p>}
      {selected && <EvaluationEvidenceDetails key={selected.id} modelId={modelId} evaluation={selected} onOpenResource={onOpenResource} />}
      {(cursor || page.next_cursor) && <div className="md-pagination">
        {cursor && <button type="button" className="secondary" onClick={() => { setCursor(null); setSelectedId(""); }}>최근 평가</button>}
        {page.next_cursor && <button type="button" className="secondary" onClick={() => { setCursor(page.next_cursor!); setSelectedId(""); }}>이전 평가</button>}
      </div>}
    </>}
  </section>;
}
