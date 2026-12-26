/** Scoring Result의 관측값 한 건과 명시적으로 계산한 설명 결과를 분석한다. */
import { useEffect, useState } from "react";
import { formatError, request } from "./api";
import { FeatureResultDetails } from "./FeatureResultDetails";
import type { MLResourceKind } from "./PlatformNavigation";
import type { ModelRevision, ScoringObservations, ScoringResult } from "./types";
import { ShapExplanation } from "./ShapExplanation";
import { FeatureProfile } from "./FeatureProfile";
import { featureUnit } from "./feature-presentation";
import { formatObservedAt } from "./display-format";
import { SourceObservation } from "./SourceObservation";

type Observation = ScoringObservations["items"][number];

function numeric(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
function format(value: unknown): string {
  const num = numeric(value);
  return num === null ? "미정의" :
    num.toLocaleString("ko-KR", { maximumFractionDigits: 6 });
}

export function ObservationInvestigation({
  candidate, result, canRun, canCancel, onOpenResource,
  scoreOrder, isDefaultObservation = false, onTryObservation, onOpenDataset,
}: {
  candidate: Observation; result: ScoringResult;
  onOpenDataset?: (datasetId: string)=>void;
  scoreOrder?: number;
  canRun: boolean; canCancel: boolean;
  onOpenResource: (kind: MLResourceKind, id: string) => void;
  isDefaultObservation?: boolean;
  onTryObservation?: (
    features: Record<string, number | null>, rowIndex: number, score: number,
  ) => string | null;
}) {
  const {id:scoringResultId, model_revision_id:modelRevisionId}=result;
  const [model, setModel] = useState<ModelRevision | null>(null);
  const [modelError, setModelError] = useState("");
  const [experimentError, setExperimentError] = useState("");
  const [modelReload, setModelReload] = useState(0);
  useEffect(() => {
    let active = true;
    setModel(null); setModelError("");
    void request<ModelRevision>("/api/ml/models/" + encodeURIComponent(modelRevisionId))
      .then(next => {
        if (!active) return;
        if (next.id !== modelRevisionId) setModelError("선택한 분석과 모델이 일치하지 않습니다.");
        else setModel(next);
      })
      .catch(reason => { if (active) setModelError(formatError(reason)); });
    return () => { active = false; };
  }, [modelRevisionId, modelReload]);
  const medians = model?.runtime?.feature_reference_medians;
  const referenceMap = model && Array.isArray(medians) &&
    medians.length === model.features.length &&
    medians.every(v => typeof v === "number" && Number.isFinite(v))
    ? new Map(model.features.map((name, i) => [name, medians[i] as number])) : null;
  const [shapVisited, setShapVisited] = useState(false);
  const missing = Object.entries(candidate.features).filter(([, value]) => value === null || !Number.isFinite(value));
  function referenceLabel(name: string): string {
    if (referenceMap?.has(name)) return format(referenceMap.get(name));
    if (modelError) return "조회 오류";
    if (!model) return "조회 중";
    return "비교 기준 없음";
  }
  function referenceDifference(name: string, value: number | null): string | null {
    const reference = referenceMap?.get(name);
    if (typeof value !== "number" || !Number.isFinite(value) ||
        typeof reference !== "number" || !Number.isFinite(reference)) return null;
    const difference = value - reference;
    if (!Number.isFinite(difference)) return null;
    if (difference === 0) return "0";
    const magnitude = Math.abs(difference);
    const amount = magnitude < 0.000001 ? magnitude.toExponential(2) : format(magnitude);
    return `${difference > 0 ? "+" : "−"}${amount}`;
  }
  return <section className="observation-inspection"
    aria-label={isDefaultObservation ? "기본 표시 관측값 분석" : "선택한 관측값 분석"}>
    <div className="observation-title">
      <h5 id="observation-detail-heading" tabIndex={-1}>관측값 상세</h5>
      {typeof scoreOrder === "number" && <span>순위 #{scoreOrder.toLocaleString("ko-KR")}</span>}
    </div>
    <div className="observation-score"><span>이상 점수</span><strong>{format(candidate.anomaly_score)}</strong></div>
    {!candidate.observed_at && !candidate.observation_id
      ? <p className="observation-meta"><span>결과 행 <strong>#{candidate.row_index.toLocaleString("ko-KR")}</strong></span>
          </p>
      : <p className="observation-meta">
            {candidate.observed_at && <span title={candidate.observed_at}>
              관측 시각 <strong>{formatObservedAt(candidate.observed_at)}</strong></span>}
            {candidate.observation_id && <span title={candidate.observation_id}>관측 ID <strong>{candidate.observation_id.slice(0,8)}…</strong></span>}
            <span>결과 행 #{candidate.row_index.toLocaleString("ko-KR")}</span>

          </p>}
    {onTryObservation && canRun && <div className="observation-try-experiment">
      <button type="button" className="secondary" onClick={() => {
        setExperimentError(onTryObservation(candidate.features, candidate.row_index,
          candidate.anomaly_score) ?? "");
      }}>입력 실험</button>
      {experimentError && <p role="alert">{experimentError}</p>}
    </div>}
    <SourceObservation result={result} candidate={candidate} onOpenDataset={onOpenDataset}/>
    <section className="observation-features" aria-label="관측된 입력 특성">
      {model && <FeatureProfile model={model} values={candidate.features} />}
      {missing.length > 0 && <p className="hint">결측·비유효 입력 · {missing.length}개</p>}
      {!model && !modelError &&
        <p role="status">학습 기준 조회 중</p>}
      {modelError && <div className="notice-blocked" role="alert">
        <p>학습 중앙값 조회 실패: {modelError}</p>
        <button type="button" className="secondary" onClick={() => setModelReload(n => n + 1)}>
          학습 참조값 다시 조회
        </button>
      </div>}
      {model && !referenceMap && <p className="hint">학습 기준값 미기록</p>}
      <FeatureResultDetails key={scoringResultId + ":" + candidate.row_index}
        summary={`전체 특성 · ${Object.keys(candidate.features).length}개`}
        columns={["관측값 (원본 단위)", "학습 중앙값", "기준 대비 차이"]}
        rows={Object.entries(candidate.features).map(([name, value]) => ({ feature: name,
          values: [value === null ? "결측값" : format(value) + (featureUnit(name) ? "\u00a0" + featureUnit(name) : ""), referenceLabel(name), referenceDifference(name, value) ?? "미산정"],
        }))} />
    </section>
    {model?.explanation_methods.includes("permutation_shap_median_v1") && <details className="observation-secondary-analysis" onToggle={event => {
      if (event.currentTarget.open) setShapVisited(true);
    }}>
      <summary>특성 기여도</summary>
      {shapVisited && <ShapExplanation candidate={candidate} scoringResultId={scoringResultId}
        modelRevisionId={modelRevisionId} canRun={canRun} canCancel={canCancel}
        onOpenResource={onOpenResource} />}
    </details>}
  </section>;
}
