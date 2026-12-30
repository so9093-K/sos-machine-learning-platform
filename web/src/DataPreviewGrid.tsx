import { useState } from "react";
import { featureLabel, featureUnit } from "./feature-presentation";
import { formatDtype } from "./display-format";
import type { Preview } from "./types";

/** Small returned result table. Header selection opens column facts independently of query projection. */
export function DataPreviewGrid({ data, columns = Object.keys(data.schema), label, inspect = true, onUseObservation }: {
  data: Preview; columns?: string[]; label: string; inspect?: boolean;
  onUseObservation?: (row: Preview["rows"][number]) => void;
}) {
  const labelFor = (name: string) => featureLabel(name, data.column_metadata ?? undefined);
  const unitFor = (name: string) => featureUnit(name, data.column_metadata ?? undefined);
  const columnType = (name: string) => [formatDtype(data.schema[name]), unitFor(name)].filter(Boolean).join(" · ");
  const [selection, setSelection] = useState("");
  const [rowSelection, setRowSelection] = useState<{data: Preview; index: number} | null>(null);
  const [search, setSearch] = useState("");
  const rowIndex = rowSelection?.data === data ? rowSelection.index : null;
  const selectedRow = rowIndex === null ? undefined : data.rows[rowIndex];
  const selected = columns.includes(selection) ? selection : "";
  const rows = selected ? data.rows.map(row => row[selected]) : [];
  const count = rows.filter(value => value == null).length;
  const numeric = rows.filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  return <div className={"dw-grid-layout" + (inspect && (selected || selectedRow) ? " dw-grid-inspecting" : "")}>
    <div className="table-scroll" tabIndex={0} role="region" aria-label={label}>
      <table className="dw-grid"><thead><tr><th scope="col" className="dw-row-index">#</th>
        {columns.map(name => <th key={name} scope="col" data-selected={name === selected}>
          {inspect ? <button type="button" className="ghost dw-select-link" onClick={() => { setRowSelection(null); setSelection(value => value === name ? "" : name); }}
            aria-pressed={selected === name} title={name}>{labelFor(name)}<small>{columnType(name)}</small></button>
          : <><span title={name}>{labelFor(name)}</span><small>{columnType(name)}</small></>}
        </th>)}
      </tr></thead><tbody>{data.rows.map((row,index) => <tr key={index} data-selected={rowIndex === index}>
        <td className="dw-row-index">{inspect ? <button type="button" className="ghost dw-row-trigger" aria-label={`${index + 1}행 상세`} aria-pressed={rowIndex === index} onClick={() => {setSelection(""); setSearch(""); setRowSelection(rowIndex === index ? null : {data, index});}}>{index + 1}</button> : index + 1}</td>
        {columns.map(name => <td key={name} className={name === selected ? "dw-column-active" : undefined}
          title={row[name] === null || row[name] === undefined ? "결측값" : String(row[name])}>
          {row[name] == null ? <span className="null">NULL</span> : String(row[name])}
        </td>)}
      </tr>)}</tbody></table>
      {!data.rows.length && <p className="dw-grid-empty muted">조회 결과 없음</p>}
    </div>
    {inspect && selectedRow && <aside className="dw-inspector" aria-label="선택 행 상세">
      <div className="dw-section-head"><h4>{(rowIndex ?? 0) + 1}행 상세</h4><button type="button" className="ghost" onClick={() => setRowSelection(null)}>닫기</button></div>
      {onUseObservation && <button type="button" onClick={()=>onUseObservation(selectedRow)}>Playground →</button>}
      <input type="search" aria-label="행의 컬럼 검색" placeholder="컬럼 검색" value={search} onChange={event => setSearch(event.target.value)}/>
      <dl className="dw-row-facts">{Object.entries(selectedRow).filter(([name]) => [name, labelFor(name)].some(label => label.toLocaleLowerCase().includes(search.toLocaleLowerCase()))).map(([name,value]) => <div key={name}><dt title={name}>{labelFor(name)}</dt><dd>{value == null ? "결측값" : String(value)}</dd></div>)}</dl>
    </aside>}
    {inspect && selected && <aside className="dw-inspector" aria-label="선택 컬럼 정보">
      <div className="dw-section-head"><h4>컬럼 정보</h4><button className="ghost" type="button" onClick={() => setSelection("")}>닫기</button></div>
      <div><strong>{labelFor(selected)}</strong>{labelFor(selected) !== selected && <p className="muted">{selected}</p>}</div>
      <dl><div><dt>자료형</dt><dd>{formatDtype(data.schema[selected])}</dd></div>
        {unitFor(selected) && <div><dt>원본 단위</dt><dd>{unitFor(selected)}</dd></div>}
        {data.column_metadata?.[selected]?.description && <div><dt>특성 설명</dt><dd>{data.column_metadata[selected].description}</dd></div>}
        <div><dt>조회 행</dt><dd>{rows.length.toLocaleString("ko-KR")}</dd></div>
        <div><dt>결측값</dt><dd>{count.toLocaleString("ko-KR")}</dd></div>
        {numeric.length > 0 && <><div><dt>최솟값</dt><dd>{Math.min(...numeric).toLocaleString("ko-KR", {maximumSignificantDigits:8})}</dd></div>
          <div><dt>최댓값</dt><dd>{Math.max(...numeric).toLocaleString("ko-KR", {maximumSignificantDigits:8})}</dd></div></>}
      </dl>
      <small>현재 반환 행 기준</small>
    </aside>}
  </div>;
}
