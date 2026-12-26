import { useOfferedModels } from "./useOfferedModels";
import { useEffect, useState } from "react";
import { describeError, formatError, request, type ErrorNotice as Notice } from "./api";
import { ErrorNotice } from "./ErrorNotice";
import { usePagedJobs } from "./usePagedJobs";
import { MLScoringPanel } from "./MLScoringPanel";
import { FeatureResultDetails } from "./FeatureResultDetails";
import { ScoringObservationExplorer } from "./ScoringObservationExplorer";
import { ShapContributionChart } from "./ShapExplanation";
import { SensitivityChart } from "./FeatureSensitivity";
import { MLDecisionPanel, type DecisionView } from "./MLDecisionPanel";
import { ModelAreaNavigation, type MLNavigationContext, type MLResourceKind, type WorkspaceTab } from "./PlatformNavigation";
import type {
  AnalysisTopic, Dataset, ModelRevision, ScoringResult, DecisionPolicyRevision, EvaluationRevision,
  ExplanationResult,
} from "./types";
import {
  algorithmLabel, explanationMethodLabel, formatRecordedAt, jobStatusLabel, modelVersionLabel,
  scoreDirectionLabel,
} from "./display-format";
import { ModelServingPanel } from "./ModelServingPanel";
import { ModelCreationEvidence, modelCreatedLabel, modelImportSource } from "./ModelCreationEvidence";
import { ModelEvaluationEvidence } from "./ModelEvaluationEvidence";
import { canApplyModel, ModelOfferingPanel, modelAvailableForNewWork, useModelOffering } from "./ModelOffering";
import { EvaluationSummary } from "./EvaluationSummary";
import {
  jobConditionLabel, jobModelId, policyConditionLabel, reviewedLabel, useEvaluationPolicies, useModelNames,
} from "./analysis-history";

type OpenResource = (kind: MLResourceKind, id: string) => void;
const resultConfig = {
  policy: { title: "판정 기준", api: "/api/ml/policies", field: "policy_revision_id" },
  evaluation: { title: "평가", api: "/api/ml/evaluations", field: "evaluation_revision_id" },
  explanation: { title: "설명", api: "/api/ml/explanations", field: "explanation_result_id" },
} as const;

function amount(n: unknown): string {
  return typeof n === "number" && Number.isFinite(n)
    ? n.toLocaleString("ko-KR", { maximumFractionDigits: 5 }) : "미정의";
}
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="ml-resource-field"><dt>{label}</dt><dd>{children}</dd></div>;
}
function shortId(id: string): string {
  return id.length > 12 ? id.slice(0, 8) + "…" : id;
}
/** 판본 ID 대신 읽을 수 있는 이름을 보이고, 전체 ID는 링크 title과 기술 근거에 남긴다. */
function ResourceLink({ label, id, onOpen }: { label: string; id: string; onOpen: () => void }) {
  return <button className="secondary resource-link" title={id} onClick={onOpen}>{label} ↗</button>;
}
/** 결과가 가리키는 Dataset 이름을 조회한다. 조회할 수 없으면 짧은 ID로 표시한다. */
function useDatasetName(id: string | null | undefined): string {
  const [name, setName] = useState<{ id: string; name: string } | null>(null);
  useEffect(() => {
    if (!id) return;
    let active = true;
    void request<Dataset>(`/api/datasets/${encodeURIComponent(id)}`)
      .then(value => { if (active) setName({ id, name: value.name }); })
      .catch(() => { if (active) setName({ id, name: shortId(id) }); });
    return () => { active = false; };
  }, [id]);
  if (!id) return "";
  return name?.id === id ? name.name : shortId(id);
}

/** 설명 결과의 외부 출처와 실제 계산 입력 출처가 정확히 하나로 일치해야 한다. */
export function explanationSourceMatches(result: ExplanationResult): boolean {
  const scoringId = result.scoring_result_id ?? null;
  const playgroundId = result.playground_job_id ?? null;
  const row = result.row_index ?? null;
  if ((scoringId === null) === (playgroundId === null)) return false;
  if (scoringId !== null) {
    return row !== null && result.output.scoring_result_id === scoringId &&
      result.output.row_index === row && result.output.playground_job_id == null;
  }
  return row === null && result.output.playground_job_id === playgroundId &&
    result.output.scoring_result_id == null && result.output.row_index == null;
}

/** 설명 방법별 출력 계약에 따라 동일한 결과 판본을 표시한다. */
export function ExplanationEvidence({ result }: { result: ExplanationResult }) {
  const supported = result.method === "permutation_shap_median_v1" ||
    result.method === "median_reference_feature_replacement";
  if (!supported) return <p role="alert">
    이 설명 방법의 결과 표시는 아직 지원하지 않습니다. 계산 결과의 판본과 방법을 확인하세요.
  </p>;
  if (!result.output || typeof result.output !== "object" ||
      result.method !== result.output.method) return <p role="alert">
    설명 결과의 방법과 계산 근거가 일치하지 않습니다. 내용을 표시하지 않습니다.
  </p>;
  // 불변 Explanation 결과의 외부 식별자와 계산 근거 안의 식별자가 일치해야 한다.
  if (!explanationSourceMatches(result) ||
      result.output.model_revision_id !== result.model_revision_id) return <p role="alert">
    설명 결과의 Scoring·모델·관측 행 판본이 계산 근거와 일치하지 않습니다.
    다른 분석의 설명으로 표시하지 않습니다.
  </p>;
  if (result.method === "median_reference_feature_replacement") {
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
      치환 민감도의 Feature별 계산 근거가 없거나 유효하지 않습니다. 결과를 표시하지 않습니다.
    </p>;
  }
  return result.method === "permutation_shap_median_v1"
    ? <ShapContributionChart result={result} headingLevel={3} /> : <SensitivityChart result={result} headingLevel={3} />;
}

/** 불변 ID로 직접 조회하므로 목록 첫 페이지나 이전 학습 화면을 요구하지 않는다. */
export function MLResourceDetail({ kind, id, onNavigateResult, onOpenResource, onScoring, onTryModel, onTryObservation, canRun, canCancel,
  canManageModel = false, isAdministrator = false, onOpenModelCatalog, onOpenServing }: {
  onNavigateResult: (tab: WorkspaceTab, context: MLNavigationContext) => void;
  kind: MLResourceKind; id: string; onOpenResource: OpenResource;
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
  const modelOwned = modelOffering.offering?.owned ?? false;
  const canReadCreation = modelOwned || isAdministrator;
  // 제공받은 모델의 학습 Dataset은 소유자 전용이므로 조회하지 않는다.
  const sourceDatasetId = loaded && "dataset_id" in loaded ? loaded.dataset_id : null;
  const datasetName = useDatasetName(kind === "scoring" || (kind === "model" && canReadCreation)
    ? sourceDatasetId : null);
  const scoringModelId = kind === "scoring" ? (current?.data as ScoringResult | null)?.model_revision_id : null;
  const scoringModelName = useModelNames([scoringModelId ?? null], null);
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
  const scoringId = "scoring_result_id" in data ? data.scoring_result_id : undefined;
  // 화면 제목은 셸이 보이므로 여기서는 생성 시각만 덧붙인다.
  return <section className={"panel ml-resource-detail" + (kind === "scoring" ? " scoring-detail" : "")}>
    {scoringId && (kind === "evaluation" || kind === "policy" || kind === "explanation") &&
      <ModelAreaNavigation active={kind === "evaluation" ? "evaluations" : kind === "policy" ? "policies" : "explanations"}
        resource={null} context={{ scoringId }}
        onNavigate={tab => onNavigateResult(tab, tab === "scoring" ? {} : { scoringId })} />}
    {kind !== "model" && kind !== "scoring" && <p className="ml-resource-created">생성 {formatRecordedAt(data.created_at)}</p>}
    {kind === "model" && (() => {
      const m = data as ModelRevision;
      const creation = canReadCreation && m.creation_evidence_visible ? m : null;
      const imported = creation ? modelImportSource(creation) : null;
      return <>
        <div className="ml-resource-summary">
          <h3>제공 설명</h3>
          {modelOffering.offering?.description
            ? <p className="model-offering-description model-offering-purpose">{modelOffering.offering.description}</p>
            : modelOffering.offering && <p className="muted">아직 작성된 제공 설명이 없습니다.</p>}
          <p className="model-card-meta">{algorithmLabel(m.algorithm)} · {modelCreatedLabel(m)} {formatRecordedAt(m.created_at)}</p>
          {m.lifecycle_state !== "Active" && <p>{m.lifecycle_state === "Deleting"
            ? "모델 파일을 삭제 중입니다. 현재 새 점수화에 사용할 수 없습니다."
            : "모델 파일이 삭제됐습니다. 과거 실행 근거만 남아 있습니다."}</p>}
          <div className="ml-resource-actions">
            <button disabled={!m.playground_supported || modelOffering.offering === null || modelOffering.loading ||
              Boolean(modelOffering.error) || !canApplyModel(modelOffering.offering)}
              onClick={() => onTryModel(m)}>Playground →</button>
            <button className="secondary" disabled={!canRun || modelOffering.offering === null || modelOffering.loading ||
              Boolean(modelOffering.error) || !canApplyModel(modelOffering.offering)}
              onClick={() => onScoring(m.id)}>데이터 분석 →</button>
          </div>
        </div>
        {!canRun && <p className="hint">조회 전용 · 점수 계산에는 작업 실행 권한이 필요합니다.</p>}
        <section className="model-input-contract" aria-labelledby={`model-input-${m.id}`}>
          <h3 id={`model-input-${m.id}`}>입력 조건</h3>
          <p>숫자형 Feature {m.features.length.toLocaleString("ko-KR")}개를 아래 이름·자료형 그대로 요구합니다.
            Dataset 컬럼 순서는 달라도 되며, 값은 자동으로 변환하지 않습니다.</p>
          <FeatureResultDetails key={m.id} summary={`필수 Feature · ${m.features.length}개`}
            columns={["입력 순서", "자료형"]} rows={m.features.map((feature, index) => ({
              feature, values: [index + 1, Array.isArray(m.runtime.feature_dtypes)
                ? String(m.runtime.feature_dtypes[index] ?? "미확인") : "미확인"],
            }))} />
        </section>
        <ModelEvaluationEvidence key={`evaluation:${m.id}`} modelId={m.id} onOpenResource={onOpenResource}
          supplierEvidenceVisible={isAdministrator ? true : modelOffering.offering ? modelOwned : null} />
        {creation && <dl className="ml-resource-fields">
          {imported
            ? <Field label="MLflow 모델 버전">{imported.mlflow_model} v{imported.mlflow_version}</Field>
            : <Field label="학습 Dataset">{datasetName}</Field>}
        </dl>}
        <ModelCreationEvidence key={m.id} model={m}
          datasetName={creation && !imported ? datasetName : null} />
        <ModelOfferingPanel model={m} offering={modelOffering.offering} error={modelOffering.error}
          loading={modelOffering.loading} canManage={canManageModel && (modelOwned || isAdministrator)}
          onRetry={modelOffering.reload} onSaved={state => { modelOffering.accept(state); modelOffering.reload(); }}
          onOpenCatalog={onOpenModelCatalog} />
        <ModelServingPanel key={`serving:${m.id}`} model={m}
          canManage={canManageModel && Boolean(modelOffering.offering) && !modelOffering.error && !modelOffering.loading && (modelOwned || isAdministrator)}
          onOpenServing={onOpenServing} />
        <details className="ml-resource-evidence">
          <summary>{creation ? `모델 버전 · ${imported ? "연결" : "학습"} 작업 · 실행 환경` : "모델 버전 및 실행 환경"}</summary>
          <dl className="ml-resource-fields">
            <Field label="모델 판본 ID">{m.id}</Field>
            {creation && (imported
              ? <Field label="MLflow 출처">{imported.mlflow_model} v{imported.mlflow_version}
                  {imported.run_id ? ` · Run ${imported.run_id}` : ""}</Field>
              : <Field label="Dataset ID · 판본">{creation.dataset_id} · {creation.dataset_version}</Field>)}
            {creation && <Field label={imported ? "연결 Job" : "학습 Job"}>{creation.job_id}</Field>}
            {creation && <Field label="학습 매개변수">{Object.entries(creation.params)
              .map(([name, value]) => `${name}=${JSON.stringify(value)}`).join(", ") || "기록 없음"}</Field>}
            <Field label="Runtime">{String(m.runtime.scikit_learn ?? "상세 근거 미확인")}</Field>
          </dl>
        </details>
      </>;
    })()}
    {kind === "scoring" && (() => {
      const r = data as ScoringResult;
      return <>
        <div className="scoring-detail-context"><strong>{datasetName}</strong><span>{scoringModelName(r.model_revision_id) ?? "모델 조회 중"} · {formatRecordedAt(r.created_at)}</span></div>
        <ScoringObservationExplorer key={r.id} result={r} canRun={canRun} showHeading={false}
          canCancel={canCancel} onOpenResource={onOpenResource}
          onTryObservation={(_values, rowIndex, _score, scoringId, modelId) => {
            onTryObservation(modelId, r.dataset_id, scoringId, rowIndex); return null;
          }} />
        <div className="ml-resource-actions">
          <button type="button" className="secondary" onClick={() => onScoring(r.model_revision_id)}>
            이 모델로 다른 입력 분석 →</button>
        </div>
        <details className="ml-resource-evidence">
          <summary>모델 및 입력 정보</summary>
          <dl className="ml-resource-fields">
            <Field label="모델 판본"><ResourceLink label="모델 버전 상세" id={r.model_revision_id}
              onOpen={() => onOpenResource("model", r.model_revision_id)} /></Field>
            <Field label="Dataset ID · 판본">{r.dataset_id} · {r.dataset_version}</Field>
            <Field label="Feature 서명">{r.feature_names.join(", ")}</Field>
            <Field label="점수 방향">{scoreDirectionLabel(r.score_direction)}</Field>
            <Field label="정답 레이블">{r.label_column ?? "없음"}</Field>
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
            : <Field label="출처">단일 입력 점수 계산 · {shortId(r.playground_job_id ?? "출처 없음")}</Field>}
          <Field label="모델 판본"><ResourceLink label="모델 버전 상세" id={r.model_revision_id}
            onOpen={() => onOpenResource("model", r.model_revision_id)} /></Field>
          {r.row_index !== null && r.row_index !== undefined &&
            <Field label="결과 내부 행 번호">{r.row_index}</Field>}
        </dl>
        <ExplanationEvidence result={r} />
        {r.scoring_result_id && <p className="hint">결과 행 번호는 Scoring Result 내부 순서이지 원본 관측치 ID가 아닙니다.</p>}
      </>;
    })()}
  </section>;
}

function revisionId(job: { result: { [key: string]: unknown } | null }, key: string): string | null {
  const value = job.result?.[key];
  return typeof value === "string" ? value : null;
}

type JobRow = { status: string; created_at: string; error?: string | null; error_code?: string | null };
/** 작업 이력 한 줄: 대상·구별 정보·상태·시각을 보이고 실패하면 원인 메시지를 함께 보인다. */
function JobRowSummary({ job, subject, detail }: { job: JobRow; subject: string; detail?: string | null }) {
  return <span className="ml-resource-row-summary">
    <strong>{subject}</strong>
    <small>{detail && `${detail} · `}{jobStatusLabel(job.status)} · {formatRecordedAt(job.created_at)}</small>
    {job.status === "Failed" && <small className="ml-resource-row-error" title={job.error_code ?? undefined}>
      {job.error ?? job.error_code ?? "작업 실패"}</small>}
  </span>;
}

/** 특정 학습 화면을 거치지 않고 Model Revision과 Dataset으로 Scoring한다. */
export function ScoringWorkspace({ selectedDatasetId, onSelectDataset, datasets, preferredModelId, canRun, canCancel,
  onOpenResource, onModelSelected, onNavigate, onTryModel, onTryScoredRow, isAdministrator = false,
  hasMoreDatasets = false, onLoadMoreDatasets, canUpload = false, onDatasetRegistered, onPrepareInput, topics }: {
  topics: readonly AnalysisTopic[] | null;
  selectedDatasetId?: string; onSelectDataset?: (id: string) => void;
  datasets: Dataset[]; preferredModelId: string; canRun: boolean; canCancel: boolean; isAdministrator?: boolean;
  onOpenResource: OpenResource; onModelSelected: (id: string) => void;
  onNavigate: (tab: "ml" | "scoring") => void;
  onTryModel: (model: ModelRevision) => void;
  onTryScoredRow: (modelId: string, scoringId: string, rowIndex: number, datasetId: string) => void;
  hasMoreDatasets?: boolean; onLoadMoreDatasets?: () => Promise<void>;
  canUpload?: boolean; onDatasetRegistered?: (dataset: Dataset) => void;
  onPrepareInput?: (datasetId: string, modelId: string) => void;
}) {
  const offeredModels = useOfferedModels();
  const offered = offeredModels.items ?? [];
  const offeredCursor = offeredModels.nextCursor;
  const scores = usePagedJobs("ml_score");
  const modelName = useModelNames(scores.items.map(jobModelId), topics);
  const [model, setModel] = useState<ModelRevision | null>(null);
  const [error, setError] = useState("");
  const [resultFocused, setResultFocused] = useState(false);
  const [showSetup, setShowSetup] = useState(false);
  const offering = useModelOffering(preferredModelId || null);
  useEffect(() => {
    let active = true;
    void scores.refresh().catch(e => { if (active) setError(formatError(e)); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    let active = true;
    setModel(null); setResultFocused(false); setShowSetup(false);
    if (preferredModelId) {
      // 첫 목록 페이지 밖의 판본도 직접 연다. 적용 가능 여부는 제공 상태와 서버 검사를 따른다.
      void request<ModelRevision>(`/api/ml/models/${encodeURIComponent(preferredModelId)}`)
        .then(value => { if (active) { setModel(value); setError(""); } })
        .catch(e => { if (active) setError(formatError(e)); });
    }
    return () => { active = false; };
  }, [preferredModelId]);
  const current = model && model.id === preferredModelId ? model : null;
  const state = offering.offering;
  const usable = current !== null && state !== null && canApplyModel(state);
  const description = state?.description ?? offered.find(item => item.model.id === preferredModelId)?.description;
  const listed = offered.some(item => item.model.id === preferredModelId);
  const collapsed = resultFocused && !showSetup;
  return <div className="ml-resource-workspace">
    {resultFocused && current && <div className="model-lab-result-toolbar">
      <span>{algorithmLabel(current.algorithm)} · {modelVersionLabel(current)} · Dataset 분석 결과</span>
      <button type="button" className="secondary" aria-expanded={showSetup}
        onClick={() => setShowSetup(value => !value)}>
        {showSetup ? "모델 선택 닫기" : "모델 선택 변경"}</button>
    </div>}
    {!collapsed && <section className="panel">
      <h2>적용할 모델</h2>
      <p className="hint">데이터에 적용할 모델을 선택합니다. 기존 분석은 아래 이력에서 다시 열 수 있습니다.</p>
      {(error || offeredModels.error) && <p role="alert">{error || offeredModels.error}</p>}
      <label className="model-choice">제공 모델
        <select value={preferredModelId} aria-label="적용할 제공 모델 선택"
          onChange={event => onModelSelected(event.target.value)}>
          <option value="">모델 선택</option>
          {preferredModelId && !listed && <option value={preferredModelId}>{current
            ? `${algorithmLabel(current.algorithm)} · ${modelVersionLabel(current)} · ${state && !state.offered
              ? "제공되지 않은 판본" : "목록 밖 판본"}` : "선택한 모델"}</option>}
          {offered.map(item => <option key={item.model.id} value={item.model.id}>
            {algorithmLabel(item.model.algorithm)} · {modelVersionLabel(item.model)} · 제공 {formatRecordedAt(item.offered_at)}
          </option>)}
        </select>
      </label>
      {offeredCursor && <button type="button" className="secondary" disabled={offeredModels.loadingMore} onClick={() => void offeredModels.loadMore()}>
        모델 추가 조회</button>}
      {current && <div className="model-choice-summary">
        <p>{algorithmLabel(current.algorithm)} · {modelVersionLabel(current)} · {modelCreatedLabel(current)} {formatRecordedAt(current.created_at)}
          · 입력 Feature {current.features.length}개
          {" "}<button type="button" className="ghost" onClick={() => onOpenResource("model", current.id)}>모델 상세 →</button></p>
        {description && <details><summary>모델 제공 설명</summary><p className="model-offering-description">{description}</p></details>}
        {usable && current.playground_supported && <button className="secondary" onClick={() => onTryModel(current)}>Playground →</button>}
        {usable && state && !state.offered && <p className="hint">{state.owned
          ? "사용자에게 제공되지 않은 판본입니다. 소유자 권한으로 적용합니다."
          : "사용자에게 제공되지 않은 판본입니다. 관리자 권한으로 적용합니다."}</p>}
      </div>}
      {preferredModelId && offering.loading && !state && <p role="status">모델 제공 상태 확인 중…</p>}
      {offering.error && <p role="alert">모델 제공 상태 확인 실패 · {offering.error}
        <button type="button" className="secondary" onClick={offering.reload}>다시 조회</button></p>}
      {current && state && !usable && <div className="notice-blocked" role="status">
        <p>{!modelAvailableForNewWork(current)
          ? "이 판본은 보관됐거나 삭제 중이라 새 계산에 사용할 수 없습니다."
          : "제공이 중단된 모델입니다. 이미 만든 결과는 확인할 수 있지만 새 적용은 할 수 없습니다."}</p>
        <button type="button" className="secondary" onClick={() => onNavigate("ml")}>제공 모델 목록 →</button>
      </div>}
      {!preferredModelId && <div className="steps">
        <p className="hint">{offered.length
          ? "점수를 계산하려면 제공 모델을 선택하세요. 모델 목적과 입력 조건은 모델 활용에서 확인할 수 있습니다."
          : "아직 준비된 모델이 없습니다. 모델이 제공되면 이곳에서 선택할 수 있습니다."}</p>
        <button className="secondary" type="button" onClick={() => onNavigate("ml")}>모델 활용 →</button>
      </div>}
    </section>}
    {current && usable &&
      <MLScoringPanel selectedDatasetId={selectedDatasetId} onSelectDataset={onSelectDataset} key={current.id} model={current} datasets={datasets}
      hasMoreDatasets={hasMoreDatasets} onLoadMoreDatasets={onLoadMoreDatasets}
      canUpload={canUpload} onDatasetRegistered={onDatasetRegistered}
      canRun={canRun} canCancel={canCancel} onOpenResource={onOpenResource}
      onOpenResult={id => onOpenResource("scoring", id)}
      onResultViewChange={setResultFocused}
      onTryObservation={(_features, rowIndex, _score, scoringId, modelId, datasetId) => {
        onTryScoredRow(modelId, scoringId, rowIndex, datasetId); return null;
      }}
      onPrepareInput={onPrepareInput ? datasetId => onPrepareInput(datasetId, current.id) : undefined} />}
    {!collapsed && <section className="panel">
      <div className="panel-head"><div><h2>전체 점수 계산 이력</h2>
        <p>이 화면에서 실행하지 않은 기존 점수 계산도 찾을 수 있습니다. 현재 조회된 목록 기준입니다.</p></div>
        <button className="secondary" onClick={() => void scores.refresh().catch(e => setError(formatError(e)))}>새로고침</button>
      </div>
      <div className="ml-resource-list">
        {scores.items.map(j => <div key={j.id} className="ml-resource-row">
          <JobRowSummary job={j} subject={datasets.find(d => d.id === j.dataset_id)?.name ??
            (j.dataset_id ? shortId(j.dataset_id) : "Dataset 미상")} detail={modelName(jobModelId(j))} />
          {revisionId(j,"scoring_result_id") &&
            <button className="secondary"
              onClick={() => onOpenResource("scoring", revisionId(j,"scoring_result_id")!)}>
              점수 결과 상세 →
            </button>}
        </div>)}
        {scores.items.length === 0 && <p className="muted">조회된 점수 계산이 없습니다.</p>}
      </div>
      {scores.nextCursor && <button className="secondary"
        onClick={() => void scores.loadMore().catch(e => setError(formatError(e)))}>이전 작업 조회</button>}
    </section>}
  </div>;
}

/** Scoring Result를 직접 선택해 정책·평가·설명을 독립 실행한다. */
export function DecisionWorkspace({ view, preferredScoringId, canRun, canCancel,
  onOpenResource, onScoringSelected, onNavigate, onTryScoredRow, datasets = [], topics }: {
  topics: readonly AnalysisTopic[] | null;
  view: DecisionView; preferredScoringId: string; datasets?: Dataset[];
  canRun: boolean; canCancel: boolean; onOpenResource: OpenResource;
  onScoringSelected: (id: string) => void;
  onNavigate: (tab: "scoring") => void;
  onTryScoredRow: (modelId: string, scoringId: string, rowIndex: number, datasetId: string) => void;
}) {
  const scores = usePagedJobs("ml_score");
  const policies = usePagedJobs("ml_policy");
  const evaluations = usePagedJobs("ml_evaluate");
  const explanations = usePagedJobs("ml_explain");
  const evaluationPolicies = useEvaluationPolicies(evaluations.items);
  const histories = { policy: policies, evaluation: evaluations, explanation: explanations };
  const history = histories[view];
  // 주소에 확정된 결과 참조가 실제 선택이다. ID 입력칸에는 아직 제출하지 않은 초안만 둔다.
  const [draftScoringId, setDraftScoringId] = useState(preferredScoringId);
  const [showSelection, setShowSelection] = useState(!preferredScoringId);
  const [scoringLookupRevision, retryScoringLookup] = useState(0);
  const [scoring, setScoring] = useState<ScoringResult | null>(null);
  const modelName = useModelNames([...scores.items.map(jobModelId), scoring?.model_revision_id ?? null], topics);
  const [error, setError] = useState("");
  const [lookupError, setLookupError] = useState("");
  useEffect(() => {
    setDraftScoringId(preferredScoringId);
    setShowSelection(!preferredScoringId);
  }, [preferredScoringId]);
  useEffect(() => {
    void scores.refresh().catch(e => setError(formatError(e)));
    void history.refresh().catch(e => setError(formatError(e)));
  }, [view]);
  useEffect(() => {
    let active = true; setScoring(null); setLookupError("");
    if (preferredScoringId) void request<ScoringResult>(
      `/api/ml/scoring/results/${encodeURIComponent(preferredScoringId)}`)
      .then(value => { if (active) {
        if (value.id !== preferredScoringId) throw new Error("선택한 점수 결과와 조회한 결과가 일치하지 않습니다.");
        setScoring(value);
      } })
      .catch(e => { if (active) { setLookupError(formatError(e)); setShowSelection(true); } });
    return () => { active = false; };
  }, [preferredScoringId, scoringLookupRevision]);
  // 점수 결과 ID 대신 분석한 Dataset·모델과 계산 시각으로 고른다.
  const available = (() => {
    const options = new Map<string, string>();
    for (const job of scores.items) {
      const id = revisionId(job, "scoring_result_id");
      if (!id || options.has(id)) continue;
      const dataset = datasets.find(d => d.id === job.dataset_id)?.name ??
        (job.dataset_id ? shortId(job.dataset_id) : "Dataset 미상");
      options.set(id, [dataset, modelName(jobModelId(job)), formatRecordedAt(job.created_at)]
        .filter(Boolean).join(" · "));
    }
    return options;
  })();
  const config = resultConfig[view];
  const currentScoring = scoring?.id === preferredScoringId ? scoring : null;
  return <div className="ml-resource-workspace">
    <section className="panel result-context">
      {currentScoring ? <div className="result-context-head">
        <div><h2>{datasets.find(d => d.id === currentScoring.dataset_id)?.name ?? "선택한 분석 결과"}</h2>
          <p className="muted">{modelName(currentScoring.model_revision_id)} · {currentScoring.row_count.toLocaleString("ko-KR")}건 · {formatRecordedAt(currentScoring.created_at)}</p></div>
        <div className="actions"><button className="ghost" onClick={() => onOpenResource("scoring", currentScoring.id)}>원래 분석 →</button>
          <button className="secondary" aria-expanded={showSelection} onClick={() => setShowSelection(value => !value)}>{showSelection ? "선택 닫기" : "다른 결과 선택"}</button></div>
      </div> : <h2>점수 결과 선택</h2>}
      {(error || lookupError) && <p role="alert">{lookupError || error}</p>}
      {!currentScoring && preferredScoringId && !lookupError && <p role="status">분석 결과 확인 중…</p>}
      {(showSelection || !currentScoring) && <>
      <div className="form-row">
        <label>조회된 점수 결과
          <select aria-label="조회된 점수 결과 선택" value={available.has(preferredScoringId) ? preferredScoringId : ""}
            onChange={event => {
              setDraftScoringId(event.target.value);
              onScoringSelected(event.target.value);
            }}>
            <option value="">결과 선택</option>
            {[...available].map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
        <details className="resource-id-lookup"><summary>점수 결과 ID로 직접 선택</summary>
          <label>점수 결과 ID
            <input value={draftScoringId} aria-label="선택할 점수 결과 ID"
              onChange={event => setDraftScoringId(event.target.value)} placeholder="기존 결과 ID"/>
          </label>
          <button type="button" className="secondary" disabled={!draftScoringId.trim()}
            onClick={() => {
              const identifier = draftScoringId.trim();
              if (identifier === preferredScoringId) retryScoringLookup(n => n + 1);
              onScoringSelected(identifier);
            }}>점수 결과 조회</button>
          {draftScoringId.trim() !== preferredScoringId && <p className="hint">
            점수 결과 ID가 변경됐습니다. 조회 버튼을 눌러 선택을 확정하세요.</p>}
        </details>
      </div>
      {scores.nextCursor && <button className="secondary"
        onClick={() => void scores.loadMore().catch(e => setError(formatError(e)))}>이전 점수 결과 조회</button>}
      {!preferredScoringId && <div className="steps">
        <p className="hint">평가·판정·설명은 이미 계산된 점수 결과를 독립적으로 재사용합니다.
          기존 결과 ID를 선택하거나 먼저 모델 점수를 계산하세요.</p>
        <button type="button" className="secondary" onClick={() => onNavigate("scoring")}>
          모델 점수화 화면으로 →
        </button>
      </div>}
      </>}
    </section>
    {currentScoring && <section className="panel">
      {view === "explanation" ? <ScoringObservationExplorer key={currentScoring.id} result={currentScoring}
        canRun={canRun} canCancel={canCancel} onOpenResource={onOpenResource}
        onTryObservation={(_features, rowIndex, _score, scoringId, modelId, datasetId) => {
          onTryScoredRow(modelId, scoringId, rowIndex, datasetId); return null;
        }} /> :
      <MLDecisionPanel key={currentScoring.id + view} scoring={currentScoring} view={view}
        canRun={canRun} canCancel={canCancel}
        onOpenResult={(kind,id) => onOpenResource(kind,id)} />}
    </section>}
    <section className="panel">
      <div className="panel-head"><div><h2>작업 이력</h2>
        <p>이전에 실행한 {config.title} 결과를 다시 엽니다.</p></div>
        <button className="secondary" onClick={() => void history.refresh().catch(e => setError(formatError(e)))}>새로고침</button>
      </div>
      <div className="ml-resource-list">
        {history.items.map(j => <div className="ml-resource-row" key={j.id}>
          <JobRowSummary job={j} subject={[config.title, jobConditionLabel(j, evaluationPolicies)].filter(Boolean).join(" · ")}
            detail={datasets.find(d => d.id === j.dataset_id)?.name} />
          {revisionId(j,config.field) && <button className="secondary"
            onClick={() => onOpenResource(view, revisionId(j,config.field)!)}>
            결과 열기 →
          </button>}
        </div>)}
        {history.items.length === 0 && <p className="muted">조회된 {config.title} Job이 없습니다.</p>}
      </div>
      {history.nextCursor && <button className="secondary"
        onClick={() => void history.loadMore().catch(e => setError(formatError(e)))}>이전 결과 조회</button>}
    </section>
  </div>;
}
