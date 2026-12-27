/** API 식별자·엔진 표기를 사용자 화면 표기와 분리한다. 원본 값은 title 등 기술 근거로 남긴다. */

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

/** 관측 시각을 UTC 기준의 읽기 쉬운 형태로 보여준다. 해석할 수 없는 값은 그대로 둔다. */
export function formatObservedAt(value: string): string {
  const time = Date.parse(value);
  if (Number.isNaN(time)) return value;
  return new Date(time).toISOString().replace("T", " ").replace(/(\.000)?Z$/, " UTC");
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

const algorithmLabels: Record<string, string> = { isolation_forest: "Isolation Forest" };
const explanationMethodLabels: Record<string, string> = {
  permutation_shap_median_v1: "특성별 점수 기여도 (SHAP)",
  median_reference_feature_replacement: "특성 변경 민감도",
};
const policyModeLabels: Record<string, string> = {
  fixed: "고정 임계값", quantile: "경보 비율 기준 분위수",
};
const scoreDirectionLabels: Record<string, string> = {
  higher_is_more_anomalous: "높을수록 이례적",
};

/** 모델 판본 표시. MLflow 등록 기록이 있으면 그 버전을, 없으면 SOS 판본 ID 앞부분을 보인다. */
export function modelVersionLabel(model: { id: string; registry_version?: string | null }): string {
  return model.registry_version ? "v" + model.registry_version : "버전 " + model.id.slice(0, 8);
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
