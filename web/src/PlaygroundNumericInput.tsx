import { useEffect, useRef, useState } from "react";
import { activityFeatureLabel, featureDisplayUnits, preferredFeatureUnit } from "./feature-presentation";

/** 10진수의 지수를 옮겨 원본 모델 단위로 변환한다. 정수 입력에서 불필요한 곱셈 반올림을 만들지 않는다. */
export function shiftDecimal(raw: string, exponent: number): string {
  if (!raw.trim()) return raw;
  const match=raw.trim().match(/^([+-]?(?:\d+\.?\d*|\.\d+))(?:e([+-]?\d+))?$/i);
  if (!match) return "";
  if (!exponent) return raw.trim();
  const shifted = match[1] + "e" + (Number(match[2] ?? 0) + exponent);
  const value=Number(shifted);
  return Number.isFinite(value) ? String(value) : shifted;
}

/** 숫자의 원본 단위는 부모 입력 상태에 남기고, 편집용 표시 단위만 전환한다. */
export function PlaygroundNumericInput({name,value,invalid,onChange}:{name:string;value:string;invalid:boolean;onChange:(raw:string)=>void}) {
  const units=featureDisplayUnits(name);
  const [unit,setUnit]=useState(()=>preferredFeatureUnit(name,Number(value)).exponent);
  const [draft,setDraft]=useState(()=>shiftDecimal(value,-unit));
  const lastChange=useRef(value);
  useEffect(()=>{
    if(lastChange.current!==value){
      setDraft(shiftDecimal(value,-unit));
      lastChange.current=value;
    }
  },[value,unit]);
  const unitLabel=units.find(option=>option.exponent===unit)?.label;
  return <div className="pg-numeric-input">
    <input id="pg-interest-value" type="text" inputMode="decimal" value={draft}
      aria-label={activityFeatureLabel(name)+" 현재 입력"+(unitLabel?" ("+unitLabel+")":"")}
      aria-invalid={invalid}
      onChange={event=>{
        const next=event.target.value;
        setDraft(next);
        const raw=shiftDecimal(next,unit);
        lastChange.current=raw;
        onChange(raw);
      }}/>
    {units.length>1 ? <select aria-label={activityFeatureLabel(name)+" 입력 단위"} value={unit}
      onChange={event=>{
        const next=Number(event.target.value);
        setUnit(next);setDraft(shiftDecimal(value,-next));lastChange.current=value;
      }}>{units.map(option=><option key={option.exponent} value={option.exponent}>{option.label}</option>)}</select>
      : unitLabel && <span className="pg-numeric-unit">{unitLabel}</span>}
  </div>;
}
