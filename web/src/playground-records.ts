/** Playground가 모델과 함께 공개한 기록을 읽는 조회. 공개한 기록만 사용해 어느 계정에서나 같은 화면을 보인다. */
import { ApiError, request } from "./api";
import type { ModelOfferingState, ModelRevision, PublicSource, PublishedRecord } from "./types";

type Read = <T>(path: string) => Promise<T>;

/** 화면을 떠나면 이어지는 조회까지 중단한다. */
export function recordReader(signal: AbortSignal): Read {
  return <T>(path: string) => request<T>(path, { signal });
}

/** 아직 등록하지 않은 자원은 null로 읽는다. */
export const unlessMissing = <T>(reading: Promise<T>) => reading.catch((cause: unknown) => {
  if (cause instanceof ApiError && cause.status === 404) return null;
  throw cause;
});

/** 제공자가 정한 순서의 공개 기록. 같은 모델 그룹의 다른 버전으로 계산한 결과일 수 있다. */
export async function publishedRecords(model: ModelRevision, read: Read): Promise<PublishedRecord[]> {
  return (await read<ModelOfferingState>("/api/ml/models/" + encodeURIComponent(model.id) + "/offering")).published_records ?? [];
}

export const timelinePath = (resultId: string, query: URLSearchParams) =>
  "/api/ml/scoring/results/" + encodeURIComponent(resultId) + "/timeline?" + query;

/** 제공처가 사건을 기록한 공개 원본을 이 모델로 계산한 공개 기록.
 *  시각이 없는 날짜 기록은 사건의 시간 구간과 맞출 수 없어 제외한다. */
export async function recordsWithEvents(model: ModelRevision, read: Read, accepts: (event: PublicSource["events"][number]) => boolean) {
  const [records, sources] = await Promise.all([publishedRecords(model, read), read<PublicSource[]>("/api/public-datasets")]);
  return records.flatMap(({ result, note, public_source_id }) => {
    const source = sources.find(item => item.id === public_source_id && item.topic === model.topic_id && item.events.some(accepts));
    return source && result.model_revision_id === model.id && result.score_summary.observation_time_kind !== "calendar_date"
      ? [{ result, sourceName: note, source }] : [];
  });
}
