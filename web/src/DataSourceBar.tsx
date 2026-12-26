import { useEffect, useRef, useState, type RefObject } from "react";
import { ChevronDown, ChevronRight, Database, FileUp, Globe } from "lucide-react";
import { PublicDataImport } from "./PublicDataImport";
import type { Dataset, UploadPolicy } from "./types";

type SnapshotChoice = { snapshot_id: string | number; timestamp_ms: number };
type Props = {
  datasets: Dataset[];
  loading?: boolean;
  readError?: boolean;
  selected: string;
  canWrite: boolean;
  busy: boolean;
  uploadRef: RefObject<HTMLInputElement | null>;
  uploadPolicy: UploadPolicy | null;
  onFile: (file: File) => void;
  onChoose: (id: string) => void;
  existingTableName: string;
  onChangeExistingName: (value: string) => void;
  snapshots: SnapshotChoice[];
  snapshotId: string;
  onSnapshotId: (id: string) => void;
  snapshotsLoading: boolean;
  onLoadSnapshots: () => void;
  onConnectExisting: () => void;
  hasMore: boolean;
  onLoadMore: () => void;
  /** URL로 지정했지만 목록에 아직 없는 Dataset의 표시 이름. */
  pendingLabel?: string;
  /** 공개 데이터 가져오기로 만든 Dataset. */
  onPublicImported: (dataset: Dataset) => void;
};

const mebibytes = (size: number) => (size / (1024 * 1024)).toFixed(2);

/** 데이터 영역 상단의 Dataset 선택과 등록·연결. 좁은 화면에서도 본문에서 바로 쓴다. */
export function DataSourceBar(props: Props) {
  const {
    datasets, selected, canWrite, busy, loading = false, readError = false, uploadRef, uploadPolicy,
    onFile, onChoose, existingTableName, onChangeExistingName,
    snapshots, snapshotId, onSnapshotId, snapshotsLoading,
    onLoadSnapshots, onConnectExisting, hasMore, onLoadMore, pendingLabel, onPublicImported,
  } = props;
  // 펼쳤을 때만 공개 데이터 목록을 조회한다.
  const [importMode, setImportMode] = useState<"file" | "iceberg" | "public" | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [search, setSearch] = useState("");
  const visible = datasets.filter(item => item.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));
  const selectedDataset = datasets.find(item => item.id === selected);
  const picker = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!pickerOpen) return;
    searchRef.current?.focus();
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !picker.current?.contains(event.target)) setPickerOpen(false);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  },[pickerOpen]);
  function closePicker() { setPickerOpen(false); setSearch(""); trigger.current?.focus(); }
  return <div className="dw-source">
    <div className="dw-source-toolbar">
      {selected ? <div className="dw-picker" ref={picker} onKeyDown={event=> { if(event.key === "Escape") closePicker(); }}>
        <button ref={trigger} className="secondary dw-picker-trigger" type="button" aria-expanded={pickerOpen}
          aria-controls="dw-dataset-picker" onClick={() => setPickerOpen(open => !open)}>
          <span className="muted">데이터셋</span><strong>{selectedDataset?.name ?? pendingLabel ?? "데이터 선택"}</strong><ChevronDown size={16} aria-hidden="true"/>
        </button>
        {pickerOpen && <div id="dw-dataset-picker" className="dw-picker-menu">
          <label className="dw-search-label">데이터셋 검색<input ref={searchRef} type="search" value={search} onChange={event => setSearch(event.target.value)} /></label>
          <div className="dw-picker-list" role="group" aria-label="데이터셋 선택">
            {visible.map(item => <button key={item.id} type="button" className="ghost dw-picker-item" aria-current={item.id === selected ? "true" : undefined}
              onClick={() => { onChoose(item.id); closePicker(); }}>
              <strong>{item.name}</strong><small>{item.kind === "iceberg" ? "Iceberg" : "파일"}</small></button>)}
            {!visible.length && <p className="muted">{loading ? "데이터 조회 중" : readError ? "데이터 목록 조회 실패" : "검색 결과 없음"}</p>}
          </div>
          {hasMore && <button type="button" className="secondary" disabled={busy} onClick={onLoadMore}>더 보기</button>}
          {selected && <button type="button" className="ghost" onClick={() => { onChoose(""); closePicker(); }}>선택 해제</button>}
        </div>}
      </div>
      : <h2 className="dw-library-title">데이터셋</h2>}
      {canWrite && <div className="dw-source-actions" aria-label="데이터 추가">
        <button type="button" className={importMode === "file" ? "secondary active" : "secondary"} aria-expanded={importMode === "file"} onClick={() => setImportMode(value => value === "file" ? null : "file")}><FileUp size={16} aria-hidden="true"/>파일 등록</button>
        <button type="button" className={importMode === "public" ? "secondary active" : "secondary"} aria-expanded={importMode === "public"} onClick={() => setImportMode(value => value === "public" ? null : "public")}><Globe size={16} aria-hidden="true"/>공개 데이터</button>
        <button type="button" className={importMode === "iceberg" ? "secondary active" : "secondary"} aria-expanded={importMode === "iceberg"} onClick={() => setImportMode(value => value === "iceberg" ? null : "iceberg")}><Database size={16} aria-hidden="true"/>Iceberg 연결</button>
      </div>}
      {canWrite && <input hidden ref={uploadRef} type="file"
        accept={uploadPolicy?.supported_extensions.join(",") ?? ".csv,.parquet,.tsv,.txt"}
        disabled={busy} onChange={event => {
          const file = event.target.files?.[0]; if (file) onFile(file); event.target.value = "";
        }} />}
    </div>
    {canWrite && importMode && <section className="dw-import" aria-label="데이터 추가 방식">
      <div className="dw-section-head"><h3>{importMode === "file" ? "파일 등록" : importMode === "public" ? "공개 데이터" : "Iceberg 연결"}</h3>
        <button className="ghost" type="button" onClick={() => setImportMode(null)}>닫기</button></div>
      {importMode === "file" && <div className="dw-control-row">
        <button type="button" className="secondary" disabled={busy} onClick={() => uploadRef.current?.click()}>파일 선택</button>
        <span className="muted">CSV · Parquet · TSV · TXT{uploadPolicy && " · 최대 " + mebibytes(uploadPolicy.max_size_bytes) + " MiB"}</span>
      </div>}
      {importMode === "public" && <PublicDataImport onImported={data => { onPublicImported(data); setImportMode(null); }} />}
      {importMode === "iceberg" && <div className="dw-control-row">
          <label>테이블 이름<input aria-label="Iceberg 테이블 이름" value={existingTableName}
            onChange={event => onChangeExistingName(event.target.value)} placeholder="sensor_data" /></label>
          <button type="button" className="secondary" disabled={busy || snapshotsLoading || !existingTableName.trim()}
            onClick={onLoadSnapshots}>{snapshotsLoading ? "조회 중" : "Snapshot 조회"}</button>
          {snapshots.length > 0 && <label>Snapshot<select aria-label="Iceberg Snapshot 선택" value={snapshotId}
            onChange={event => onSnapshotId(event.target.value)}>
            {snapshots.map(item => <option key={item.snapshot_id} value={item.snapshot_id}>{item.snapshot_id} · {new Date(item.timestamp_ms).toLocaleString("ko-KR")}</option>)}
          </select></label>}
          <button type="button" disabled={busy || !existingTableName.trim()} onClick={onConnectExisting}>{snapshotId ? "선택한 Snapshot 연결" : "최신 Snapshot 연결"}</button>
        </div>}
    </section>}
    {!selected && <section className="dw-library" aria-label="데이터셋 목록">
      <div className="dw-section-head"><span className="muted">등록 데이터 · {datasets.length.toLocaleString("ko-KR")}{hasMore ? "+" : ""}개</span>
        <input type="search" aria-label="데이터셋 검색" placeholder="데이터셋 검색" value={search} onChange={event => setSearch(event.target.value)} />
      </div>
      {visible.map(item => <button className="ghost dw-library-row" type="button" key={item.id} onClick={() => { setSearch(""); setImportMode(null); onChoose(item.id); }}>
        <Database size={18} aria-hidden="true"/><strong>{item.name}</strong>
        <span>{item.kind === "iceberg" ? "Iceberg" : "파일"}</span><time dateTime={item.created_at}>{new Date(item.created_at).toLocaleDateString("ko-KR")}</time><ChevronRight size={16} aria-hidden="true"/>
      </button>)}
      {!visible.length && <p className="dw-library-empty muted" role="status">{loading ? "데이터셋 조회 중" : readError ? "데이터 목록 조회 실패" : search.trim() ? "검색 결과 없음" : canWrite ? "파일 등록 또는 데이터 가져오기" : "등록된 데이터셋 없음"}</p>}
      {hasMore && <button type="button" className="secondary" disabled={busy} onClick={onLoadMore}>데이터셋 더 보기</button>}
    </section>}
  </div>;
}
