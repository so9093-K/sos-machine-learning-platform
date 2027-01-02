/** Playground가 실제 기록을 보이기 위해 같은 모델의 완료된 분석을 찾는 조회. */
import { ApiError, request } from "./api";
import type { JobPage, ModelRevision } from "./types";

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

/** 최근에 완료한 순서의 분석 결과. */
export async function completedScores(model: ModelRevision, read: Read) {
  const page = await read<JobPage>("/api/jobs?kind=ml_score&status=Succeeded&limit=20&model_revision_id=" + encodeURIComponent(model.id));
  return page.items.flatMap(job => typeof job.result?.scoring_result_id === "string" && job.dataset_id
    ? [{ resultId: job.result.scoring_result_id, datasetId: job.dataset_id }] : []);
}
