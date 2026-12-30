import { useEffect, useState } from "react";
import { DatasetQueryPanel, emptyQueryDraft, type QueryDraft } from "./DatasetQueryPanel";
import { DataPreviewGrid } from "./DataPreviewGrid";
import type { DatasetOverview, Preview } from "./types";

/** 데이터 조회 조건·표의 컬럼 표시 범위와 마지막 적용 결과. 탭을 오가도 유지하고 Dataset이 바뀌면 버린다.
 *
 *  다시 불러오기(revision 증가)는 이전 적용 결과를 폐기하지만 편집 중인 조건은 보존하므로,
 *  새 기본 미리보기가 나타나도 그 조건이 적용됐다고 표시하지 않는다.
 */
export function useDatasetQuery(datasetId: string, revision: number) {
  const [result, setResult] = useState<{
    datasetId: string; revision: number; data: Preview; explicitProjection: boolean
  } | null>(null);
  const [draftState, setDraftState] = useState<{ datasetId: string; draft: QueryDraft } | null>(null);
  const [pending, setPending] = useState<{ datasetId: string; revision: number } | null>(null);
  useEffect(() => {
    setResult(null); setDraftState(null); setPending(null);
  }, [datasetId]);
  const current = result?.datasetId === datasetId && result.revision === revision ? result : null;
  const draft = draftState?.datasetId === datasetId ? draftState.draft : emptyQueryDraft();
  const edited = draft.chosen.length > 0 || !!draft.filterColumn || !!draft.filterValue ||
    !!draft.sortColumn || draft.descending || draft.limit !== 30;
  const unapplied = (pending?.datasetId === datasetId && pending.revision === revision) || (!current && edited);
  return {
    current, draft, unapplied,
    changeDraft: (next: QueryDraft) => setDraftState({ datasetId, draft: next }),
    applyResult: (data: Preview, explicitProjection: boolean) => {
      setResult({ datasetId, revision, data, explicitProjection });
      setPending(null);
    },
    invalidate: () => setPending({ datasetId, revision }),
  };
}

type DatasetQueryState = ReturnType<typeof useDatasetQuery>;

/** 기본 미리보기와 적용한 조건 조회 결과를 구분해 보여주는 데이터 조회 탭. */
export function DatasetPreviewPanel({ datasetId, revision, preview, previewStatus, previewError, overview,
  columnNames, busy, query, onRetry, onUseObservation }: {
  datasetId: string; revision: number;
  preview: Preview | null; previewStatus: string; previewError: string;
  overview: DatasetOverview | null; columnNames: string[]; busy: boolean;
  query: DatasetQueryState; onRetry: () => void;
  onUseObservation?: (row: Preview["rows"][number]) => void;
}) {
  const { current } = query;
  const displayed = current?.data ?? preview;
  const available = displayed ? Object.keys(displayed.schema) : [];
  // 사용자가 명시적으로 선택한 투영 컬럼은 임의로 감추지 않는다.
  const columns = available;
  return <section className="dw-section" role="tabpanel"
    id="sos-panel-preview" aria-labelledby="sos-tab-preview" tabIndex={0}>
    <div className="dw-section-head"><h3>데이터 행</h3>
      <span className="muted">{displayed?.returned_rows ?? "…"}행 반환 · {available.length}개 컬럼
        {current ? " · 조건 조회" : overview?.dataset_id === datasetId && overview.row_count != null
          ? " · 전체 " + overview.row_count.toLocaleString("ko-KR") + "행" : ""}</span>
    </div>
    {preview && <DatasetQueryPanel key={datasetId + ":" + revision} datasetId={datasetId}
      columns={columnNames} columnTypes={preview.schema} busy={busy} draft={query.draft}
      onDraftChange={query.changeDraft} onResult={query.applyResult} onInvalidate={query.invalidate} />}
    {displayed && <div className="dw-query-result">
      <div className="dw-status-line" role="status"><span className="chip">{query.unapplied ? "변경 사항 미적용" : current ? "조건 조회 결과" : "기본 미리보기"}</span>
        <span className="muted">{query.unapplied ? "이전 조회 결과 표시 중" : current ? "최대 100행 · 조건 일치 전체 건수 미계산" : "최대 100행 미리보기"}</span></div>
      <DataPreviewGrid key={datasetId + ":" + revision} data={displayed} columns={columns} label="데이터 조회 결과 표" onUseObservation={onUseObservation} />
    </div>}
    {previewStatus === "loading" && <p className="muted" role="status">미리보기 조회 중</p>}
    {previewStatus === "error" && <p role="alert">{previewError}</p>}
    {previewStatus === "error" && <button className="secondary" onClick={onRetry}>다시 조회</button>}
  </section>;
}
