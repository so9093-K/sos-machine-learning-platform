/** 모델 입력값과 계산 스냅샷의 변환. 화면·작업 실행에 의존하지 않는다. */
import type { RecordedResult } from "./playground-analyses";
import type { Job, ModelRevision, ScoringObservations } from "./types";
import { observationContextLabel } from "./observation-context";
import { datasetObservationRef, sourceObservation, type SourceObservation } from "./observation-source";
import type { Dataset } from "./types";

export function exampleValues(model: ModelRevision): Record<string, string> | null {
  const medians = model.runtime?.feature_reference_medians;
  const dtypes = model.runtime?.feature_dtypes;
  if (!Array.isArray(medians) || !Array.isArray(dtypes) ||
      medians.length !== model.features.length || dtypes.length !== model.features.length ||
      !medians.every(value => typeof value === "number" && Number.isFinite(value))) return null;
  return Object.fromEntries(model.features.map((name, i) => {
    const dtype = String(dtypes[i]);
    const value = dtype.startsWith("Int") || dtype.startsWith("UInt")
      ? Math.round(medians[i] as number) : medians[i];
    return [name, String(Math.max(dtype.startsWith("UInt") ? 0 : -Infinity, value))];
  }));
}

function playgroundNumberValid(raw: string, dtype: string): boolean {
  if (!raw.trim()) return false;
  const value = Number(raw);
  if (!Number.isFinite(value)) return false;
  if (/^U?Int(8|16|32|64)$/.test(dtype)) {
    if (!Number.isSafeInteger(value)) return false;
    const bits = Number(dtype.match(/\d+$/)?.[0] ?? "0");
    const unsigned = dtype.startsWith("UInt");
    const low = unsigned ? 0 : -(2 ** (bits - 1));
    const high = Math.min(Number.MAX_SAFE_INTEGER,
      unsigned ? 2 ** bits - 1 : 2 ** (bits - 1) - 1);
    return value >= low && value <= high;
  }
  if (dtype === "Float32") return Math.abs(value) <= 3.4028234663852886e38;
  return dtype === "Float64";
}

/** 분석 입력 선택에서 이미 조회한 불변 결과의 집계만 함께 보존한다. */
export type ScoringReference = Pick<RecordedResult,"id"|"model_revision_id"|"dataset_id"|"dataset_version"|"row_count"|"score_summary"|"feature_names"|"recordsOnly">;
export function scoringReferenceFor(result: RecordedResult): ScoringReference {
  return {recordsOnly:result.recordsOnly,id:result.id,model_revision_id:result.model_revision_id,dataset_id:result.dataset_id,dataset_version:result.dataset_version,row_count:result.row_count,score_summary:result.score_summary,feature_names:result.feature_names};
}

export type DatasetInputDraft = {token:string;dataset:Pick<Dataset,"id"|"version"|"name">;values:Record<string,unknown>};
/** Dataset 관측값은 새로운 Job을 만들지 않고 편집 초깃값으로만 전달한다. */
export type ObservationExperiment = {
  id: string;
  modelRevisionId: string;
  fields: Record<string, string>;
  /** 저장된 실제 클래스와 선택적 관측 레이블. 점수로 다시 추정하지 않는다. */
  predictedClass?: 0|1;
  observedLabel?: 0|1;
  /** 이 입력을 고른 비교 화면에서 차이가 컸던 특성. 사용자가 관심 특성을 바꾸기 전에만 먼저 표시한다. */
  interests?: string[];
} & (
  | { rowIndex: number; observedAt?: string | null; observationGroup?: string | null; datasetReference?:SourceObservation; scoreReference: ScoringReference; originalScore: number; sourceName?: string }
  | { datasetId: string | undefined; datasetVersion: string | undefined; sourceName: string; originalScore: null; datasetReference?: SourceObservation; edited?: boolean }
  | { jobId: string; rowIndex: number; sourceName: string; originalScore: number; job: Job }
);

const MISSING = "null";
export function fieldValue(raw: string | undefined): number | null {
  return raw === MISSING || raw == null || !raw.trim() ? null : Number(raw);
}
export function playgroundFieldValid(raw: string, dtype: string, inputKind?: ModelRevision["playground_input_kind"]): boolean {
  if (dtype === "String") return inputKind === "url" && raw.trim().length > 0 && /^https?:\/\//i.test(raw);
  return raw === MISSING ? playgroundNumberValid("0", dtype) : playgroundNumberValid(raw, dtype);
}
function fieldText(value: unknown): string {
  return value === null ? MISSING : typeof value === "number" && Number.isFinite(value) ? String(value) : "";
}
export function sourceLabel(source: ObservationExperiment) {
  return "scoreReference" in source ? `${source.sourceName ?? "분석 결과"} · ${observationContextLabel({observed_at:source.observedAt,observation_group:source.observationGroup,row_index:source.rowIndex},source.scoreReference.score_summary)}`
    : "datasetId" in source ? source.edited ? source.sourceName : `${source.sourceName} · ${source.datasetReference ? "원본 관측값" : "조회 입력값"}` : source.sourceName;
}

/** 관측값 전체가 선택 모델의 Playground 입력 계약에 맞을 때에만 전달한다. */
export function observationInputForPlayground(
  model: ModelRevision, values: Record<string, unknown>,
): { fields: Record<string, string> | null; invalid: string[] } {
  const dtypes = model.runtime?.feature_dtypes;
  const invalid: string[] = [];
  const fields: Record<string, string> = {};
  model.features.forEach((name, index) => {
    const value = values[name];
    const dtype = Array.isArray(dtypes) ? String(dtypes[index] ?? "") : "";
    const raw = dtype === "String" && typeof value === "string" ? value : fieldText(value);
    if (!playgroundFieldValid(raw, dtype, model.playground_input_kind)) invalid.push(name);
    else fields[name] = raw;
  });
  return { fields: invalid.length ? null : fields, invalid };
}

/** 조회 결과의 위치가 아니라 실제 입력 또는 불변 UUID 참조를 이어 쓴다. */
export function datasetObservationInput(model: ModelRevision, dataset: Pick<Dataset,"id"|"version"|"name">,
  row: Record<string,unknown>, ref = datasetObservationRef(dataset,row)): ObservationExperiment | null {
  const prepared = observationInputForPlayground(model,row);
  if (!prepared.fields) return null;
  return {id: ref ? "dataset:"+ref.datasetId+":"+ref.version+":"+ref.value : "dataset-input:"+dataset.id,
    datasetId:dataset.id,datasetVersion:dataset.version,sourceName:dataset.name,modelRevisionId:model.id,
    fields:prepared.fields,originalScore:null,...(ref?{datasetReference:ref}:{})};
}

const OUTPUT_FIELDS: Record<string, string> = { binary_classification_v1: "positive_score", value_prediction_v1: "predicted_value" };
/** 모델의 출력 형식이 정한 값. 분류 모델은 대상 클래스 점수, 값 예측 모델은 예측값, 나머지는 이상 점수이며 계산되지 않은 값은 null이다. */
export function outputScore(model: ModelRevision, output: object | null | undefined): number | null {
  const score = (output as Record<string, unknown> | null | undefined)?.[OUTPUT_FIELDS[model.output_type] ?? "anomaly_score"];
  return typeof score === "number" && Number.isFinite(score) ? score : null;
}

/** URL·선택기·시간 탐색에서 같은 저장 관측을 같은 입력으로 사용한다. */
export function scoredObservationInput(model: ModelRevision, reference: ScoringReference,
  row: ScoringObservations["items"][number], sourceName?: string): ObservationExperiment | null {
  const score = outputScore(model, row);
  if (reference.model_revision_id !== model.id || score === null) return null;
  const prepared = observationInputForPlayground(model, row.features);
  if (!prepared.fields) return null;
  const datasetReference=sourceObservation(reference,row);
  return {id:"scoring:"+reference.id+":"+row.row_index, modelRevisionId:model.id,
    rowIndex:row.row_index, fields:prepared.fields, observedAt:row.observed_at,
    ...(reference.score_summary.observation_group_column ? {observationGroup:row.observation_group} : {}),
    originalScore:score, scoreReference:reference, sourceName,
    ...(datasetReference?{datasetReference}:{}),
    ...(row.predicted_class===0||row.predicted_class===1?{predictedClass:row.predicted_class}:{}),
    ...(row.label===0||row.label===1?{observedLabel:row.label}:{})};
}

/** 저장된 기록, 또는 그 기록의 값을 고친 입력. 저장된 점수는 고치기 전 값의 결과이므로 고친 입력에는 넘기지 않는다. */
export function recordInput(model: ModelRevision, result: RecordedResult, row: ScoringObservations["items"][number],
  sourceName: string | undefined, edited: Record<string, number | null> | null): ObservationExperiment | null {
  const original = scoredObservationInput(model, scoringReferenceFor(result), row, sourceName);
  if (!original || !edited) return original;
  const changed = model.features.filter(name => edited[name] !== (row.features[name] ?? null));
  return {id:original.id+":"+changed.map(name=>name+"="+edited[name]).join("&"), modelRevisionId:model.id, fields:asFields(edited),
    datasetId:result.dataset_id, datasetVersion:result.dataset_version, originalScore:null, edited:true,
    sourceName:sourceLabel(original)+" · "+changed.length+"개 값 수정"};
}

/** 현재 편집값이 실제로 성공한 Job에서 제출한 값과 일치하는지 확인한다. */
export function playgroundInputMatchesResult(
  fields: Record<string, string>, submitted: Record<string, unknown> | null | undefined,
  names: readonly string[],
): boolean {
  return Boolean(submitted) && Object.keys(submitted!).length === names.length &&
    names.every(name => {
      const raw = fields[name]?.trim() ?? "";
      const previous = submitted?.[name];
      return raw === MISSING ? previous === null : raw !== "" && Number.isFinite(Number(raw)) &&
        typeof previous === "number" && Number.isFinite(previous) &&
        Number(raw) === previous;
    });
}

/** 숫자 표기의 차이가 아니라 실제 모델에 전달될 값의 차이를 찾는다. */
export function playgroundChangedFeatures(
  fields: Record<string, string>, reference: Record<string, string>, names: readonly string[],
): string[] {
  return names.filter(name => {
    const current = fields[name]?.trim() ?? "";
    const baseline = reference[name]?.trim() ?? "";
    if (!current || !baseline || !Number.isFinite(Number(current)) ||
        !Number.isFinite(Number(baseline))) return current !== baseline;
    return Number(current) !== Number(baseline);
  });
}

export type PlaygroundRun = {
  modelRevisionId: string;
  features: Record<string, number | null>;
  score: number;
};
export type LatestPlaygroundRun = Omit<PlaygroundRun, "features"> & {
  features: Record<string, number | string | null>;
};

export type Experiment = PlaygroundRun & {
  id: string;
  label: string;
  job?: Job;
  origin?: ObservationExperiment | null;
  inputLabel?: string;
};

export const asFields = (values: Record<string, number | null>) =>
  Object.fromEntries(Object.entries(values).map(([name, value]) => [name, fieldText(value)]));
export const asValues = (fields: Record<string, string>) =>
  Object.fromEntries(Object.entries(fields).map(([name, value]) => [name, fieldValue(value)]));
