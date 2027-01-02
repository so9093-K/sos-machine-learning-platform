import { useEffect, useState } from "react";
import { describeError, request, type ErrorNotice as Notice } from "./api";
import { ErrorNotice } from "./ErrorNotice";
import { ClassificationResults } from "./ClassificationResults";
import { ScoringObservationExplorer } from "./ScoringObservationExplorer";
import { ValuePredictionResults } from "./ValuePredictionResults";
import { ShapContributionChart } from "./ShapExplanation";
import { explanationSourceMatches, MEDIAN_REPLACEMENT_METHOD, SHAP_METHOD } from "./explanation-contract";
import { SensitivityChart } from "./FeatureSensitivity";
import { ModelAreaNavigation, type MLNavigationContext, type MLResourceKind, type WorkspaceTab } from "./PlatformNavigation";
import type { AnalysisTopic, ModelRevision, ScoringResult, DecisionPolicyRevision, EvaluationRevision, ExplanationResult } from "./types";
import { explanationMethodLabel, formatRecordedAt, scoreDirectionLabel } from "./display-format";
import { ModelDetail } from "./ModelDetail";
import { useModelRevision } from "./ModelInputPreparation";
import { modelFeatureContext } from "./feature-presentation";
import { useModelOffering } from "./ModelOffering";
import { EvaluationSummary } from "./EvaluationSummary";
import { policyConditionLabel, reviewedLabel, useModelNames } from "./analysis-history";
import { useDatasetName, type OpenResource } from "./analysis-resource-ui";

function amount(n: unknown): string {
  return typeof n === "number" && Number.isFinite(n)
    ? n.toLocaleString("ko-KR", { maximumFractionDigits: 5 }) : "미정의";
}
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="ml-resource-field"><dt>{label}</dt><dd>{children}</dd></div>;
}
/** 판본 ID 대신 읽을 수 있는 이름을 보이고, 전체 ID는 링크 title과 기술 근거에 남긴다. */
function ResourceLink({ label, id, onOpen }: { label: string; id: string; onOpen: () => void }) {
  return <button className="secondary resource-link" title={id} onClick={onOpen}>{label} ↗</button>;
}
/** 설명 방법별 출력 계약에 따라 동일한 결과 판본을 표시한다. */
function ExplanationEvidence({ result }: { result: ExplanationResult }) {
  const model = useModelRevision(result.model_revision_id).model;
  const presentation = model?.id === result.model_revision_id ? modelFeatureContext(model) : undefined;
  const supported = result.method === SHAP_METHOD ||
    result.method === MEDIAN_REPLACEMENT_METHOD;
  if (!supported) return <p role="alert">
    설명 방법 미지원 · 계산 결과와 설명 방법 확인
  </p>;
  if (!result.output || typeof result.output !== "object") return <p role="alert">
    설명 결과 없음
  </p>;
  if (!explanationSourceMatches(result)) return <p role="alert">
    설명 대상과 분석 결과 불일치
    다른 분석의 설명으로 표시하지 않습니다.
  </p>;
  if (result.method === MEDIAN_REPLACEMENT_METHOD) {
    const entries = result.output.feature_sensitivities;
    const valid = Array.isArray(entries) && entries.length > 0 && entries.every(item =>
      item && typeof item === "object" &&
      typeof item.feature === "string" && item.feature.length > 0 &&
      typeof item.anomaly_score_delta === "number" && Number.isFinite(item.anomaly_score_delta) &&
      typeof item.score_if_replaced === "number" && Number.isFinite(item.score_if_replaced) &&
      typeof item.reference_median === "number" && Number.isFinite(item.reference_median) &&
      (item.actual_value === null ||
        (typeof item.actual_value === "number" && Number.isFinite(item.actual_value))));
    if (!valid) return <p role="alert">
      특성별 민감도 결과 확인 불가
    </p>;
  }
  return result.method === SHAP_METHOD
    ? <ShapContributionChart presentation={presentation} result={result} headingLevel={3} /> : <SensitivityChart presentation={presentation} result={result} headingLevel={3} />;
}

/** 불변 ID로 직접 조회하므로 목록 첫 페이지나 이전 학습 화면을 요구하지 않는다. */
export function MLResourceDetail({ kind, id, initialObservationRow, onNavigateResult, onOpenResource, onScoring, onTryModel, onTryObservation, canRun, canCancel,
  canManageModel = false, isAdministrator = false, onOpenModelCatalog, onOpenServing, topics = null }: {
  onNavigateResult: (tab: WorkspaceTab, context: MLNavigationContext) => void;
  kind: MLResourceKind; id: string; initialObservationRow?:number; onOpenResource: OpenResource;
  topics?: readonly AnalysisTopic[] | null;
  onScoring: (modelId: string) => void;
  onTryModel: (model: ModelRevision) => void;
  onTryObservation: (modelId: string, datasetId: string, scoringId: string, rowIndex: number) => void;
  canRun: boolean; canCancel: boolean;
  canManageModel?: boolean; isAdministrator?: boolean;
  onOpenModelCatalog: () => void;
  onOpenServing: () => void;
}) {
  const endpoints: Record<MLResourceKind, string> = {
    model: "/api/ml/models", scoring: "/api/ml/scoring/results",
    policy: "/api/ml/policies", evaluation: "/api/ml/evaluations",
    explanation: "/api/ml/explanations",
  };
  const key = kind + ":" + id;
  const [retry, setRetry] = useState(0);
  const [state, setState] = useState<{
    key: string; data: ModelRevision | ScoringResult | DecisionPolicyRevision |
      EvaluationRevision | ExplanationResult | null; error: Notice | null;
  } | null>(null);
  useEffect(() => {
    let active = true;
    setState({ key, data: null, error: null });
    void request<ModelRevision | ScoringResult | DecisionPolicyRevision |
      EvaluationRevision | ExplanationResult>(`${endpoints[kind]}/${encodeURIComponent(id)}`)
      .then(data => { if (active) setState({ key, data, error: null }); })
      .catch(error => { if (active) setState({ key, data: null, error: describeError(error) }); });
    return () => { active = false; };
  }, [key, retry]);
  const current = state?.key === key ? state : null;
  const loaded = current?.data as Partial<ModelRevision> | null | undefined;
  const modelOffering = useModelOffering(kind === "model" ? id : null);
  const canReadCreation = loaded?.creation_evidence_visible === true;
  // 제공받은 모델의 학습 Dataset은 소유자 전용이므로 조회하지 않는다.
  const sourceDatasetId = loaded && "dataset_id" in loaded ? loaded.dataset_id : null;
  const datasetName = useDatasetName(kind === "scoring" || (kind === "model" && canReadCreation)
    ? sourceDatasetId : null);
  const scoringModelId = kind === "scoring" ? (current?.data as ScoringResult | null)?.model_revision_id : null;
  const scoringModelName = useModelNames([scoringModelId ?? null]);
  if (current?.error) return <section className="panel">
    <h2>결과 조회 실패</h2>
    <ErrorNotice title="요청한 결과를 열 수 없습니다" notice={current.error}>
      <p className="hint">다른 계정의 결과이거나 삭제된 결과는 열 수 없습니다. 주소와 접근 권한을 확인하세요.</p>
      <button className="secondary" onClick={() => setRetry(value => value + 1)}>다시 조회</button>
    </ErrorNotice>
  </section>;
  if (!current?.data) return <section className="panel" role="status">결과를 불러오는 중입니다.</section>;
  const data = current.data;
  // 주소의 임의 쿼리 대신 조회한 결과가 참조하는 점수만 전달한다.
  const scoringId = kind === "scoring" ? id : "scoring_result_id" in data ? data.scoring_result_id : undefined;
  // 예측값에는 판정 기준과 평가가 없어 결과 도구를 잇지 않는다.
  const predictsValue = "score_direction" in data && data.score_direction === "predicted_quantity";
  // 화면 제목은 셸이 보이므로 여기서는 생성 시각만 덧붙인다.
  return <section className={kind === "model" ? "ml-resource-detail md-resource" : "panel ml-resource-detail" + (kind === "scoring" ? " scoring-detail" : "")}>
    {scoringId && kind !== "model" && !predictsValue &&
      <ModelAreaNavigation active={kind === "evaluation" ? "evaluations" : kind === "policy" ? "policies" : "scoring"}
        resource={{ kind, id }} context={{ scoringId }}
        onOpenScoring={id => onOpenResource("scoring", id)}
        onNavigate={tab => tab === "scoring" ? onOpenResource("scoring", scoringId) : onNavigateResult(tab, { scoringId })} />}
    {kind !== "model" && kind !== "scoring" && <p className="ml-resource-created">생성 {formatRecordedAt(data.created_at)}</p>}
    {kind === "model" && <ModelDetail key={id} model={data as ModelRevision} topics={topics}
      offeringState={modelOffering} datasetName={canReadCreation ? datasetName || null : null}
      onModelUpdated={model => setState(previous => previous?.key === key ? { ...previous, data: model } : previous)}
      canRun={canRun} canManageModel={canManageModel} isAdministrator={isAdministrator}
      onTryModel={onTryModel} onScoring={onScoring} onOpenResource={onOpenResource}
      onOpenCatalog={onOpenModelCatalog} onOpenServing={onOpenServing} />}
    {kind === "scoring" && (() => {
      const r = data as ScoringResult;
      const Explorer = r.score_direction === "higher_is_more_positive" ? ClassificationResults : ScoringObservationExplorer;
      return <>
        <div className="scoring-detail-context"><strong>{datasetName}</strong><span>{scoringModelName(r.model_revision_id) ?? "모델 조회 중"} · {formatRecordedAt(r.created_at)}</span></div>
        {predictsValue ? <ValuePredictionResults key={r.id} result={r} onTryModel={onTryModel} /> : <Explorer key={r.id} result={r} initialObservationRow={initialObservationRow} canRun={canRun} showHeading={false}
          canCancel={canCancel} onOpenResource={onOpenResource}
          onOpenDataset={datasetId=>onNavigateResult("preview",{datasetId})}
          onSetPolicy={alertFraction=>onNavigateResult("policies",{scoringId:r.id,alertFraction})}
          onTryObservation={rowIndex=>onTryObservation(r.model_revision_id,r.dataset_id,r.id,rowIndex)}
          onTryComparisonObservation={(other,rowIndex)=>onTryObservation(other.model_revision_id,other.dataset_id,other.id,rowIndex)} />}
        <div className="ml-resource-actions">
          <button type="button" className="secondary" onClick={() => onScoring(r.model_revision_id)}>
            이 모델로 다른 입력 분석 →</button>
        </div>
        <details className="ml-resource-evidence">
          <summary>분석 정보</summary>
          <dl className="ml-resource-fields">
            <Field label="모델 버전"><ResourceLink label="모델 버전 상세" id={r.model_revision_id}
              onOpen={() => onOpenResource("model", r.model_revision_id)} /></Field>
            <Field label="데이터셋 ID · 버전">{r.dataset_id} · {r.dataset_version}</Field>
            <Field label="분석 결과 ID">{r.id}</Field>
            <Field label={predictsValue ? "최대 예측" : "최고 점수"}>{amount(r.score_summary.score_max)}</Field>
            <Field label={predictsValue ? "평균 예측" : "평균 점수"}>{amount(r.score_summary.score_mean)}</Field>
            <Field label="입력 특성">{r.feature_names.join(", ")}</Field>
            {!predictsValue && <Field label="점수 방향">{scoreDirectionLabel(r.score_direction)}</Field>}
            <Field label={predictsValue ? "실제값" : "정답 레이블"}>{r.label_column ?? "없음"}</Field>
            {typeof r.ranking_metrics?.average_precision === "number" &&
              <Field label="Average Precision">{amount(r.ranking_metrics.average_precision)}</Field>}
            {typeof r.ranking_metrics?.roc_auc === "number" &&
              <Field label="ROC-AUC">{amount(r.ranking_metrics.roc_auc)}</Field>}
          </dl>
        </details>
      </>;
    })()}
    {kind === "policy" && (() => {
      const r = data as DecisionPolicyRevision;
      return <>
        <dl className="ml-resource-fields">
          <Field label="판정 기준">{policyConditionLabel(r)}</Field>
          <Field label="적용 임계값">{amount(r.threshold)}</Field>
          <Field label="실제 검토 대상">{reviewedLabel(r.decision_summary)}</Field>
          <Field label="기준 점수 결과"><ResourceLink label="점수 결과 상세" id={r.scoring_result_id}
            onOpen={() => onOpenResource("scoring", r.scoring_result_id)} /></Field>
        </dl>
        {r.mode === "quantile" && <p className="hint">상위 비율은 목표입니다. 점수에 동점이 있으면 실제 검토 비율과 다를 수 있습니다.</p>}
      </>;
    })()}
    {kind === "evaluation" && (() => {
      const r = data as EvaluationRevision;
      return <>
        <EvaluationSummary evaluation={r} />
        <div className="ml-resource-actions">
          <ResourceLink label="평가한 점수 결과" id={r.scoring_result_id}
            onOpen={() => onOpenResource("scoring", r.scoring_result_id)} />
          {r.policy_revision_id && <ResourceLink label="적용한 판정 기준" id={r.policy_revision_id}
            onOpen={() => onOpenResource("policy", r.policy_revision_id!)} />}
        </div>
        <p className="hint">레이블·분모가 없거나 불충분한 지표는 미정의입니다. 동일 점수로 정한 임계값의 평가를 독립 검증 성능으로 해석하지 마세요.</p>
      </>;
    })()}
    {kind === "explanation" && (() => {
      const r = data as ExplanationResult;
      return <>
        <dl className="ml-resource-fields">
          <Field label="방법">{explanationMethodLabel(r.method)}</Field>
          {r.scoring_result_id ? <Field label="출처"><ResourceLink label="점수 결과 상세"
            id={r.scoring_result_id} onOpen={() => onOpenResource("scoring", r.scoring_result_id!)} /></Field>
            : <Field label="출처">{r.playground_job_id ? <ResourceLink label="입력 실험 기록" id={r.playground_job_id}
              onOpen={() => onNavigateResult("ml-jobs", { mlJobId: r.playground_job_id! })} /> : "출처 없음"}</Field>}
          <Field label="모델 버전"><ResourceLink label="모델 버전 상세" id={r.model_revision_id}
            onOpen={() => onOpenResource("model", r.model_revision_id)} /></Field>
          {r.row_index !== null && r.row_index !== undefined &&
            <Field label="결과 내부 행 번호">{r.row_index}</Field>}
        </dl>
        <ExplanationEvidence result={r} />
        {r.scoring_result_id && <p className="hint">결과 행 번호: 분석 결과 내 순서 · 원본 관측값 ID와 별도</p>}
      </>;
    })()}
  </section>;
}

