/** 전체 원본 버전을 유지한 채 DuckDB Query 계약에 따라 작은 결과만 조회한다. */
import { useEffect, useRef, useState } from "react";
import { jsonPost, formatError } from "./api";
import { WorkbenchSelect } from "./WorkbenchSelect";
import type { Preview } from "./types";
import type { components } from "./api.generated";

type DatasetQuery = components["schemas"]["DatasetQuery"];
type FilterOp = components["schemas"]["DatasetFilter"]["op"];

export type QueryDraft = {
  chosen: string[];
  filterColumn: string;
  filterValue: string;
  filterOp: FilterOp;
  sortColumn: string;
  descending: boolean;
  limit: number;
};

export const emptyQueryDraft = (): QueryDraft => ({
  chosen: [], filterColumn: "", filterValue: "", filterOp: "eq",
  sortColumn: "", descending: false, limit: 30,
});

type Props = {
  datasetId: string;
  columns: string[];
  columnTypes?: Record<string,string>;
  allowProjection?: boolean;
  busy: boolean;
  draft: QueryDraft;
  onDraftChange: (draft: QueryDraft) => void;
  onResult: (value: Preview, explicitProjection: boolean) => void;
  onInvalidate: () => void;
};

export function DatasetQueryPanel({
  datasetId, columns, columnTypes, allowProjection = true, busy, draft, onDraftChange, onResult, onInvalidate,
}: Props) {
  const requestVersion = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; ++requestVersion.current; };
  }, []);
  function invalidate() {
    // 설정을 바꾼 뒤 늦게 도착한 이전 조회 결과를 현재 결과로 표시하지 않는다.
    ++requestVersion.current;
    onInvalidate();
  }
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const { chosen, filterColumn, filterValue, filterOp, sortColumn, descending, limit } = draft;
  function edit(change: Partial<QueryDraft>) {
    invalidate();
    onDraftChange({ ...draft, ...change });
  }
  const found = columns.filter(column => column.toLowerCase().includes(search.toLowerCase()));
  const isString = (name: string) => !columnTypes || /^(String|Utf8)$/.test(columnTypes[name] ?? "");
  const operators: Array<{value:FilterOp;label:string}> = [
    {value:"eq",label:"같음 (=)"},{value:"ne",label:"다름 (≠)"},
    ...(isString(filterColumn) ? [{value:"contains" as const,label:"포함"}] : []),
    {value:"lt",label:"미만 (<)"},{value:"lte",label:"이하 (≤)"},{value:"gt",label:"초과 (>)"},
    {value:"gte",label:"이상 (≥)"},{value:"is_null",label:"결측값"},{value:"is_not_null",label:"결측값 제외"},
  ];

  async function apply() {
    if (loading) return;
    const version = requestVersion.current;
    setError(""); setLoading(true);
    try {
      const body: DatasetQuery = {
        ...(allowProjection && chosen.length ? { columns: columns.filter(c => chosen.includes(c)) } : {}),
        ...(filterColumn ? { filters: [{
          column: filterColumn, op: filterOp,
          ...(!["is_null", "is_not_null"].includes(filterOp) ? { value: filterValue } : {}),
        }] } : {}),
        ...(sortColumn ? { order_by: sortColumn } : {}),
        descending,
        limit,
      };
      const result = await jsonPost<Preview>(
        `/api/datasets/${encodeURIComponent(datasetId)}/query`, body,
      );
      if (mounted.current && version === requestVersion.current) onResult(result, allowProjection && chosen.length > 0);
    } catch (cause) {
      if (mounted.current && version === requestVersion.current) setError(formatError(cause));
    } finally { if (mounted.current) setLoading(false); }
  }

  return <div className="dw-query-tools">
    <div className="dw-query-toolbar">
      {allowProjection && <span className="chip">{chosen.length ? chosen.length + "개 컬럼 선택" : "전체 컬럼"}</span>}
      {filterColumn && <span className="chip">{filterColumn} 필터</span>}
      {sortColumn && <span className="chip">{sortColumn} · {descending ? "내림차순" : "오름차순"}</span>}
      <label className="dw-query-limit">표시 행 수 <WorkbenchSelect label="표시 행 수" value={String(limit)}
        onChange={value=>edit({limit:Number(value)})} options={[10,30,50,100].map(n=>({value:String(n),label:String(n)}))}/></label>
      <button type="button" disabled={busy || loading} onClick={() => void apply()}>{loading ? "조회 중" : "조회 적용"}</button>
      <button type="button" className="ghost" disabled={busy || loading} onClick={() => { invalidate(); onDraftChange(emptyQueryDraft()); setSearch(""); }}>초기화</button>
    </div>
    <details className="dw-disclosure" open={allowProjection ? undefined : true}><summary>{allowProjection ? "컬럼 · 필터 · 정렬" : "필터 · 정렬"}</summary>
      {allowProjection && <>
      <div className="form-row">
        <label>컬럼 검색 <input aria-label="컬럼 검색" value={search}
          onChange={event => { setSearch(event.target.value); }} placeholder="컬럼명 검색" /></label>
      </div>
      <p className="hint">기본값: 전체 컬럼 · 필터 범위: 전체 데이터셋</p>
      <div className="column-picks" role="group" aria-label="표시할 컬럼 선택">
        {found.map(name => <label key={name}>
          <input type="checkbox" checked={chosen.includes(name)}
            onChange={event => {
              edit({ chosen: event.target.checked
                ? [...chosen, name] : chosen.filter(c => c !== name) });
            }} />{name}
        </label>)}
      </div>
      </>}
      <div className="dw-control-row">
        <label>필터 컬럼 <WorkbenchSelect label="필터 컬럼" value={filterColumn}
          onChange={value=>edit({filterColumn:value,...(!isString(value)&&filterOp==="contains"?{filterOp:"eq" as const}:{})})} options={[{value:"",label:"필터 없음"},...columns.map(c=>({value:c,label:c}))]}/></label>
        <label>비교 연산 <WorkbenchSelect label="비교 연산" value={filterOp}
          onChange={value=>edit({filterOp:value as FilterOp})} disabled={!filterColumn}
          options={operators}/></label>
        {filterColumn && !["is_null","is_not_null"].includes(filterOp) &&
          <label>비교 값 <input aria-label="비교 값" value={filterValue}
            onChange={event=>edit({filterValue:event.target.value})}/></label>}
        <label>정렬 컬럼 <WorkbenchSelect label="정렬 컬럼" value={sortColumn}
          onChange={value=>edit({sortColumn:value})} options={[{value:"",label:"정렬 지정 없음"},...columns.map(c=>({value:c,label:c}))]}/></label>
        <label>내림차순 <input aria-label="내림차순" type="checkbox" checked={descending}
          onChange={event => edit({ descending: event.target.checked })} /></label>
      </div>
    </details>
    {error && <p role="alert">{error}</p>}
  </div>;
}
