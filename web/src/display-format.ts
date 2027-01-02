/** API 식별자·엔진 표기를 사용자 화면 표기와 분리한다. 원본 값은 title 등 기술 근거로 남긴다. */
import type { ModelRevision } from "./types";
import { MEDIAN_REPLACEMENT_METHOD, SHAP_METHOD } from "./explanation-contract";

const jobStatusLabels: Record<string, string> = {
  Queued: "대기 중", Running: "진행 중", Succeeded: "완료", Failed: "실패", Cancelled: "취소됨",
  Interrupted: "중단됨",
};

export function jobStatusLabel(status: string): string {
  return jobStatusLabels[status] ?? status;
}

/** Polars 자료형의 Python 표현만 간결하게 바꾸며 자료형 이름 자체는 유지한다. */
export function formatDtype(dtype: string): string {
  const datetime = /^Datetime\(time_unit='\w+', time_zone=(?:'([^']+)'|None)\)$/.exec(dtype);
  if (datetime) return datetime[1] ? `Datetime (${datetime[1]})` : "Datetime";
  const decimal = /^Decimal\(precision=(\d+|None), scale=(\d+)\)$/.exec(dtype);
  if (decimal) return decimal[1] === "None" ? `Decimal (scale ${decimal[2]})`
    : `Decimal(${decimal[1]}, ${decimal[2]})`;
  if (/^Duration\(time_unit='\w+'\)$/.test(dtype)) return "Duration";
  return dtype;
}

/** 관측 날짜와 기록의 시각 의미를 보존하며 읽기 쉽게 보여준다. */
export type ObservationTimeKind = "instant" | "source_clock" | "calendar_date";
export function formatObservedAt(value: string, kind?: ObservationTimeKind): string {
  if (kind === "calendar_date" || /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const time = Date.parse(value);
  if (Number.isNaN(time)) return value;
  // Date는 밀리초만 보존한다. 원본의 더 정밀한 소수 초는 시간대 변환 후에도 같다.
  const fraction=value.match(/\.(\d+)(?:Z|[+-]\d{2}:?\d{2})$/)?.[1]?.replace(/0+$/,"") ?? "";
  const iso=new Date(time).toISOString();
  return iso.slice(0,19).replace("T"," ")+(fraction?"."+fraction:"")+(kind==="instant"?" UTC":"");
}

const roleLabels: Record<string, string> = {
  temporal: "시간", identifier: "식별자", categorical: "범주", numeric_measure: "수치",
  potentially_sensitive: "민감 정보 가능",
};
const basisLabels: Record<string, string> = {
  column_name_hint: "컬럼명", physical_dtype: "자료형", sample_cardinality: "고유값 수",
};

/** 역할 후보와 그 근거를 미확정 후보로 읽히도록 표기한다. */
export function roleCandidateLabel(role: string, basis: string): string {
  return `${roleLabels[role] ?? role} (${basisLabels[basis] ?? basis} 기준)`;
}

/** 생성·수정 시각처럼 사용자가 읽는 기록 시각은 브라우저 지역 시간으로 보여준다. */
export function formatRecordedAt(value: string): string {
  const time = Date.parse(value);
  return Number.isNaN(time) ? value : new Date(time).toLocaleString("ko-KR");
}

export function formatRecordedDate(value: string): string {
  const time = Date.parse(value);
  return Number.isNaN(time) ? value : new Date(time).toLocaleDateString("ko-KR");
}

const learningTypeLabels: Record<string, string> = { unsupervised: "비지도 학습", supervised: "지도 학습" };
const taskTypeLabels: Record<string, string> = { anomaly_detection: "이상 탐지", classification: "분류", regression: "회귀" };
const ANOMALY_SCORE_OUTPUT = "anomaly_score_v1";
const outputTypeLabels: Record<string, string> = { [ANOMALY_SCORE_OUTPUT]: "관측별 이상 점수", binary_classification_v1: "이진 분류", value_prediction_v1: "값 예측" };

export function learningTypeLabel(id: string): string {
  return Object.hasOwn(learningTypeLabels, id) ? learningTypeLabels[id] : id;
}
export function taskTypeLabel(id: string): string {
  return Object.hasOwn(taskTypeLabels, id) ? taskTypeLabels[id] : id;
}

/** 출력 표현은 주제의 기본 예시가 아니라 선택한 모델 판본의 출력 계약을 따른다. */
export function isAnomalyScoreOutput(outputType: string): boolean {
  return outputType === ANOMALY_SCORE_OUTPUT;
}
export function modelOutputLabel(outputType: string): string {
  return Object.hasOwn(outputTypeLabels, outputType) ? outputTypeLabels[outputType] : outputType;
}

type ModelOutput = Pick<ModelRevision, "output_type" | "runtime">;
export function scoreScaleLabel(scale:unknown):string|undefined {
  return scale==="standardized_mean_squared_reconstruction_error"?"표준화 재구성 평균제곱오차":
    scale==="negative_sklearn_score_samples"?"Isolation Forest 이상 점수":undefined;
}
export function modelOutputSummary(model: ModelOutput): string {
  const target = model.runtime.regression?.target;
  if (target) return "관측당 " + target.label + " 예측값 1개 · " + target.unit;
  if (!isAnomalyScoreOutput(model.output_type)) return "출력 형식 · " + modelOutputLabel(model.output_type);
  const output = model.runtime.output;
  const direction = output && typeof output === "object" && "score_direction" in output
    ? output.score_direction : null;
  const directionLabel = typeof direction === "string" && Object.hasOwn(scoreDirectionLabels, direction)
    ? scoreDirectionLabels[direction] : undefined;
  const scale=output&&typeof output==="object"&&"score_scale" in output?scoreScaleLabel(output.score_scale):undefined;
  return "관측당 이상 점수 1개" + (scale?" · "+scale:"") + (directionLabel ? " · " + directionLabel : "");
}

/** 목록과 화면 머리에서 쓰는 소개. 활용 설명의 첫 문단이며 나머지는 모델 상세에서 보인다.
 *  활용 목적 미지정 판본은 주제의 활용 안내로 대체하지 않고 실제 출력만 소개한다. */
export function modelUsageSummary(model: ModelOutput & Pick<ModelRevision, "usage_description">): string {
  return model.usage_description?.trim().split(/\n\s*\n/)[0] || modelOutputSummary(model);
}

export function modelLifecycleLabel(model: Pick<ModelRevision, "lifecycle_state" | "archived_at" | "group_archived_at">): string {
  if (model.lifecycle_state === "Deleted") return "삭제됨";
  if (model.lifecycle_state === "Deleting") return "삭제 중";
  return model.archived_at || model.group_archived_at ? "보관됨" : "활성";
}

const algorithmLabels: Record<string, string> = { isolation_forest: "Isolation Forest", pca_reconstruction: "PCA 재구성 오차", logistic_regression: "Logistic Regression", hist_gradient_boosting: "Gradient Boosting", ridge_gradient_boosting: "Ridge + Gradient Boosting" };
const explanationMethodLabels: Record<string, string> = {
  [SHAP_METHOD]: "특성별 점수 기여도 (SHAP)",
  [MEDIAN_REPLACEMENT_METHOD]: "특성 치환 민감도",
};
const policyModeLabels: Record<string, string> = {
  fixed: "고정 임계값", quantile: "경보 비율 기준 분위수",
};
const scoreDirectionLabels: Record<string, string> = {
  higher_is_more_anomalous: "높을수록 이례적",
  higher_is_more_positive: "높을수록 대상 클래스에 가까움",
  predicted_quantity: "예측 대상의 크기",
};

/** 모델 판본 표시. MLflow 등록 기록이 있으면 그 버전을, 없으면 SOS 판본 ID 앞부분을 보인다. */
export function modelVersionLabel(model: { id: string; registry_version?: string | null }): string {
  return model.registry_version ? "v" + model.registry_version : "버전 " + model.id.slice(0, 8);
}

/** 결측 입력을 학습 중앙값으로 대체하는 전처리. 로그 변환 여부와 관계없다. */
export function imputesTrainingMedian(model: { runtime: { preprocessing_mode?: string | null } }): boolean {
  return ["train_median_v1", "train_median_log1p_v1"].includes(model.runtime.preprocessing_mode ?? "");
}

/** 모델 이름은 조회 API가 권한에 맞춰 선택한다. 이름 없는 판본은 실제 ID로 구분한다. */
type ModelIdentity = { id: string; algorithm: string; display_name?: string | null; registry_version?: string | null };
export function modelTitle(model: ModelIdentity): string {
  return model.display_name?.trim() || (algorithmLabel(model.algorithm) +
    (model.registry_version ? " · " + model.id.slice(0, 8) : ""));
}
export function modelDisplayName(model: ModelIdentity): string {
  return `${modelTitle(model)} · ${modelVersionLabel(model)}`;
}

export function algorithmLabel(algorithm: string): string {
  return algorithmLabels[algorithm] ?? algorithm;
}
export function explanationMethodLabel(method: string): string {
  return explanationMethodLabels[method] ?? method;
}
export function policyModeLabel(mode: string): string {
  return policyModeLabels[mode] ?? mode;
}
export function scoreDirectionLabel(direction: string): string {
  return scoreDirectionLabels[direction] ?? direction;
}
