/** 모델을 소유한 계정이 Playground에 함께 공개할 분석과 설명을 정한다. */
import { useEffect, useState } from "react";
import { formatError, request } from "./api";
import { formatRecordedAt } from "./display-format";
import type { JobPage, ModelOfferingState } from "./types";

type Choice = { id: string; rows: number; createdAt: string; otherVersion: boolean };
type Draft = Record<string, { selected: boolean; note: string }>;

export function PublishedRecordsEditor({ modelId, offering, onSaved }: {
  modelId: string; offering: ModelOfferingState; onSaved: (value: ModelOfferingState) => void;
}) {
  const [own, setOwn] = useState<Choice[] | null>(null);
  const [loadError, setLoadError] = useState("");
  const [draft, setDraft] = useState<Draft>({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const published = offering.published_records ?? [];
  useEffect(() => {
    let active = true;
    void request<JobPage>("/api/jobs?kind=ml_score&status=Succeeded&limit=50&model_revision_id=" + encodeURIComponent(modelId))
      .then(page => { if (active) setOwn(page.items.flatMap(({ result, created_at }) => typeof result?.scoring_result_id === "string"
        ? [{ id: result.scoring_result_id, rows: Number(result.row_count), createdAt: created_at, otherVersion: false }] : [])); })
      .catch(cause => { if (active) setLoadError(formatError(cause)); });
    return () => { active = false; };
  }, [modelId]);
  useEffect(() => {
    setDraft(Object.fromEntries(published.map(item => [item.result.id, { selected: true, note: item.note }])));
  }, [offering.published_records]);
  if (loadError) return <p role="alert">분석 목록 조회 실패 · {loadError}</p>;
  if (!own) return <p role="status" className="hint">분석 목록 조회 중</p>;
  // 같은 모델 그룹의 다른 버전으로 공개한 기록도 목록에 남겨, 저장할 때 빠지지 않게 한다.
  const choices: Choice[] = [...published.filter(item => !own.some(choice => choice.id === item.result.id)).map(({ result }) =>
    ({ id: result.id, rows: result.row_count, createdAt: result.created_at, otherVersion: result.model_revision_id !== modelId })), ...own];
  if (!choices.length) return <p className="hint">이 모델의 분석 기록 없음</p>;
  // 공개한 순서를 유지한다. Playground는 앞의 기록부터 사용한다.
  const chosen = [...published.map(item => item.result.id), ...choices.map(choice => choice.id)]
    .filter((id, index, ids) => ids.indexOf(id) === index && draft[id]?.selected);
  const missingNote = chosen.some(id => !draft[id].note.trim());
  async function save() {
    setSaving(true); setSaveError("");
    try {
      onSaved(await request<ModelOfferingState>("/api/ml/models/" + encodeURIComponent(modelId) + "/offering/records", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ records: chosen.map(id => ({ scoring_result_id: id, note: draft[id].note.trim() })) }),
      }));
    } catch (cause) { setSaveError(formatError(cause)); }
    finally { setSaving(false); }
  }
  return <div className="published-evaluations-editor">
    <p className="hint">모델 이용자의 Playground에 표시할 분석 · 관측값과 결과 공개, 원본 데이터 비공개</p>
    <ul className="public-source-parts">{choices.map(choice => {
      const value = draft[choice.id] ?? { selected: false, note: "" };
      const update = (next: Partial<typeof value>) => setDraft(current => ({ ...current, [choice.id]: { ...value, ...next } }));
      return <li key={choice.id}><div>
        <label className="public-source-consent"><input type="checkbox" checked={value.selected} onChange={event => update({ selected: event.target.checked })} />
          {formatRecordedAt(choice.createdAt)} · {choice.rows.toLocaleString("ko-KR")}건{choice.otherVersion && " · 다른 버전의 분석"}</label>
        {value.selected && <label>기록 설명
          <input value={value.note} maxLength={300} placeholder="예: 2025년 시간별 실제 수요와 예측" onChange={event => update({ note: event.target.value })} /></label>}
      </div></li>;
    })}</ul>
    {saveError && <p role="alert">{saveError}</p>}
    <button type="button" disabled={saving || missingNote || chosen.length > 10} onClick={() => void save()}>{saving ? "저장 중…" : `공개 기록 저장 (${chosen.length}개)`}</button>
    {missingNote && <p className="hint">공개 기록의 설명 필수</p>}
  </div>;
}
