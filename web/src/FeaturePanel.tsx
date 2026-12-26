import type { useFeatureEditor } from "./useFeatureEditor";
import { useEffect, useRef, useState } from "react";
import { DataPreviewGrid } from "./DataPreviewGrid";
import { WorkbenchSelect } from "./WorkbenchSelect";
import type { Preview } from "./types";
import { MAX_TRANSFORM_STEPS } from "./feature-utils";
import { DEFAULT_OBSERVATION_ID_COLUMN } from "./observation-source";

const opLabels: Record<string, string> = {
  select: "컬럼 선택", filter_not_null: "결측 행 제외", fill_null: "결측값 대체",
  null_non_finite: "무한값을 결측으로",
  cast: "실수형(Float64) 변환", rename: "컬럼 이름 변경",
  lag: "이전 행 값 (Lag)", rolling_mean: "이동 평균 (Rolling Mean)",
};
const MAX_GROUP_COLUMNS = 4;

/** UI만 담당하며 Feature 초안·변환 계산 상태는 editor가 소유한다. */
export function FeaturePanel({
  editor, columnNames, busy, canRun, onSubmit, preview,
}: {
  editor: ReturnType<typeof useFeatureEditor>;
  columnNames: string[];
  busy: boolean;
  canRun: boolean;
  onSubmit: () => void;
  preview: Preview;
}) {
  const {
    steps, editingStep, lagPeriods, setLagPeriods, rollingWindow, setRollingWindow,
    op, setOp, column, setColumn, value, setValue, orderBy, setOrderBy,
    groupBy, setGroupBy, chosenColumns, setChosenColumns,
    featurePreview, addStep, editStep, moveStep, deleteStep, cancelEdit, previewFeatures,
  } = editor;
  const [showOriginal, setShowOriginal] = useState(false);
  const [columnSearch, setColumnSearch] = useState("");
  const filteredColumns = columnNames.filter(name => name.toLocaleLowerCase().includes(columnSearch.trim().toLocaleLowerCase()));
  return (
        <section className="dw-section dw-prepare" aria-label="데이터 준비">
          <div className="dw-section-head"><div><h3>변환 작업공간</h3><p className="muted">원본 유지 · 변환 결과를 새 데이터셋으로 저장</p></div>
          <div className="dw-resource-actions"><button type="button" disabled={busy || !steps.length} className="secondary"
            onClick={() => { setShowOriginal(false); void previewFeatures(); }}>미리보기</button>
            {canRun && <button type="button" disabled={busy || !steps.length} onClick={onSubmit}>변환 실행</button>}</div></div>
          <div className="dw-transform-workspace">
          <aside className="dw-prepare-editor">
          <div className="dw-section-head"><h4>변환 단계</h4><small>{steps.length} / {MAX_TRANSFORM_STEPS}</small></div>
          <ol className="dw-step-list">
            {steps.map((step,i) => <li className="dw-step" key={i} data-editing={editingStep === i}>
              <span className="dw-step-count">{i+1}</span><div className="dw-step-main">
              <strong>{opLabels[step.op] ?? step.op}</strong>
              <span className="muted">{step.op === "select" ? (step.columns ?? []).join(", ") : step.column}
                {step.op === "fill_null" ? " → " + String(step.value) : ""}
                {step.op === "rename" ? " → " + (step.alias ?? "") : ""}
                {step.periods ? " · " + step.periods + "행 이전" : ""}
                {step.window ? " · " + step.window + "행 평균" : ""}</span>
              <div className="dw-step-actions">
                <button className="ghost" aria-label={`${i+1}번째 단계 위로 이동`} disabled={i===0} onClick={()=>moveStep(i,-1)}>↑</button>
                <button className="ghost" aria-label={`${i+1}번째 단계 아래로 이동`} disabled={i===steps.length-1} onClick={()=>moveStep(i,1)}>↓</button>
                <button className="ghost" onClick={()=>editStep(i)}>수정</button>
                <button className="ghost" onClick={()=>deleteStep(i)}>삭제</button>
              </div></div>
            </li>)}
          </ol>
          {!steps.length && <p className="muted">변환 단계 추가</p>}
          <div className="dw-transform-form"><h4>{editingStep === null ? "단계 추가" : "단계 수정"}</h4>
          <div className="dw-control-row">
            <label>변환 연산 <WorkbenchSelect label="변환 연산" value={op} onChange={setOp} options={Object.entries(opLabels).map(([value,label])=>({value,label}))}/></label>
            {op === "select" && <><label>컬럼 검색<input type="search" value={columnSearch} onChange={e=>setColumnSearch(e.target.value)} /></label><fieldset className="column-picks">
              <legend>유지할 컬럼 · {chosenColumns.length}개 선택</legend>
              {filteredColumns.map(name => <label key={name}>
                <input type="checkbox" checked={chosenColumns.includes(name)}
                  onChange={event => setChosenColumns(current => event.target.checked
                    ? [...current, name] : current.filter(item => item !== name))} />
                {name}
              </label>)}
            </fieldset></>}
            {op !== "select" && <label>컬럼 <WorkbenchSelect label="컬럼" value={column} onChange={setColumn} options={columnNames.map(c=>({value:c,label:c}))}/></label>}
            {op === "fill_null" && <label>대체 값 <input value={value}
              onChange={e => setValue(e.target.value)} placeholder="0" /></label>}
            {op === "rename" && <label>새 이름 <input value={value}
              onChange={e => setValue(e.target.value)} placeholder="예: io_bytes_per_sec" /></label>}
            {op === "lag" && <label>이전 행 수 <input type="number" min={1} max={1000}
              value={lagPeriods} onChange={e => setLagPeriods(Number(e.target.value))} /></label>}
            {op === "rolling_mean" && <label>윈도 행 수 <input type="number" min={2} max={1000}
              value={rollingWindow} onChange={e => setRollingWindow(Number(e.target.value))} /></label>}
            <button className="secondary" onClick={addStep} disabled={
              (op === "select" ? chosenColumns.length === 0 : !column) ||
              (steps.length >= MAX_TRANSFORM_STEPS && editingStep === null)
            }>
              {editingStep === null ? "+ 단계 추가" : "단계 수정 반영"}</button>
            {editingStep !== null && <button className="ghost" onClick={cancelEdit}>
              수정 취소</button>}
          </div>
          {(op === "lag" || op === "rolling_mean" || steps.some(step => step.op === "lag" || step.op === "rolling_mean")) &&
          <div className="window-transform-settings">
            <p className="hint">시간·그룹 기준은 이 변환의 모든 Lag·Rolling 단계에 공통으로 적용합니다.</p>
            <div className="dw-control-row">
            <label>시간·정렬 컬럼 <WorkbenchSelect label="시간·정렬 컬럼" value={orderBy}
              onChange={next => { setOrderBy(next); setGroupBy(current=>current.filter(item=>item!==next)); }}
              options={[{value:"",label:"정렬하지 않음"},...columnNames.map(c=>({value:c,label:c}))]}/></label>
            <fieldset className="column-picks">
              <legend>그룹 컬럼 (선택, 최대 {MAX_GROUP_COLUMNS}개)</legend>
              {columnNames.filter(c => c !== orderBy).map(name => <label key={name}>
                <input type="checkbox" checked={groupBy.includes(name)}
                  disabled={!groupBy.includes(name) && groupBy.length >= MAX_GROUP_COLUMNS}
                  onChange={event => setGroupBy(event.target.checked
                    ? [...groupBy, name].slice(0, MAX_GROUP_COLUMNS)
                    : groupBy.filter(item => item !== name))} />
                {name}
              </label>)}
            </fieldset>
            <p className="hint">이전 행 값과 이동 평균의 공통 정렬·그룹 기준</p>
            </div>
          </div>}
          </div>
          </aside>
          <section className="dw-transform-preview" aria-label="변환 데이터 미리보기">
            <div className="dw-preview-title"><h4>데이터 미리보기</h4>
              <div className="dw-resource-actions">
                <button type="button" className="secondary" aria-pressed={!featurePreview || showOriginal} onClick={()=>setShowOriginal(true)}>원본</button>
                <button type="button" className="secondary" aria-pressed={Boolean(featurePreview && !showOriginal)} disabled={!featurePreview} onClick={()=>setShowOriginal(false)}>변환 결과</button>
              </div>
            </div>
            <div className="dw-status-line"><span className="chip">{featurePreview && !showOriginal ? "변환 결과 · " + featurePreview.returned_rows + "행" : "원본 · " + preview.returned_rows + "행"}</span>
              {featurePreview && !showOriginal && <small>전체 입력 기준 변환 연산 · 최대 30행 반환</small>}</div>
            <DataPreviewGrid data={featurePreview && !showOriginal ? featurePreview : preview}
              label="변환 데이터 미리보기 표" inspect={false} />
            {!featurePreview && steps.length>0 && <p className="muted">미리보기 실행 후 변환 결과를 확인할 수 있습니다.</p>}
          </section>
          </div>
        </section>
  );
}


/** 관측 ID 생성은 일반 변환 단계와 별개의 작업이며 현재 Dataset의 모든 컬럼을 보존한다. */
export function ObservationIdPreparation({ columnNames, busy, onCreate, focus=false }: {
  columnNames: string[]; busy:boolean; onCreate:(column:string)=>void; focus?:boolean;
}) {
  const [name,setName]=useState(DEFAULT_OBSERVATION_ID_COLUMN);
  const detail=useRef<HTMLDetailsElement>(null);
  const input=useRef<HTMLInputElement>(null);
  useEffect(()=>{
    if(!focus||!detail.current)return;
    detail.current.open=true;
    detail.current.scrollIntoView({block:"nearest"});
    input.current?.focus({preventScroll:true});
  },[focus]);
  const column=name.trim();
  const collision=columnNames.includes(column);
  return <details className="dw-disclosure" ref={detail}>
    <summary>관측 ID 생성</summary>
    <p className="hint">분석한 관측을 원본 데이터에서 찾을 수 있도록 행마다 고유 ID를 추가한 새 데이터셋을 만듭니다.</p>
    <div className="dw-control-row">
      <label>관측 ID 컬럼명<input ref={input} value={name} maxLength={256} onChange={event=>setName(event.target.value)} disabled={busy}/></label>
      <button type="button" className="secondary" disabled={busy||!column||collision}
        onClick={()=>onCreate(column)}>관측 ID 생성</button>
    </div>
    {collision&&<p className="muted">이미 있는 컬럼입니다. 분석 설정에서 선택하거나 다른 이름을 지정할 수 있습니다.</p>}
  </details>;
}
