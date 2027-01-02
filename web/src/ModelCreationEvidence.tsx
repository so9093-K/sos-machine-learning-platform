import { algorithmLabel, imputesTrainingMedian, modelLifecycleLabel, formatRecordedAt, modelVersionLabel } from "./display-format";
import type { ModelRevision } from "./types";

function recordedRows(value: unknown): string {
  return typeof value === "number" && Number.isFinite(value) ? `${value.toLocaleString("ko-KR")}행` : "기록 없음";
}

type ProducedEvaluation = { alert_fraction?: number; calibration_threshold?: number;
  test?: { alert_rate?: number; predicted_anomalies?: number; score_count?: number; mean_absolute_percentage_error?: number };
  fit_rows?:number; calibration_rows?:number; test_novel_rows?:number; selected_algorithm?:string;
  algorithms?:Record<string,{test?:{recall?:number;false_positive_rate?:number;precision?:number;rows?:number}}> };
/** MLflow에서 연결한 판본의 출처. 학습 파이프라인이 기록한 학습 근거를 SOS가 그대로 보관한다. */
type ModelImportSource = {
  mlflow_model: string; mlflow_version: string; run_id?: string | null;
  training?: { producer?: string; data_reference?: string | null;
    rows?: { train?: number; refit?: number; calibration?: number; test?: number }; evaluation?: ProducedEvaluation };
};

/** 외부 Pipeline이 생산해 MLflow에서 연결한 판본이면 그 출처, SOS가 학습한 판본이면 null이다. */
function modelImportSource(model: ModelRevision): ModelImportSource | null {
  return "source" in model && model.source_kind === "mlflow_registry" && model.source
    ? model.source as ModelImportSource : null;
}

/** 학습 파이프라인이 보정 구간의 점수로 정한 임계값. 기록이 없거나 볼 수 없는 판본이면 null이다. */
export function producedThreshold(model: ModelRevision): { threshold: number; condition: string } | null {
  if (model.runtime?.classification) return {
    threshold: model.runtime.classification.threshold,
    condition: "모델 분류 기준",
  };
  const evaluation = modelImportSource(model)?.training?.evaluation;
  if (typeof evaluation?.calibration_threshold !== "number") return null;
  return { threshold: evaluation.calibration_threshold,
    condition: typeof evaluation.alert_fraction === "number"
      ? `판정 기준 산정 구간의 점수 상위 ${rate(evaluation.alert_fraction)}` : "판정 기준 산정 구간의 점수" };
}

/** 판본이 만들어진 방식의 짧은 표기. 생산 방식은 소비자 응답에도 공개된다. */
export function modelCreatedLabel(model: Pick<ModelRevision, "source_kind">): string {
  return model.source_kind === "mlflow_registry" ? "연결" : "학습";
}

function rate(value: unknown): string {
  return typeof value === "number" && Number.isFinite(value)
    ? `${(value * 100).toLocaleString("ko-KR", { maximumFractionDigits: 3 })}%` : "기록 없음";
}

/** 학습 파이프라인이 기록한 학습·평가 근거. SOS는 이 학습을 다시 실행하지 않았다. */
function ProducedTrainingInput({ model, source }: { model: ModelRevision; source: ModelImportSource }) {
  const rows = source.training?.rows;
  const evaluation = source.training?.evaluation;
  const criterion = producedThreshold(model);
  if(model.runtime.classification){
    const selected=evaluation?.selected_algorithm;
    const metrics=selected?evaluation.algorithms?.[selected]?.test:undefined;
    return <div className="model-training-input"><dl className="execution-facts">
      <div><dt>학습 관측</dt><dd>{recordedRows(evaluation?.fit_rows)}</dd></div>
      <div><dt>기준 설정 관측</dt><dd>{recordedRows(evaluation?.calibration_rows)}</dd></div>
      <div><dt>후속 평가 관측</dt><dd>{recordedRows(evaluation?.test_novel_rows)}</dd></div>
      <div><dt>대상 클래스 기준</dt><dd>{model.runtime.classification.threshold.toFixed(4)}</dd></div>
      {metrics&&<><div><dt>재현율</dt><dd>{rate(metrics.recall)}</dd></div><div><dt>오탐률</dt><dd>{rate(metrics.false_positive_rate)}</dd></div></>}
    </dl></div>;
  }
  return <div className="model-training-input">
    <dl className="execution-facts">
      <div><dt>학습 파이프라인</dt><dd>{source.training?.producer ?? "기록 없음"}</dd></div>
      <div><dt>학습 입력</dt><dd>{recordedRows(rows?.refit ?? rows?.train)} × {model.features.length} 개 특성</dd></div>
      {rows?.calibration != null && <div><dt>보정 구간</dt><dd>{recordedRows(rows.calibration)}</dd></div>}
      {rows?.test != null && <div><dt>평가 구간</dt><dd>{recordedRows(rows.test)}</dd></div>}
      {criterion && <div><dt>학습 시 설정한 임계값</dt>
        <dd>{criterion.threshold.toLocaleString("ko-KR", { maximumFractionDigits: 5 })} · {criterion.condition}</dd></div>}
      {typeof evaluation?.test?.mean_absolute_percentage_error === "number" && <div><dt>평가 구간의 평균 오차</dt><dd>{rate(evaluation.test.mean_absolute_percentage_error)}</dd></div>}
      {evaluation?.test && !model.runtime.regression && <div><dt>평가 검토 비율</dt><dd>{rate(evaluation.test.alert_rate)}
        {typeof evaluation.alert_fraction === "number" && ` · 기준 ${rate(evaluation.alert_fraction)}`}</dd></div>}
      <div><dt>추론 결측 처리</dt><dd>{model.runtime.regression ? "결측 입력 거부" : imputesTrainingMedian(model) ? "학습 중앙값 대체" : model.playground_input_kind === "url" ? "URL 전처리" : "미기록"}</dd></div>
      {model.runtime.preprocessing_mode === "train_median_log1p_v1" && <div><dt>입력 변환</dt><dd>로그(log1p)</dd></div>}
    </dl>
    {source.training?.data_reference && <p className="hint">학습 데이터 · {source.training.data_reference}</p>}
  </div>;
}

/** 불변 학습 기록에서 입력 규모를 설명한다. 참고 분포 표본 수를 학습 행 수로 쓰지 않는다. */
function ModelTrainingInput({ model }: { model: ModelRevision }) {
  if (model.creation_evidence_visible === false) return <p className="muted">학습 기록 · 공급자 및 관리자</p>;
  const imported = modelImportSource(model);
  if (imported) return <ProducedTrainingInput model={model} source={imported} />;
  const selection = model.runtime.training_selection as Record<string, unknown> | undefined;
  const split = selection?.temporal_split as Record<string, unknown> | undefined;
  const profile = model.runtime.feature_training_profile;
  const method = selection?.method === "all_rows" ? "대상 전체 행" : selection?.requested_rows != null ? "명시적 표본" : "기록 없음";
  return <div className="model-training-input">
    <dl className="execution-facts">
      {split && <div><dt>시간 분할 전 입력</dt><dd>{recordedRows(split.input_total_rows)}</dd></div>}
      <div><dt>{split ? "학습 구간 선택 대상" : "학습 선택 대상"}</dt><dd>{recordedRows(selection?.source_rows)}</dd></div>
      <div><dt>실제 학습 입력</dt><dd>{recordedRows(selection?.selected_rows)} × {model.features.length} 개 특성</dd></div>
      <div><dt>학습 입력 선택</dt><dd>{method}</dd></div>
      <div><dt>결측 처리</dt><dd>{model.runtime.training_missing_policy === "train_median" ? "학습 중앙값 대체" : model.runtime.training_missing_policy === "reject" ? "결측 입력 거부" : "기록 없음"}</dd></div>
    </dl>
    {profile && <p className="hint">참고 분포 분석 {recordedRows(profile.sample_rows ?? profile.row_count)} · 모델 학습 행 수와 다른 집계입니다.</p>}
  </div>;
}

/** 모델의 공개 메타데이터와 권한이 있는 학습 기록을 분리한다. */
export function ModelCreationEvidence({ model, datasetName }: {
  model: ModelRevision;
  datasetName: string | null;
}) {
  const creation = model.creation_evidence_visible ? model : null;
  const imported = creation ? modelImportSource(creation) : null;
  const runtime = model.runtime;
  const libraries = Object.entries(runtime).filter(([key,value]) =>
    ["python","scikit_learn","numpy","polars","skops","pandas","architecture","cpu_architecture","machine","platform"].includes(key)
      && (typeof value==="string" || typeof value==="number"));
  return <section className="md-record" aria-label="모델 정보">
    <div className="md-section-title"><div><h3>모델 정보</h3><p>모델 버전 및 실행 환경</p></div></div>
    <dl className="md-facts-grid">
      <div><dt>알고리즘</dt><dd>{algorithmLabel(model.algorithm)}</dd></div>
      <div><dt>버전</dt><dd>{modelVersionLabel(model)}</dd></div>
      <div><dt>생성 시각</dt><dd>{formatRecordedAt(model.created_at)}</dd></div>
      <div><dt>생산 방식</dt><dd>{model.source_kind==="mlflow_registry" ? "외부 모델 연결" : "SOS 학습"}</dd></div>
      <div><dt>모델 등록 버전</dt><dd>{model.registry_version ? "v"+model.registry_version : "미등록"}</dd></div>
      <div><dt>모델 상태</dt><dd>{modelLifecycleLabel(model)}</dd></div>
    </dl>
    {creation && <>
      <section className="md-record-section">
        <h4>{imported ? "생산 및 연결 기록" : "학습 기록"}</h4>
        <dl className="md-facts-grid">
          {imported ? <div><dt>MLflow 모델</dt><dd>{imported.mlflow_model} v{imported.mlflow_version}</dd></div>
            : <div><dt>학습 데이터</dt><dd>{datasetName ?? "미기록"}</dd></div>}
          {!model.runtime.classification&&!model.runtime.regression&&<div><dt>학습 점수 계산</dt><dd>{recordedRows(creation.training_score_summary.score_count)}</dd></div>}
        </dl>
        <ModelTrainingInput model={creation} />
      </section>
      {Object.keys(creation.params).length>0 && <details className="md-disclosure">
        <summary>학습 설정</summary>
        <dl className="md-facts-grid">{Object.entries(creation.params).map(([name,value])=>
          <div key={name}><dt>{name}</dt><dd><code>{JSON.stringify(value)}</code></dd></div>)}</dl>
      </details>}
    </>}
    <details className="md-disclosure">
      <summary>실행 환경 및 식별자</summary>
      <dl className="md-facts-grid">
        <div><dt>모델 버전 ID</dt><dd><code>{model.id}</code></dd></div>
        {creation && <><div><dt>{imported ? "연결 작업" : "학습 작업"}</dt><dd><code>{creation.job_id}</code></dd></div>
          {imported ? imported.run_id && <div><dt>MLflow Run</dt><dd><code>{imported.run_id}</code></dd></div>
            : <><div><dt>데이터 ID</dt><dd><code>{creation.dataset_id}</code></dd></div>
              <div><dt>데이터 버전</dt><dd><code>{creation.dataset_version}</code></dd></div></>}</>}
        {libraries.map(([key,value])=><div key={key}><dt>{key==="scikit_learn" ? "scikit-learn" : key}</dt><dd>{String(value)}</dd></div>)}
      </dl>
    </details>
  </section>;
}
