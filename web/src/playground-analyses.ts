/** Playground가 실제 기록을 보이기 위해 같은 모델의 완료된 분석을 찾는 조회. */
import { ApiError, request } from "./api";
import type { Dataset, Job, JobPage, ModelOfferingState, ModelRevision, PublicSource, PublishedRecord, ScoringResult } from "./types";

type Read = <T>(path: string) => Promise<T>;

/** 화면을 떠나면 이어지는 조회까지 중단한다. */
export function analysisReader(signal: AbortSignal) {
  const read: Read = <T>(path: string) => request<T>(path, { signal });
  // 삭제했거나 권한이 없는 지난 자원은 건너뛰고 다음 분석을 찾는다.
  const readExisting = <T>(path: string) => read<T>(path).catch((cause: unknown) => {
    if (cause instanceof ApiError && (cause.status === 403 || cause.status === 404)) return null;
    throw cause;
  });
  return { read, readExisting };
}

/** 비교 화면이 쓰는 분석 결과. 제공자가 공개한 기록에는 원본 Dataset과 실행 기록이 없다. */
export type RecordedResult = PublishedRecord["result"] & Partial<Pick<ScoringResult, "dataset_id" | "dataset_version">>
  & { /** 관측값만 읽을 수 있고 원본 분석은 열 수 없다. */ recordsOnly?: boolean };
/** note와 publicSourceId는 제공자가 모델과 함께 공개한 기록에만 있다. */
export type RecordedAnalysis = { result: RecordedResult; note?: string; publicSourceId?: string | null };

/** 모델과 함께 공개한 기록, 그다음 자신이 최근에 완료한 분석. 앞에서 찾으면 나머지는 읽지 않는다.
 *  공개한 기록은 같은 모델 그룹의 다른 버전으로 계산한 결과일 수 있다. */
export async function* recordedAnalyses(model: ModelRevision, { read, readExisting }: ReturnType<typeof analysisReader>): AsyncGenerator<RecordedAnalysis> {
  const id = encodeURIComponent(model.id);
  const published = (await read<ModelOfferingState>("/api/ml/models/" + id + "/offering")).published_records ?? [];
  for (const record of published)
    yield { result: { ...record.result, recordsOnly: !record.can_open_analysis }, note: record.note, publicSourceId: record.public_source_id };
  const page = await read<JobPage>("/api/jobs?kind=ml_score&status=Succeeded&limit=20&model_revision_id=" + id);
  for (const { result: output } of page.items) {
    const resultId = output?.scoring_result_id;
    if (typeof resultId !== "string" || published.some(record => record.result.id === resultId)) continue;
    const result = await readExisting<ScoringResult>("/api/ml/scoring/results/" + encodeURIComponent(resultId));
    if (result?.model_revision_id === model.id) yield { result };
  }
}

export const timelinePath = (resultId: string, query: URLSearchParams) =>
  "/api/ml/scoring/results/" + encodeURIComponent(resultId) + "/timeline?" + query;

/** 제공처가 사건을 기록한 공개 원본으로 만든 데이터를 이 모델로 계산한 분석.
 *  시각이 없는 날짜 기록은 사건의 시간 구간과 맞출 수 없어 제외한다. */
export async function* analysesWithEvents(model: ModelRevision, signal: AbortSignal,
  accepts: (event: PublicSource["events"][number]) => boolean) {
  const reader = analysisReader(signal), { read, readExisting } = reader;
  const sources = (await read<PublicSource[]>("/api/public-datasets"))
    .filter(source => source.topic === model.topic_id && source.events.some(accepts));
  if (!sources.length) return;
  const origins = new Map<string, { name: string; sourceId?: unknown }>();
  for await (const { result, note, publicSourceId } of recordedAnalyses(model, reader)) {
    if (result.model_revision_id !== model.id || result.score_summary.observation_time_kind === "calendar_date") continue;
    let origin = result.dataset_id ? origins.get(result.dataset_id) : { name: note ?? "", sourceId: publicSourceId };
    if (!origin) {
      const dataset = await readExisting<Dataset>("/api/datasets/" + encodeURIComponent(result.dataset_id!));
      const producer = dataset?.source_job_id
        ? await readExisting<Job>("/api/jobs/" + encodeURIComponent(dataset.source_job_id)) : null;
      origin = { name: dataset?.name ?? "", sourceId: (producer?.result?.public_source as { id?: unknown } | undefined)?.id };
      origins.set(result.dataset_id!, origin);
    }
    const source = sources.find(item => item.id === origin.sourceId);
    if (source) yield { result, sourceName: origin.name, source };
  }
}
