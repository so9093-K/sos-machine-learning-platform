import { useEffect, useState, type ReactNode } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { ArrowRight, Braces, Check, ChevronDown, Pin, Plus, RotateCcw, Search, X } from "lucide-react";
import { activityFeatureLabel, featureUnit, formatFeatureValue, groupFeatures } from "./feature-presentation";
import { trainingFeatureRanges } from "./FeatureProfile";
import { FeatureReferenceControl } from "./FeatureControl";
import { WorkbenchSelect } from "./WorkbenchSelect";
import { playgroundFieldValid } from "./ModelLabPlayground";
import { PlaygroundNumericInput } from "./PlaygroundNumericInput";
import type { ModelRevision } from "./types";
import "./playground-input.css";

type InputValues = Record<string, string>;
type Props = {
  model: ModelRevision; topicId?: string; fields: InputValues; baseline: InputValues;
  changed: readonly string[]; invalid: readonly string[]; reference: InputValues | null;
  sourceControl: ReactNode; sourceKind: "observation" | "reference" | "manual";
  sourceLabel: string; sourceActions?: ReactNode;
  onChange: (name: string, value: string) => void;
  onReplaceFields: (values: InputValues) => void;
  focusFeature?: { name?: string; sequence: number }; selectionKey: string; busy?: boolean;
};

function rawText(value?: string): string {
  return value === "null" ? "결측값" : value || "미입력";
}
function valueText(name: string, value?: string): string {
  return value && value !== "null" && Number.isFinite(Number(value))
    ? formatFeatureValue(name, Number(value)) : rawText(value);
}

import { playgroundSummaryNames } from "./playground-presentation";

export function PlaygroundInput({ model, topicId, fields, baseline, changed, invalid, reference,
  sourceControl, sourceKind, sourceLabel, sourceActions, onChange, onReplaceFields, focusFeature, selectionKey, busy }: Props) {
  const suggested = playgroundSummaryNames(model, topicId);
  const [pins, setPins] = useState(suggested);
  const [selected, setSelected] = useState("");
  const [allOpen, setAllOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [group, setGroup] = useState("");
  const [scope, setScope] = useState<"all" | "changed" | "invalid" | "pinned">("all");
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [pasteError, setPasteError] = useState("");
  const [notice, setNotice] = useState("");
  const dtype = (name: string) => String((model.runtime?.feature_dtypes as string[] | undefined)?.[model.features.indexOf(name)] ?? "");
  const ranges = trainingFeatureRanges(model);
  const allGroups = groupFeatures(Object.fromEntries(model.features.map(name => [name, null])), topicId);
  const labels = Object.fromEntries(allGroups.flatMap(item => item.entries.map(([name]) => [name, item.title])));
  const orderedNames = allGroups.flatMap(item => item.entries.map(([name]) => name));
  const term = search.trim().toLocaleLowerCase();
  const displayed = orderedNames.filter(name =>
    (!group || allGroups.find(item => item.id === group)?.entries.some(([key]) => key === name)) &&
    (!term || [name, activityFeatureLabel(name), labels[name]].some(value => value?.toLocaleLowerCase().includes(term))) &&
    (scope === "all" || scope === "changed" && changed.includes(name) || scope === "invalid" && invalid.includes(name) ||
      scope === "pinned" && pins.includes(name)));

  useEffect(() => { setPins(suggested); setSelected(""); }, [model.id, topicId]);
  useEffect(() => {
    setSelected(""); setSearch(""); setGroup(""); setScope("all"); setNotice("");
    setAllOpen(sourceKind === "manual");
  }, [selectionKey, sourceKind]);

  function select(name: string) {
    setSelected(name);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const editor = document.getElementById("pg-interest-value");
      (editor ?? document.getElementById("pg-interest-missing"))?.focus({ preventScroll: true });
      document.getElementById("pg-interest-editor")?.scrollIntoView({ block: "nearest" });
    }));
  }
  useEffect(() => {
    if (!focusFeature) return;
    if (focusFeature.name && model.features.includes(focusFeature.name)) select(focusFeature.name);
    else { setAllOpen(true); setSearch(""); setScope("all"); setGroup("");
      requestAnimationFrame(() => document.getElementById("pg-all-feature-search")?.focus()); }
  }, [focusFeature?.sequence]);

  function togglePin(name: string) {
    setPins(previous => previous.includes(name) ? previous.filter(item => item !== name) : [...previous, name]);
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

  const selectedValue = fields[selected] ?? "";
  return <fieldset disabled={busy} className="pg-input-experience">
    <section className="pg-input-source" aria-label="관측값 선택">
      <div className="pg-input-section-title"><h3>입력 출처</h3>{sourceActions}</div>
      <div className="pg-observation-context">
        <div><strong title={sourceLabel}>{sourceLabel || "입력 선택"}</strong>
          {sourceKind === "reference" && <small>학습 기준 입력</small>}
          {sourceKind === "observation" && <small>선택 관측값</small>}
        </div>
        <span className="pg-input-readiness">{invalid.length ? <>{model.features.length - invalid.length}/{model.features.length}개 입력</> : <><Check size={13} aria-hidden="true" /> {model.features.length}개 입력</>}</span>
      </div>
      <div className="pg-input-source-actions">{sourceControl}</div>
    </section>
    <section className="pg-interest-section" aria-label="관심 특성">
      <div className="pg-input-section-title"><div><h3>관심 특성</h3><small>값 선택 · 편집</small></div>
        <button type="button" className="ghost pg-interest-add" onClick={() => openAll()}><Plus size={15} aria-hidden="true"/> 특성 선택</button></div>
      <div className="pg-interest-grid">
        {pins.map(name => <div key={name} className="pg-interest-item" data-selected={selected === name || undefined}>
          <button type="button" className="ghost pg-interest-value" aria-pressed={selected === name}
            onClick={() => select(name)} aria-label={activityFeatureLabel(name) + " · " + valueText(name, fields[name]) + " · 값 편집"}>
            <small>{activityFeatureLabel(name)}</small>
            <strong title={rawText(fields[name]) + (featureUnit(name) ? " " + featureUnit(name) : "")}>{valueText(name, fields[name])}</strong>
            {changed.includes(name) && <span className="pg-interest-modified">변경</span>}
          </button>
          <button type="button" className="ghost pg-interest-pin" aria-label={activityFeatureLabel(name) + " 관심 특성에서 제거"}
            aria-pressed="true" title="관심 특성 제거" onClick={() => togglePin(name)}><Pin size={13} aria-hidden="true" /></button>
        </div>)}
        {!pins.length && <div className="pg-interest-none">선택한 관심 특성 없음 <button type="button" className="ghost" onClick={() => setPins(suggested)}>추천 특성 복원</button></div>}
      </div>
      {selected && <section id="pg-interest-editor" className="pg-interest-editor" aria-label={activityFeatureLabel(selected) + " 값 편집"}>
        <div className="pg-input-section-title"><div><h4>{activityFeatureLabel(selected)}</h4><small>{selected} · {dtype(selected)}{featureUnit(selected) ? " · " + featureUnit(selected) : ""}</small></div>
          <button type="button" className="ghost" aria-label="특성 편집 닫기" onClick={() => setSelected("")}><X size={16} aria-hidden="true" /></button>
        </div>
        <div className="pg-interest-edit-values">
          <div><span>원본값</span><strong title={rawText(baseline[selected])}>{valueText(selected,baseline[selected])}</strong></div>
          <div><span>현재 입력</span>
            {selectedValue === "null" ? <strong className="pg-interest-null">결측값</strong> :
              <PlaygroundNumericInput key={selected + ":" + selectionKey} name={selected} value={selectedValue}
                invalid={invalid.includes(selected)} onChange={raw=>onChange(selected,raw)}/>}</div>
        </div>
        <div className="pg-interest-edit-actions">
          <button type="button" id="pg-interest-missing" className="secondary" aria-pressed={selectedValue === "null"}
            onClick={() => onChange(selected, selectedValue === "null" ? (baseline[selected] !== "null" ? baseline[selected] || reference?.[selected] || "" : reference?.[selected] || "") : "null")}>결측값</button>
          <button type="button" className="ghost" disabled={!changed.includes(selected)} onClick={() => onChange(selected, baseline[selected] ?? "")}><RotateCcw size={14} aria-hidden="true" /> 원본값 복원</button>
          <button type="button" className="ghost" aria-pressed={pins.includes(selected)} onClick={() => togglePin(selected)}><Pin size={14} aria-hidden="true" /> {pins.includes(selected) ? "관심 해제" : "관심 추가"}</button>
          {invalid.some(name => name !== selected) && <button type="button" className="ghost" onClick={() => {
            const next = invalid.find(name => name !== selected);
            if (next) select(next);
          }}>다음 입력 확인 <ArrowRight size={14} aria-hidden="true" /></button>}
        </div>
        {(ranges?.[selected] || reference?.[selected] !== undefined) && <FeatureReferenceControl name={selected} value={selectedValue} dtype={dtype(selected)}
          range={ranges?.[selected]} reference={reference?.[selected]} showIdentity={false} onChange={value => onChange(selected, value)} />}
        {invalid.includes(selected) && <p role="status" className="pg-input-invalid">입력값 또는 자료형 확인</p>}
      </section>}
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
          {displayed.map(name => <div key={name} role="listitem" className="pg-all-row" data-selected={selected === name || undefined}>
            <button type="button" className="ghost pg-all-name" onClick={() => select(name)}>
              <span><strong>{activityFeatureLabel(name)}</strong><small>{labels[name]} · {featureUnit(name) || dtype(name)}</small></span>
              <span title={rawText(fields[name])}>{valueText(name, fields[name])}{changed.includes(name) && <i aria-label="변경됨" />}</span>
              <ChevronDown size={13} aria-hidden="true" className="collapsed"/>
            </button>
            <button type="button" className="ghost pg-all-pin" title="관심 특성" aria-label={activityFeatureLabel(name) + " 관심 특성"}
              aria-pressed={pins.includes(name)} onClick={() => togglePin(name)}><Pin size={14} aria-hidden="true" /></button>
          </div>)}
          {!displayed.length && <p className="pg-interest-none">해당하는 특성 없음</p>}
        </div>
        <small className="pg-all-count">{displayed.length} / {model.features.length}개 · 선택 시 값 편집, 핀으로 관심 특성 추가</small>
      </div>}
    </section>
  </fieldset>;
}
