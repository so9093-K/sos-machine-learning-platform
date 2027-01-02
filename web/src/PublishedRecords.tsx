/** 모델을 소유한 계정이 Playground에 함께 공개할 분석과 설명을 정한다. */
import { useEffect, useState } from "react";
import { formatError, jsonPut, request } from "./api";
import { formatRecordedAt } from "./display-format";
import { PublicationEditor } from "./PublicationEditor";
import type { JobPage, ModelOfferingState } from "./types";

type Choice = { id: string; title: string };
const title = (createdAt: string, rows: number) => formatRecordedAt(createdAt) + " · " + rows.toLocaleString("ko-KR") + "건";

export function PublishedRecordsEditor({ modelId, offering, onSaved }: {
  modelId: string; offering: ModelOfferingState; onSaved: (value: ModelOfferingState) => void;
}) {
  const [own, setOwn] = useState<Choice[] | null>(null);
  const [error, setError] = useState("");
  const path = "/api/ml/models/" + encodeURIComponent(modelId) + "/offering/records";
  const published = offering.published_records ?? [];
  useEffect(() => {
    let active = true;
    void request<JobPage>("/api/jobs?kind=ml_score&status=Succeeded&limit=50&model_revision_id=" + encodeURIComponent(modelId))
      .then(page => { if (active) setOwn(page.items.flatMap(({ result, created_at }) => typeof result?.scoring_result_id === "string"
        ? [{ id: result.scoring_result_id, title: title(created_at, Number(result.row_count)) }] : [])); })
      .catch(cause => { if (active) setError(formatError(cause)); });
    return () => { active = false; };
  }, [modelId]);
  if (error) return <p role="alert">분석 목록 조회 실패 · {error}</p>;
  if (!own) return <p role="status" className="hint">분석 목록 조회 중</p>;
  // 같은 모델 그룹의 다른 버전으로 공개한 기록도 목록에 남겨, 저장할 때 빠지지 않게 한다.
  const choices = [...published.filter(item => !own.some(choice => choice.id === item.result.id)).map(({ result }) => ({ id: result.id,
    title: title(result.created_at, result.row_count) + (result.model_revision_id === modelId ? "" : " · 다른 버전의 분석") })), ...own];
  if (!choices.length) return <p className="hint">이 모델의 완료된 분석 없음</p>;
  return <PublicationEditor published={published.map(({ result, note }) => ({ id: result.id, note }))} choices={choices}
    hint="모델 이용자의 Playground에 표시할 분석 · 관측값과 결과 공개, 원본 데이터 비공개"
    noteLabel="기록 설명" placeholder="예: 2025년 시간별 실제 수요와 예측" saveLabel="공개 기록 저장"
    onSave={async items => onSaved(await jsonPut<ModelOfferingState>(path, { records: items.map(({ id, note }) => ({ scoring_result_id: id, note })) }))} />;
}
