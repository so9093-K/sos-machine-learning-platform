/** Playground가 실제 기록을 보이기 위해 같은 모델의 완료된 분석을 찾는 조회. */
import { ApiError, request } from "./api";
import type { Dataset, Job, JobPage, ModelRevision, PublicSource, ScoringResult } from "./types";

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

/** 최근에 완료한 순서의 분석 결과. labeled는 정답이나 실제값 컬럼을 지정한 분석이다. */
export async function completedScores(model: ModelRevision, read: Read) {
  const page = await read<JobPage>("/api/jobs?kind=ml_score&status=Succeeded&limit=20&model_revision_id=" + encodeURIComponent(model.id));
  return page.items.flatMap(job => typeof job.result?.scoring_result_id === "string" && job.dataset_id
    ? [{ resultId: job.result.scoring_result_id, datasetId: job.dataset_id, labeled: typeof job.spec.label_column === "string" }] : []);
}

export const timelinePath = (resultId: string, query: URLSearchParams) =>
  "/api/ml/scoring/results/" + encodeURIComponent(resultId) + "/timeline?" + query;

/** 제공처가 사건을 기록한 공개 원본으로 만든 데이터를 이 모델로 계산한 분석. 최근에 완료한 순서로 찾는다.
 *  시각이 없는 날짜 기록은 사건의 시간 구간과 맞출 수 없어 제외한다. */
export async function* analysesWithEvents(model: ModelRevision, signal: AbortSignal,
  accepts: (event: PublicSource["events"][number]) => boolean) {
  const { read, readExisting } = analysisReader(signal);
  const sources = (await read<PublicSource[]>("/api/public-datasets"))
    .filter(source => source.topic === model.topic_id && source.events.some(accepts));
  if (!sources.length) return;
  const checked = new Map<string, { name: string; source?: PublicSource }>();
  for (const { resultId, datasetId } of await completedScores(model, read)) {
    let origin = checked.get(datasetId);
    if (!origin) {
      const dataset = await readExisting<Dataset>("/api/datasets/" + encodeURIComponent(datasetId));
      const producer = dataset?.source_job_id
        ? await readExisting<Job>("/api/jobs/" + encodeURIComponent(dataset.source_job_id)) : null;
      const provenance = producer?.result?.public_source as { id?: unknown } | undefined;
      origin = { name: dataset?.name ?? "", source: sources.find(source => source.id === provenance?.id) };
      checked.set(datasetId, origin);
    }
    if (!origin.source) continue;
    const result = await readExisting<ScoringResult>("/api/ml/scoring/results/" + encodeURIComponent(resultId));
    if (!result || result.model_revision_id !== model.id || result.score_summary.observation_time_kind === "calendar_date") continue;
    yield { result, sourceName: origin.name, source: origin.source };
  }
}
