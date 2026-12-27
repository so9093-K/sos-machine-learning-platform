import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { featureLabel, featureDisplayUnits, formatFeatureNumber, preferredFeatureUnit, type FeaturePresentationContext } from "./feature-presentation";
import { WorkbenchSelect } from "./WorkbenchSelect";

/** 숫자 문자열의 소수점 위치를 옮긴다. 단위 전환 자체가 원본 정밀도를 바꾸지 않게 한다. */
export function shiftDecimal(raw: string, exponent: number): string {
  if (!raw.trim()) return raw;
  const match=raw.trim().match(/^([+-]?)(\d+\.?\d*|\.\d+)(?:e([+-]?\d+))?$/i);
  if (!match) return "";
  if (!exponent) return raw.trim();
  const power=Number(match[3] ?? 0)+exponent;
  if (!Number.isSafeInteger(power)) return match[1]+match[2]+"e"+String(power);
  const [integer, fraction=""]=match[2].split(".");
  const digits=integer+fraction;
  const point=integer.length+power;
  // 아주 큰 지수는 불필요하게 긴 문자열 대신 동일한 지수 표기로 표현한다.
  if (point < -24 || point > digits.length+24) return match[1]+match[2]+"e"+power;
  let decimal=point<=0 ? "0."+"0".repeat(-point)+digits
    : point>=digits.length ? digits+"0".repeat(point-digits.length)
    : digits.slice(0,point)+"."+digits.slice(point);
  decimal=decimal.replace(/^0+(?=\d)/,"");
  if(decimal.includes(".")) decimal=decimal.replace(/0+$/,"").replace(/\.$/,"");
  return match[1]+(decimal||"0");
}

/** 모델 단위의 실제 값은 부모 상태에 남기며 표시 단위만 전환한다. */
export function PlaygroundNumericInput({ id, name, value, invalid, onChange, presentation }: {
  id?: string; name: string; presentation?: FeaturePresentationContext; value: string; invalid: boolean; onChange: (raw:string)=>void;
}) {
  const generatedId=useId();
  const units=featureDisplayUnits(name,presentation);
  const [unit,setUnit]=useState(()=>preferredFeatureUnit(name,Number(value),presentation).exponent);
  const [draft,setDraft]=useState(()=>shiftDecimal(value,-unit));
  const [focused,setFocused]=useState(false);
  const lastChange=useRef(value);
  const inputRef=useRef<HTMLInputElement>(null);
  const selectAll=useRef(false);
  // 원래 정밀도로 바꿔 표시하면서 풀리는 Tab 진입의 전체 선택을 되살린다.
  useLayoutEffect(()=>{
    if(focused&&selectAll.current) inputRef.current?.select();
  },[focused]);
  useEffect(()=>{
    if(lastChange.current!==value){
      setDraft(shiftDecimal(value,-unit));
      lastChange.current=value;
    }
  },[value,unit]);
  const unitLabel=units.find(option=>option.exponent===unit)?.label;
  // 포커스가 없을 때만 읽기 좋은 표현을 사용한다. 표시값을 모델 입력으로 다시 쓰지 않는다.
  const display = !focused && !invalid && draft.trim() && Number.isFinite(Number(draft))
    ? formatFeatureNumber(Number(draft), 5, false) : draft;
  return <div className="pg-numeric-input">
    <input ref={inputRef} id={id ?? generatedId} type="text" inputMode="decimal" value={display}
      title={draft+(unitLabel?" "+unitLabel:"")}
      onFocus={event=>{
        const {selectionStart,selectionEnd,value:shown}=event.currentTarget;
        selectAll.current=shown.length>0&&selectionStart===0&&selectionEnd===shown.length;
        setFocused(true);
      }} onBlur={()=>setFocused(false)}
      aria-label={featureLabel(name,presentation)+" 현재 입력"+(unitLabel?" ("+unitLabel+")":"")}
      aria-invalid={invalid} placeholder="값 입력"
      onChange={event=>{
        const next=event.target.value;
        setDraft(next);
        const raw=shiftDecimal(next,unit);
        lastChange.current=raw;
        onChange(raw);
      }}/>
    {units.length>1 ? <WorkbenchSelect label={featureLabel(name,presentation)+" 입력 단위"} value={String(unit)}
      onChange={nextValue=>{
        const next=Number(nextValue);
        setUnit(next);setDraft(shiftDecimal(value,-next));lastChange.current=value;
      }} options={units.map(option=>({value:String(option.exponent),label:option.label}))}/>
      : unitLabel && <span className="pg-numeric-unit">{unitLabel}</span>}
  </div>;
}
