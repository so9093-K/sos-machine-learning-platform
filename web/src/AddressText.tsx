/** 주소에서 등록된 도메인을 구별하고, 점수에 영향을 준 글자를 색으로 표시한다. 피싱 주소도 다루므로 링크로 만들지 않는다. */
import { Fragment, useId, type CSSProperties, type ReactNode } from "react";
import { addressParts, domainRange } from "./address-parts";
import "./address-lab.css";

const LEVELS = 6;

/** 점과 빗금 뒤에서 먼저 줄을 바꿔 도메인 이름이 중간에서 끊기지 않게 한다. */
const breakable = (text: string) => text.split(/(?<=[./])/).map((piece, at) => <Fragment key={at}>{at > 0 && <wbr />}{piece}</Fragment>);

export function AddressText({ value }: { value: string }) {
  const parts = addressParts(value), domain = parts && domainRange(value, parts);
  if (!domain) return <span className="address-text">{breakable(value)}</span>;
  return <span className="address-text">{breakable(value.slice(0, domain[0]))}<b>{breakable(value.slice(...domain))}</b>{breakable(value.slice(domain[1]))}</span>;
}

/** 입력하는 글자 뒤에 점수 영향을 색으로 깔아 둔 주소 입력칸.
 *  impacts는 글자별 기여도이고 scale은 가장 진한 색에 해당하는 크기다. focus가 있으면 그 구간만 남기고 흐리게 한다. */
export function AddressField({ value, impacts, scale, focus, invalid, disabled, onChange, onSubmit }: {
  value: string; impacts: readonly number[]; scale: number; focus: readonly [number, number] | null; invalid: boolean; disabled: boolean;
  onChange: (value: string) => void; onSubmit?: () => void;
}) {
  const id = useId(), letters = Array.from(value), runs: ReactNode[] = [];
  const level = (at: number) => Math.round(Math.max(-1, Math.min(1, (impacts[at] ?? 0) / scale)) * LEVELS);
  const dimmed = (at: number) => focus !== null && (at < focus[0] || at >= focus[1]);
  for (let from = 0; from < letters.length;) {
    let to = from + 1;
    while (to < letters.length && level(to) === level(from) && dimmed(to) === dimmed(from)) to += 1;
    const text = letters.slice(from, to).join(""), strength = level(from);
    const dim = dimmed(from) ? "" : undefined;
    runs.push(strength ? <mark key={from} className={strength > 0 ? "raises" : "lowers"} data-dim={dim}
      style={{ "--strength": Math.abs(strength) / LEVELS * 75 + "%" } as CSSProperties}>{text}</mark> : <span key={from} data-dim={dim}>{text}</span>);
    from = to;
  }
  return <div className="address-field" data-invalid={invalid || undefined}>
    {/* 배경 글자와 입력 글자의 줄바꿈이 같아야 색이 제자리에 놓인다. 두 요소는 같은 글꼴과 여백을 쓴다. */}
    <div className="address-field-marks" aria-hidden="true">{runs}{"\u200b"}</div>
    <textarea id={id} aria-label="주소" rows={1} value={value} disabled={disabled} aria-invalid={invalid} spellCheck={false} autoCapitalize="none" autoComplete="off"
      placeholder="https://" onChange={event => onChange(event.target.value.replace(/\s/g, ""))}
      onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); onSubmit?.(); } }} />
  </div>;
}
