/** 주소 문자열을 부분으로 나누고 비교한다. 주소에 접속하거나 조회하지 않는다. */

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

/** 다른 도메인의 호스트 이름에 서비스 이름을 넣은 주소인지 확인한다. */
export function namesService(parts: AddressParts, service: NamedService): boolean {
  if (parts.domain === service.domain) return false;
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

export type AddressSegment = { text: string; from: number; to: number; value: number };
export type AddressSegments = { segments: AddressSegment[]; rest: { count: number; value: number } | null };

/** 글자별 기여도를 주소의 낱말 단위로 더한다. 점·빗금·줄표는 앞 낱말에 붙여 모든 글자가 한 구간에만 들어가므로 합이 유지된다.
 *  구간이 limit보다 많으면 기여도가 작은 구간을 rest로 합친다. 순서는 주소에 적힌 순서이며 위치는 글자 단위다. */
export function addressSegments(text: string, characters: readonly number[], limit: number): AddressSegments {
  const segments: AddressSegment[] = [];
  let from = 0;
  for (const piece of text.match(/^https?:\/\/|[\p{L}\p{N}]*[^\p{L}\p{N}]+|[\p{L}\p{N}]+/giu) ?? []) {
    const to = from + Array.from(piece).length;
    segments.push({ text: piece, from, to, value: characters.slice(from, to).reduce((total, value) => total + value, 0) });
    from = to;
  }
  if (segments.length <= limit) return { segments, rest: null };
  const kept = new Set([...segments].sort((a, b) => Math.abs(b.value) - Math.abs(a.value)).slice(0, limit - 1));
  const others = segments.filter(segment => !kept.has(segment));
  return { segments: segments.filter(segment => kept.has(segment)),
    rest: { count: others.length, value: others.reduce((total, segment) => total + segment.value, 0) } };
}

/** 분석한 주소의 글자별 기여도를 고치는 중인 주소에 맞춘다. 앞뒤로 같은 글자에만 남기고 고친 글자는 0이다. */
export function alignImpacts(text: string, analysed: string, characters: readonly number[]): number[] {
  const now = Array.from(text), before = Array.from(analysed), shared = Math.min(now.length, before.length);
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  let head = 0, tail = 0;
  while (head < shared && same(now[head], before[head])) head += 1;
  while (tail < shared - head && same(now[now.length - 1 - tail], before[before.length - 1 - tail])) tail += 1;
  return now.map((_, at) => characters[at < head ? at : at >= now.length - tail ? at - now.length + before.length : -1] ?? 0);
}
