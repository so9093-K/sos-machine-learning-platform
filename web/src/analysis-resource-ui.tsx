import { useEffect, useState } from "react";
import { request } from "./api";
import { type MLResourceKind } from "./PlatformNavigation";
import type { Dataset } from "./types";
import { formatRecordedAt, jobStatusLabel } from "./display-format";
export type OpenResource = (kind: MLResourceKind, id: string) => void;
export function shortId(id: string): string {
  return id.length > 12 ? id.slice(0, 8) + "…" : id;
}
/** 결과가 가리키는 Dataset 이름을 조회한다. 조회할 수 없으면 짧은 ID로 표시한다. */
export function useDatasetName(id: string | null | undefined): string {
  const [name, setName] = useState<{ id: string; name: string } | null>(null);
  useEffect(() => {
    if (!id) return;
    let active = true;
    void request<Dataset>(`/api/datasets/${encodeURIComponent(id)}`)
      .then(value => { if (active) setName({ id, name: value.name }); })
      .catch(() => { if (active) setName({ id, name: shortId(id) }); });
    return () => { active = false; };
  }, [id]);
  if (!id) return "";
  return name?.id === id ? name.name : shortId(id);
}

export function revisionId(job: { result: { [key: string]: unknown } | null }, key: string): string | null {
  const value = job.result?.[key];
  return typeof value === "string" ? value : null;
}

type JobRow = { status: string; created_at: string; error?: string | null; error_code?: string | null };
/** 작업 이력 한 줄: 대상·구별 정보·상태·시각을 보이고 실패하면 원인 메시지를 함께 보인다. */
export function JobRowSummary({ job, subject, detail }: { job: JobRow; subject: string; detail?: string | null }) {
  return <span className="ml-resource-row-summary">
    <strong>{subject}</strong>
    <small>{detail && `${detail} · `}{jobStatusLabel(job.status)} · {formatRecordedAt(job.created_at)}</small>
    {job.status === "Failed" && <small className="ml-resource-row-error" title={job.error_code ?? undefined}>
      {job.error ?? job.error_code ?? "작업 실패"}</small>}
  </span>;
}

