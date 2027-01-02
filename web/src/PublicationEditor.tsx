/** 모델과 함께 공개할 항목을 고르고 설명을 적는 목록. 평가와 실제 기록의 공개 설정이 함께 쓴다. */
import { useEffect, useState } from "react";
import { formatError } from "./api";

type Publication = { id: string; note: string };
// 서버의 공개 항목 계약(schemas.py의 PublishedNote, MAX_PUBLISHED_ITEMS)과 같은 값이다.
const MAX_ITEMS = 10, MAX_NOTE = 300;

export function PublicationEditor({ published, choices, hint, noteLabel, placeholder, saveLabel, onSave }: {
  published: readonly Publication[]; choices: readonly { id: string; title: string; detail?: string }[];
  hint: string; noteLabel: string; placeholder: string; saveLabel: string; onSave: (items: Publication[]) => Promise<void>;
}) {
  const [draft, setDraft] = useState<Record<string, { selected: boolean; note: string }>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const saved = JSON.stringify(published);
  useEffect(() => { setDraft(Object.fromEntries(published.map(item => [item.id, { selected: true, note: item.note }]))); }, [saved]);
  // 이미 공개한 순서를 유지한다. Playground는 앞의 기록부터 사용한다.
  const chosen = [...new Set([...published, ...choices].map(item => item.id))]
    .flatMap(id => draft[id]?.selected ? [{ id, note: draft[id].note.trim() }] : []);
  const missingNote = chosen.some(item => !item.note);
  async function save() {
    setSaving(true); setError("");
    try { await onSave(chosen); } catch (cause) { setError(formatError(cause)); } finally { setSaving(false); }
  }
  return <div className="publication-editor">
    <p className="hint">{hint}</p>
    <ul className="public-source-parts">{choices.map(choice => {
      const value = draft[choice.id] ?? { selected: false, note: "" };
      const update = (next: Partial<typeof value>) => setDraft(current => ({ ...current, [choice.id]: { ...value, ...next } }));
      return <li key={choice.id}><div>
        <label className="public-source-consent"><input type="checkbox" checked={value.selected}
          onChange={event => update({ selected: event.target.checked })} />{choice.title}</label>
        {choice.detail && <p className="hint">{choice.detail}</p>}
        {value.selected && <label>{noteLabel}
          <input value={value.note} maxLength={MAX_NOTE} placeholder={placeholder} onChange={event => update({ note: event.target.value })} /></label>}
      </div></li>;
    })}</ul>
    {error && <p role="alert">{error}</p>}
    <button type="button" disabled={saving || missingNote || chosen.length > MAX_ITEMS} onClick={() => void save()}>
      {saving ? "저장 중…" : `${saveLabel} (${chosen.length}개)`}</button>
    {missingNote && <p className="hint">{noteLabel} 필수</p>}
    {chosen.length > MAX_ITEMS && <p className="hint">최대 {MAX_ITEMS}개</p>}
  </div>;
}
