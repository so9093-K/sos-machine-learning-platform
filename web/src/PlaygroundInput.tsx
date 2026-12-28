import { useEffect, useState, type ReactNode, type Dispatch, type SetStateAction } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { ArrowRight, Braces, ChevronDown, Pin, Plus, RotateCcw, Search, X, PencilLine } from "lucide-react";
import { featureLabel, featureUnit, formatFeatureValue, groupFeatures, isBinaryFeature, type FeaturePresentationContext } from "./feature-presentation";
import { trainingFeatureRanges } from "./feature-reference";
import { FeatureReferenceControl } from "./FeatureControl";
import { WorkbenchSelect } from "./WorkbenchSelect";
import { playgroundFieldValid } from "./playground-input-contract";
import { PlaygroundNumericInput } from "./PlaygroundNumericInput";
import type { ModelRevision } from "./types";
import "./playground-input.css";

type InputValues = Record<string, string>;
type Props = {
  model: ModelRevision; presentation?: FeaturePresentationContext; fields: InputValues; baseline: InputValues;
  changed: readonly string[]; invalid: readonly string[]; reference: InputValues | null;
  sourceControl: ReactNode; sourceKind: "observation" | "reference" | "manual";
  sourceLabel: string; sourceActions?: ReactNode;
  onChange: (name: string, value: string) => void;
  onReplaceFields: (values: InputValues) => void;
  focusFeature?: { name?: string; sequence: number }; selectionKey: string;
  pins:string[]; setPins:Dispatch<SetStateAction<string[]>>; suggested:string[]; activeInterest?:string;
};

function rawText(value?: string): string {
  return value === "null" ? "결측값" : value || "미입력";
}
function formatInputValue(name: string, value?: string, presentation?: FeaturePresentationContext): string {
  return value && value !== "null" && Number.isFinite(Number(value))
    ? formatFeatureValue(name, Number(value),4,presentation) : rawText(value);
}

export function PlaygroundInput({ model, presentation, fields, baseline, changed, invalid, reference,
  sourceControl, sourceKind, sourceLabel, sourceActions, onChange, onReplaceFields, focusFeature, selectionKey, pins, setPins, suggested, activeInterest }: Props) {
  const valueText=(name:string,value?:string)=>formatInputValue(name,value,presentation);
  const [selected, setSelected] = useState<{name:string; location:"interest"|"all"} | null>(null);
  const [interestOpen, setInterestOpen] = useState(false);
  const [interestSearch, setInterestSearch] = useState("");
  const [allOpen, setAllOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [group, setGroup] = useState("");
  const [scope, setScope] = useState<"all" | "changed" | "invalid" | "pinned">("all");
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [pasteError, setPasteError] = useState("");
  const [notice, setNotice] = useState("");
  const dtype = (name: string) => String(model.runtime.feature_dtypes?.[model.features.indexOf(name)] ?? "");
  const ranges = trainingFeatureRanges(model);
  const allGroups = groupFeatures(Object.fromEntries(model.features.map(name => [name, null])),presentation);
  const labels = Object.fromEntries(allGroups.flatMap(item => item.entries.map(([name]) => [name, item.title])));
  const orderedNames = allGroups.flatMap(item => item.entries.map(([name]) => name));
  const term = search.trim().toLocaleLowerCase();
  const displayed = orderedNames.filter(name =>
    (!group || allGroups.find(item => item.id === group)?.entries.some(([key]) => key === name)) &&
    (!term || [name, featureLabel(name,presentation), labels[name]].some(value => value?.toLocaleLowerCase().includes(term))) &&
    (scope === "all" || scope === "changed" && changed.includes(name) || scope === "invalid" && invalid.includes(name) ||
      scope === "pinned" && pins.includes(name)));

  useEffect(() => { setSelected(null); }, [model.id]);
  useEffect(() => {
    setSelected(null); setSearch(""); setGroup(""); setScope("all"); setNotice("");
    setAllOpen(sourceKind === "manual");
  }, [selectionKey, sourceKind]);

  const controlId = (name:string, location:"interest"|"all") => "pg-" + location + "-value-" + encodeURIComponent(name);
  function select(name: string, location: "interest"|"all" = pins.includes(name) ? "interest" : "all", reveal = true) {
    if (location === "all" && reveal) { setAllOpen(true); setSearch(""); setGroup(""); setScope("all"); }
    setSelected({name,location});
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const editor = document.getElementById(controlId(name,location));
      (editor ?? document.getElementById(controlId(name,location)+"-missing"))?.focus({ preventScroll: true });
      const row = document.getElementById(controlId(name,location)+"-row");
      const summary = row?.closest(".pg-workbench")?.querySelector<HTMLElement>(".pg-compact-summary");
      if (row) {
        // 좁은 화면에서는 입력만 포커스하지 않고 특성명부터 고정 점수 막대 아래에 배치한다.
        const stickyHeight = summary?.offsetHeight ?? 0;
        row.style.scrollMarginTop = stickyHeight ? stickyHeight+12+"px" : "";
        row.scrollIntoView({ block: stickyHeight ? "start" : "nearest" });
      }
    }));
  }
  useEffect(() => {
    if (!focusFeature) return;
    if (focusFeature.name && model.features.includes(focusFeature.name)) select(focusFeature.name);
    else openAll();
  }, [focusFeature?.sequence]);

  function togglePin(name: string) {
    setPins(previous => previous.includes(name) ? previous.filter(item => item !== name) : [...previous, name]);
    if (selected?.location==="interest" && selected.name===name && pins.includes(name)) setSelected(null);
  }
  function openAll(nextScope: typeof scope = "all") {
    setAllOpen(true); setSearch(""); setGroup(""); setScope(nextScope);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const searchInput = document.getElementById("pg-all-feature-search");
      searchInput?.focus({ preventScroll: true });
      searchInput?.scrollIntoView({block:"nearest"});
    }));
  }
  function applyPaste() {
    try {
      const value: unknown = JSON.parse(pasteText);
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("특성 이름을 키로 하는 JSON 객체를 입력하세요.");
      const entries = Object.entries(value);
      if (!entries.length) throw new Error("입력할 특성이 없습니다.");
      const additions: Array<[string,string]> = [];
      for (const [name, raw] of entries) {
        if (!model.features.includes(name)) throw new Error("모델에 없는 특성: " + name);
        if (raw !== null && (typeof raw !== "number" || !Number.isFinite(raw))) throw new Error(name + " · 숫자 또는 null을 입력하세요.");
        const text = raw === null ? "null" : String(raw);
        if (!playgroundFieldValid(text, dtype(name))) throw new Error(name + " · 모델 입력 자료형과 일치하지 않습니다.");
        additions.push([name, text]);
      }
      onReplaceFields({ ...fields, ...Object.fromEntries(additions) });
      setNotice(entries.length === model.features.length ? "전체 입력값 적용 완료" : entries.length + "개 입력값 적용 · 나머지 값 유지");
      setPasteOpen(false); setPasteText(""); setPasteError("");
      openAll("changed");
    } catch (cause) {
      setPasteError(cause instanceof SyntaxError ? "JSON 형식 확인" : cause instanceof Error ? cause.message : "입력 형식 확인");
    }
  }

  const interestTerm=interestSearch.trim().toLocaleLowerCase();
  const interestMatches=orderedNames.filter(name=>!interestTerm || [name,featureLabel(name,presentation),labels[name]].some(value=>value?.toLocaleLowerCase().includes(interestTerm)));
  function editor(name:string, location:"interest"|"all", expanded:boolean) {
    const value=fields[name] ?? "";
    const id=controlId(name,location);
    const binary=isBinaryFeature(name,presentation);
    const restore=()=>onChange(name,baseline[name]??"");
    const toggleMissing=()=>onChange(name,value==="null" ? (baseline[name]!=="null" ? baseline[name] || reference?.[name] || "" : reference?.[name] || "") : "null");
    return <>
      <div className="pg-inline-value">
        {value==="null" ? <button type="button" id={id+"-missing"} className="secondary pg-inline-missing" onClick={toggleMissing} aria-label={featureLabel(name,presentation)+" 결측값 해제"}>결측값 <PencilLine size={13} aria-hidden="true"/></button>
          : binary ? <div id={id} tabIndex={-1} className="pg-binary-input" role="group" aria-label={featureLabel(name,presentation)+" 상태 선택"}>
              {["0","1"].map(state=><button type="button" key={state} className="secondary"
                aria-pressed={value.trim()!==""&&Number(value)===Number(state)} onClick={()=>onChange(name,state)}>{state}</button>)}
              {value.trim()!==""&&![0,1].includes(Number(value))&&<span title={value} className="muted">{value}</span>}
            </div>
          : <PlaygroundNumericInput key={name+":"+selectionKey+":"+model.id} presentation={presentation} id={id} name={name} value={value} invalid={invalid.includes(name)} onChange={raw=>onChange(name,raw)}/>}
      </div>
      {expanded && <div className="pg-inline-detail">
        <div className="pg-inline-meta"><span title={name}>{name} · {dtype(name)}{featureUnit(name,presentation) ? " · "+featureUnit(name,presentation) : ""}</span>
          <span>원본값 <strong title={rawText(baseline[name])}>{valueText(name,baseline[name])}</strong></span></div>
        <div className="pg-interest-edit-actions">
          <button type="button" className="ghost" aria-pressed={value==="null"} onClick={toggleMissing}>결측값</button>
          <button type="button" className="ghost" disabled={!changed.includes(name)} onClick={restore}><RotateCcw size={13} aria-hidden="true"/> 복원</button>
          <button type="button" className="ghost" aria-pressed={pins.includes(name)} onClick={()=>togglePin(name)}><Pin size={13} aria-hidden="true"/> {pins.includes(name)?"관심 해제":"관심 추가"}</button>
          {sourceKind==="manual" && invalid.some(item=>item!==name) && <button type="button" className="ghost" onClick={()=>{
            const next=invalid.find(item=>item!==name);
            if(next)select(next);
          }}>다음 입력 <ArrowRight size={13} aria-hidden="true"/></button>}
        </div>
        {!binary&&(ranges?.[name] || reference?.[name]!==undefined) && <FeatureReferenceControl presentation={presentation} name={name} value={value} dtype={dtype(name)}
          range={ranges?.[name]} reference={reference?.[name]} showIdentity={false} onChange={raw=>onChange(name,raw)}/>}
        {binary&&presentation?.[name]?.description&&<small className="muted">{presentation[name].description}</small>}
        {invalid.includes(name) && <small className="pg-input-invalid">입력값 또는 자료형 확인</small>}
      </div>}
    </>;
  }

  return <div className="pg-input-experience">
    <section className="pg-input-source" aria-label="입력 출처">
      <div className="pg-input-source-actions">{sourceControl}</div>
      {(sourceKind==="observation" || sourceActions || invalid.length>0) && <div className="pg-source-context-line">
        {sourceKind==="observation" && <strong title={sourceLabel}>{sourceLabel}</strong>}
        {sourceActions}
        {invalid.length>0 && <span className="pg-input-readiness">{model.features.length-invalid.length}/{model.features.length}개 입력</span>}
      </div>}
    </section>
    <section className="pg-interest-section" aria-label="관심 특성">
      <div className="pg-input-section-title"><h3>관심 특성</h3>
        <Dialog.Root open={interestOpen} onOpenChange={open=>{setInterestOpen(open);if(open)setInterestSearch("");}}>
          <Dialog.Trigger type="button" className="ghost pg-interest-add"><Plus size={15} aria-hidden="true"/> 관심 특성 추가</Dialog.Trigger>
          <Dialog.Portal><Dialog.Backdrop className="pg-picker-backdrop"/>
            <Dialog.Popup className="pg-picker-dialog pg-interest-dialog">
              <div className="pg-picker-heading"><div><Dialog.Title>관심 특성 관리</Dialog.Title>
                <Dialog.Description>특성 프로필에서 비교하고 편집할 항목을 선택합니다.</Dialog.Description></div>
                <Dialog.Close className="ghost pg-picker-close" aria-label="관심 특성 닫기"><X size={18} aria-hidden="true"/></Dialog.Close></div>
              <label className="pg-feature-search"><Search size={15} aria-hidden="true"/><input type="search" aria-label="관심 특성 검색" placeholder="특성 이름 또는 그룹" value={interestSearch} onChange={e=>setInterestSearch(e.target.value)}/></label>
              <div className="pg-interest-options">{interestMatches.map(name=><button type="button" key={name} className="ghost pg-interest-option" aria-pressed={pins.includes(name)} onClick={()=>togglePin(name)}>
                <span><strong>{featureLabel(name,presentation)}</strong><small>{labels[name]}</small></span><span>{valueText(name,fields[name])}</span><Pin size={15} aria-hidden="true"/></button>)}
                {!interestMatches.length&&<p className="pg-interest-none">해당하는 특성 없음</p>}</div>
              <div className="pg-interest-dialog-footer"><small>{pins.length}개 선택</small><button type="button" className="ghost" onClick={()=>setPins(suggested)}>추천 특성 복원</button><Dialog.Close>완료</Dialog.Close></div>
            </Dialog.Popup>
          </Dialog.Portal>
        </Dialog.Root>
      </div>
      <div className="pg-interest-grid">
        {pins.map(name=>{
          const expanded=selected?.name===name&&selected.location==="interest";
          const id=controlId(name,"interest");
          return <div key={name} id={id+"-row"} className="pg-interest-item" data-profile-focus={activeInterest===name||undefined} data-selected={expanded||undefined} data-changed={changed.includes(name)||undefined}>
            <div className="pg-inline-heading"><label htmlFor={fields[name]==="null"?id+"-missing":id}>{featureLabel(name,presentation)}</label>
              <button type="button" className="ghost pg-inline-expand" aria-expanded={expanded} aria-label={featureLabel(name,presentation)+" 학습 참고 및 편집 옵션"}
                onClick={()=>setSelected(expanded?null:{name,location:"interest"})}><ChevronDown size={15} aria-hidden="true" className={expanded?"":"collapsed"}/></button>
            </div>
            {editor(name,"interest",expanded)}
          </div>;
        })}
        {!pins.length && <div className="pg-interest-none">관심 특성 없음 <button type="button" className="ghost" onClick={()=>setPins(suggested)}>추천 특성 복원</button></div>}
      </div>
    </section>
    <section className="pg-all-features" aria-label="전체 특성 탐색">
      <div className="pg-input-section-title">
        <button type="button" className="ghost pg-all-toggle" aria-expanded={allOpen} onClick={() => setAllOpen(open => !open)}>
          <ChevronDown size={16} aria-hidden="true" className={allOpen ? "" : "collapsed"} /> 전체 특성 <span>{model.features.length}</span>
        </button>
        <Dialog.Root open={pasteOpen} onOpenChange={open => { setPasteOpen(open); if (open) setPasteError(""); }}>
          <Dialog.Trigger type="button" className="ghost"><Braces size={15} aria-hidden="true" /> JSON 입력</Dialog.Trigger>
          <Dialog.Portal>
            <Dialog.Backdrop className="pg-picker-backdrop"/>
            <Dialog.Popup className="pg-picker-dialog pg-json-dialog">
              <div className="pg-picker-heading"><div><Dialog.Title>JSON 입력</Dialog.Title>
                <Dialog.Description>모델의 원본 특성 이름을 키로 하는 객체입니다. 입력하지 않은 특성값은 유지됩니다.</Dialog.Description></div>
                <Dialog.Close aria-label="JSON 입력 닫기" className="ghost pg-picker-close"><X size={18} aria-hidden="true" /></Dialog.Close>
              </div>
              <button type="button" className="secondary pg-json-load" onClick={() => {
                const values = Object.fromEntries(model.features.filter(name => fields[name] && !invalid.includes(name))
                  .map(name => [name, fields[name] === "null" ? null : Number(fields[name])]));
                setPasteText(JSON.stringify(values, null, 2)); setPasteError("");
              }}>현재 입력 가져오기</button>
              <textarea aria-label="JSON 특성값" rows={10} value={pasteText} onChange={event => setPasteText(event.target.value)} spellCheck={false} placeholder='{"원본 특성 이름": 0}' />
              {pasteError && <p role="alert" className="pg-input-invalid">{pasteError}</p>}
              <div className="pg-json-actions"><Dialog.Close className="secondary">취소</Dialog.Close>
                <button type="button" disabled={!pasteText.trim()} onClick={applyPaste}>입력값 적용</button></div>
            </Dialog.Popup>
          </Dialog.Portal>
        </Dialog.Root>
      </div>
      {(changed.length > 0 || invalid.length > 0) && <div className="pg-input-status-links">
        {changed.length > 0 && <button type="button" className="ghost" onClick={() => openAll("changed")}>변경 {changed.length}개 <ArrowRight size={13} aria-hidden="true" /></button>}
        {invalid.length > 0 && <button type="button" className="ghost pg-input-invalid" onClick={() => openAll("invalid")}>입력 확인 {invalid.length}개 <ArrowRight size={13} aria-hidden="true" /></button>}
      </div>}
      {notice && <p className="pg-input-notice" role="status">{notice}</p>}
      {allOpen && <div className="pg-all-body">
        <label className="pg-feature-search"><Search size={15} aria-hidden="true"/>
          <input id="pg-all-feature-search" type="search" aria-label="특성 검색" placeholder="특성 이름 또는 그룹 검색" value={search} onChange={event => setSearch(event.target.value)} />
          {search && <button type="button" className="ghost" onClick={() => setSearch("")} aria-label="검색 지우기"><X size={14} aria-hidden="true" /></button>}
        </label>
        <div className="pg-all-filters">
          <WorkbenchSelect label="특성 그룹" value={group} onChange={setGroup} options={[
            { value: "", label: "모든 그룹" }, ...allGroups.map(item => ({ value: item.id, label: item.title + " · " + item.entries.length })),
          ]} />
          <WorkbenchSelect label="특성 표시" value={scope} onChange={value => setScope(value as typeof scope)} options={[
            {value:"all",label:"전체"},{value:"pinned",label:"관심"},{value:"changed",label:"변경"},{value:"invalid",label:"입력 확인"},
          ]}/>
        </div>
        <div className="pg-all-list" role="list" aria-label="모델 입력 특성">
          {displayed.map(name=>{
            const expanded=selected?.name===name&&selected.location==="all";
            const id=controlId(name,"all");
            return <div key={name} id={id+"-row"} role="listitem" className="pg-all-row" data-selected={expanded||undefined} data-changed={changed.includes(name)||undefined}>
              <div className="pg-all-row-main">
                <button type="button" className="ghost pg-all-name" aria-expanded={expanded}
                  onClick={()=>expanded?setSelected(null):select(name,"all",false)}>
                  <span><strong>{featureLabel(name,presentation)}</strong><small>{labels[name]} · {featureUnit(name,presentation)||dtype(name)}</small></span>
                  {!expanded&&<span title={rawText(fields[name])}>{valueText(name,fields[name])}<PencilLine size={13} aria-hidden="true"/></span>}
                  <ChevronDown size={13} aria-hidden="true" className={expanded?"":"collapsed"}/>
                </button>
                <button type="button" className="ghost pg-all-pin" title="관심 특성" aria-label={featureLabel(name,presentation)+" 관심 특성"}
                  aria-pressed={pins.includes(name)} onClick={()=>togglePin(name)}><Pin size={14} aria-hidden="true"/></button>
              </div>
              {expanded&&<div className="pg-all-inline">{editor(name,"all",true)}</div>}
            </div>;
          })}
          {!displayed.length && <p className="pg-interest-none">해당하는 특성 없음</p>}
        </div>
        <small className="pg-all-count">{displayed.length} / {model.features.length}개 · 값 선택 시 편집</small>
      </div>}
    </section>
  </div>;
}
