import { useState } from "react";
import { activityFeatureLabel } from "./feature-presentation";
import { formatDtype } from "./display-format";
import type { Preview } from "./types";

/** Small returned result table. Header selection opens column facts independently of query projection. */
export function DataPreviewGrid({ data, columns = Object.keys(data.schema), label, inspect = true }: {
  data: Preview; columns?: string[]; label: string; inspect?: boolean;
}) {
  const [selection, setSelection] = useState("");
  const selected = columns.includes(selection) ? selection : "";
  const rows = selected ? data.rows.map(row => row[selected]) : [];
  const count = rows.filter(value => value == null).length;
  const numeric = rows.filter((value): value is number => typeof value === "number" && Number.isFinite(value));
  return <div className={"dw-grid-layout" + (inspect && selected ? " dw-grid-inspecting" : "")}>
    <div className="table-scroll" tabIndex={0} role="region" aria-label={label}>
      <table className="dw-grid"><thead><tr><th scope="col" className="dw-row-index">#</th>
        {columns.map(name => <th key={name} scope="col" data-selected={name === selected}>
          {inspect ? <button type="button" className="ghost dw-select-link" onClick={() => setSelection(value => value === name ? "" : name)}
            aria-pressed={selected === name} title={name}>{activityFeatureLabel(name)}<small>{formatDtype(data.schema[name])}</small></button>
          : <><span title={name}>{activityFeatureLabel(name)}</span><small>{formatDtype(data.schema[name])}</small></>}
        </th>)}
      </tr></thead><tbody>{data.rows.map((row,index) => <tr key={index}>
        <td className="dw-row-index">{index + 1}</td>
        {columns.map(name => <td key={name} className={name === selected ? "dw-column-active" : undefined}
          title={row[name] === null || row[name] === undefined ? "결측값" : String(row[name])}>
          {row[name] == null ? <span className="null">NULL</span> : String(row[name])}
        </td>)}
      </tr>)}</tbody></table>
      {!data.rows.length && <p className="dw-grid-empty muted">조회 결과 없음</p>}
    </div>
    {inspect && selected && <aside className="dw-inspector" aria-label="선택 컬럼 정보">
      <div className="dw-section-head"><h4>컬럼 정보</h4><button className="ghost" type="button" onClick={() => setSelection("")}>닫기</button></div>
      <div><strong>{activityFeatureLabel(selected)}</strong>{activityFeatureLabel(selected) !== selected && <p className="muted">{selected}</p>}</div>
      <dl><div><dt>자료형</dt><dd>{formatDtype(data.schema[selected])}</dd></div>
        <div><dt>조회 행</dt><dd>{rows.length.toLocaleString("ko-KR")}</dd></div>
        <div><dt>결측값</dt><dd>{count.toLocaleString("ko-KR")}</dd></div>
        {numeric.length > 0 && <><div><dt>최솟값</dt><dd>{Math.min(...numeric).toLocaleString("ko-KR", {maximumSignificantDigits:8})}</dd></div>
          <div><dt>최댓값</dt><dd>{Math.max(...numeric).toLocaleString("ko-KR", {maximumSignificantDigits:8})}</dd></div></>}
      </dl>
      <small>현재 반환 행 기준</small>
    </aside>}
  </div>;
}
