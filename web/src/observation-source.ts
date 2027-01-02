import { jsonPost, request } from "./api";
import type { Dataset, Preview, ScoringObservations, ScoringResult } from "./types";

export const DEFAULT_OBSERVATION_ID_COLUMN = "sos_observation_id";
const uuid4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
type Observation = ScoringObservations["items"][number];

export type SourceObservation = { datasetId: string; version: string; column: string; value: string };

/** 기본 UUID 컬럼이 실제 조회 행에 있을 때만 불변 원본 참조를 만든다. */
export function datasetObservationRef(dataset: Pick<Dataset,"id"|"version">, row: Record<string,unknown>): SourceObservation | null {
  const value = row[DEFAULT_OBSERVATION_ID_COLUMN];
  return typeof value === "string" && uuid4.test(value)
    ? {datasetId:dataset.id,version:dataset.version,column:DEFAULT_OBSERVATION_ID_COLUMN,value} : null;
}

export function isObservationId(value: string): boolean { return uuid4.test(value); }

/** 순위나 결과 행 번호가 아니라 Scoring에 실제 고정된 Dataset 판본과 관측 ID만 연결한다. */
export function sourceObservation(result: Pick<ScoringResult,"score_summary"> & Partial<Pick<ScoringResult,"dataset_id"|"dataset_version">>, observation: Observation): SourceObservation | null {
  const identity = result.score_summary.observation_identity;
  if (!result.dataset_id || !result.dataset_version || !identity || typeof identity !== "object" || Array.isArray(identity)) return null;
  const item = identity as Record<string, unknown>;
  if (item.kind !== "opaque_uuid4" || item.dataset_id !== result.dataset_id ||
      item.dataset_version !== result.dataset_version || typeof item.source_column !== "string" ||
      !item.source_column || !observation.observation_id || !uuid4.test(observation.observation_id)) return null;
  return {datasetId: result.dataset_id, version: result.dataset_version,
    column: item.source_column, value: observation.observation_id};
}

/** 기존 데이터 조건 조회를 사용한다. 해당 원본을 읽을 권한이 없는 사용자는 조회할 수 없다. */
export async function readSourceObservation(source: SourceObservation): Promise<{dataset: Dataset; row: Preview["rows"][number]; metadata: Preview["column_metadata"]}> {
  const path = "/api/datasets/" + encodeURIComponent(source.datasetId);
  const dataset = await request<Dataset>(path);
  if (dataset.id !== source.datasetId || dataset.version !== source.version)
    throw new Error("분석에 사용한 데이터 버전과 일치하지 않습니다.");
  // Dataset ID는 불변 판본을 가리킨다. 중복 행이 있다면 첫 행을 임의로 선택하지 않는다.
  const result = await jsonPost<Preview>(path + "/query", {
    filters: [{column:source.column, op:"eq", value:source.value}], limit:2,
  });
  if (result.returned_rows !== 1 || result.rows.length !== 1 ||
      result.rows[0][source.column] !== source.value)
    throw new Error("원본 데이터에서 해당 관측을 찾지 못했거나 식별자가 중복됩니다.");
  return {dataset, row:result.rows[0], metadata:result.column_metadata};
}


/** 자료형이 시각임을 명시한 컬럼만 자동 제안한다. 문자열 시각은 사용자가 선택할 수 있다. */
export function observationTimeOptions<T extends {name:string;dtype:string}>(columns: readonly T[]) {
  const aware=(col:T)=>/^Datetime\(.*time_zone='[^']+'\)$/.test(col.dtype);
  const candidates=columns.filter(col=>aware(col)||col.dtype==="Date"||/^(String|Utf8)$/i.test(col.dtype));
  const dated=candidates.filter(col=>aware(col)||col.dtype==="Date");
  return {candidates, suggested:dated.length===1?dated[0].name:""};
}
