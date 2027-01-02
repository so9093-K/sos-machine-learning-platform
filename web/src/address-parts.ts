/** 주소를 사람이 구별할 수 있는 부분으로 나눈다. 주소에 접속하거나 조회하지 않는다. */

export type AddressParts = { before: string; domain: string; path: string };

/** "com.br", "co.uk"처럼 국가 도메인 앞에 쓰여 등록 단위가 한 칸 앞으로 밀리는 이름. */
const SHARED_SECOND_LEVEL = new Set(["ac", "co", "com", "edu", "go", "gob", "gov", "ne", "net", "or", "org"]);

/** 등록된 도메인은 주소의 소유자를 나타낸다. 그 앞부분은 소유자가 자유롭게 붙일 수 있어 사칭에 쓰인다.
 *  해석할 수 없는 문자열은 null이다. */
export function addressParts(value: string): AddressParts | null {
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  if (!url.hostname || !/^https?:$/.test(url.protocol)) return null;
  const labels = url.hostname.split(".");
  const numeric = url.hostname.startsWith("[") || /^[\d.]+$/.test(url.hostname);
  const last = labels[labels.length - 1];
  const size = numeric ? labels.length
    : labels.length > 2 && last.length === 2 && SHARED_SECOND_LEVEL.has(labels[labels.length - 2]) ? 3 : 2;
  return { before: labels.slice(0, -size).join("."), domain: labels.slice(-size).join("."), path: url.pathname };
}

export type NamedService = { title: string; word: string; domain: string;
  /** "apple"이 "pineapple"에 들어가듯 다른 낱말과 섞이는 이름은 낱말 단위로만 찾는다. */
  wholeWord?: boolean };

/** 서비스가 소유한 도메인의 주소인지 확인한다. */
export function belongsToService(parts: AddressParts, service: NamedService): boolean {
  return parts.domain === service.domain;
}

/** 다른 도메인의 호스트 이름에 서비스 이름을 넣은 주소인지 확인한다. */
export function namesService(parts: AddressParts, service: NamedService): boolean {
  if (belongsToService(parts, service)) return false;
  const host = (parts.before ? parts.before + "." : "") + parts.domain;
  return service.wholeWord ? new RegExp("(^|[^a-z])" + service.word + "([^a-z]|$)").test(host) : host.includes(service.word);
}

/** 주소 문자열에서 등록된 도메인이 놓인 구간. 국제화 도메인처럼 표기가 바뀌어 찾을 수 없으면 null이다. */
export function domainRange(value: string, parts: AddressParts): [number, number] | null {
  const from = value.indexOf("//") + 2, path = value.slice(from).search(/[/?#]/);
  const authority = value.slice(from, path < 0 ? undefined : from + path).toLowerCase();
  const at = authority.lastIndexOf(parts.domain);
  return at < 0 ? null : [from + at, from + at + parts.domain.length];
}

/** 공식 주소처럼 보이게 만든 정도. 공식 도메인을 그대로 넣은 주소가 0, 실제 도메인 앞에 이름을 둔 주소가 1, 나머지는 2다. */
export function disguiseOrder(parts: AddressParts, service: NamedService): number {
  return (parts.before + "." + parts.domain).includes(service.domain) ? 0 : parts.before.includes(service.word) ? 1 : 2;
}

/** 같은 이름을 국가별 도메인·경로·http·https만 바꿔 복제한 주소를 하나로 묶는 기준. */
export function addressFamily(parts: AddressParts): string {
  return parts.before + "|" + parts.domain.split(".")[0];
}
