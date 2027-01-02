/** 주소에서 등록된 도메인을 구별하고, 모델 점수에 영향을 준 글자를 색으로 표시한다. */
import { Fragment, type CSSProperties, type ReactNode } from "react";
import { addressParts, domainRange } from "./address-parts";
import "./address-text.css";

const LEVELS = 4;

/** 점과 빗금 뒤에서 먼저 줄을 바꿔 도메인 이름이 중간에서 끊기지 않게 한다. */
const breakable = (text: string) => text.split(/(?<=[./])/).map((piece, at) => <Fragment key={at}>{at > 0 && <wbr />}{piece}</Fragment>);

/** 피싱 주소도 표시하므로 링크로 만들지 않는다.
 *  characters는 글자별 기여도이며 scale은 가장 진한 색에 해당하는 크기다. 글자 수가 다르면 색을 표시하지 않는다. */
export function AddressText({ value, characters, scale = 0, hostOnly = false }: {
  value: string; characters?: readonly number[]; scale?: number; hostOnly?: boolean;
}) {
  const parts = addressParts(value), domain = parts && domainRange(value, parts);
  const host = value.indexOf("//") + 2, letters = Array.from(hostOnly && domain ? value.slice(0, domain[1]) : value);
  const impacts = characters?.length === letters.length && scale > 0 ? characters : null;
  const level = (at: number) => impacts ? Math.round(Math.max(-1, Math.min(1, impacts[at] / scale)) * LEVELS) : 0;
  const inDomain = (at: number) => domain !== null && at >= domain[0] && at < domain[1];
  const runs: ReactNode[] = [];
  for (let from = hostOnly && domain ? host : 0; from < letters.length;) {
    let to = from + 1;
    while (to < letters.length && level(to) === level(from) && inDomain(to) === inDomain(from)) to += 1;
    const text = breakable(letters.slice(from, to).join("")), strength = level(from);
    const marked = strength ? <mark key={from} className={strength > 0 ? "raises" : "lowers"}
      style={{ "--strength": Math.abs(strength) / LEVELS * 60 + "%" } as CSSProperties}>{text}</mark> : text;
    runs.push(inDomain(from) ? <b key={from}>{marked}</b> : <span key={from}>{marked}</span>);
    from = to;
  }
  return <span className="address-text">{runs}</span>;
}
