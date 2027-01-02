/** 시각이 기록된 분석을 하루 단위로 비교할 때 쓰는 날짜·사건 계산. 시간 축은 원본 기록 시각(UTC 표기)이다. */
import type { PublicSource, ScoringTimeline } from "./types";

export type RecordedEvent = PublicSource["events"][number];
export type ObservationDay = { date: string; count: number; score: number };
export type MinuteWindow = { start: number; end: number };

export const DAY_MINUTES = 1440;
const DAY_MS = DAY_MINUTES * 60_000;
/** 집계 API가 한 번에 반환하는 구간 수의 상한. */
const MAX_DAYS = 500;

const midnight = (date: string) => Date.parse(date + "T00:00:00Z");
export const dateOf = (time: string | number) => new Date(time).toISOString().slice(0, 10);
export const minuteOf = (time: string) => (Date.parse(time) - midnight(dateOf(time))) / 60_000;

export const clock = (minute: number) =>
  String(Math.floor(minute / 60)).padStart(2, "0") + ":" + String(Math.floor(minute % 60)).padStart(2, "0");

/** 범위의 양 끝은 포함되므로 다음 날 첫 관측이 섞이지 않도록 마지막 마이크로초까지만 조회한다. */
export function dayQuery(date: string): URLSearchParams {
  return new URLSearchParams({ start: date + "T00:00:00Z", end: date + "T23:59:59.999999Z" });
}

/** 구간 하나가 정확히 하루가 되는 조회 조건. 상한보다 긴 기록은 마지막 날짜부터 거슬러 조회한다. */
export function dailyQuery(rangeStart: string, rangeEnd: string): URLSearchParams {
  const last = dateOf(rangeEnd);
  const count = Math.min(MAX_DAYS, (midnight(last) - midnight(dateOf(rangeStart))) / DAY_MS + 1);
  const query = dayQuery(last);
  query.set("start", dateOf(midnight(last) - (count - 1) * DAY_MS) + "T00:00:00Z");
  // 집계 API의 최소 구간 수는 2다. 하루뿐인 기록은 비교할 다른 날이 없다.
  query.set("limit", String(Math.max(2, count)));
  return query;
}

export function observationDays(page: ScoringTimeline): ObservationDay[] {
  return page.items.map(item => ({ date: dateOf(item.start), count: item.count, score: item.score_mean }));
}

/** 사건이 해당 날짜와 겹치는 분 단위 구간. 겹치지 않으면 null. */
export function eventWindow(event: RecordedEvent, date: string): MinuteWindow | null {
  const start = Math.max(0, (Date.parse(event.start) - midnight(date)) / 60_000);
  const end = Math.min(DAY_MINUTES, (Date.parse(event.end) - midnight(date)) / 60_000);
  return end > start ? { start, end } : null;
}

export function eventOn(events: readonly RecordedEvent[], date: string): RecordedEvent | undefined {
  return events.find(event => eventWindow(event, date));
}

/** 사건이 가장 오래 이어진 날. 관측이 있는 날짜 중에서만 고른다. */
export function eventDay(event: RecordedEvent, days: readonly ObservationDay[]): string | null {
  let best: { date: string; minutes: number } | null = null;
  for (const { date } of days) {
    const window = eventWindow(event, date);
    const minutes = window ? window.end - window.start : 0;
    if (minutes > (best?.minutes ?? 0)) best = { date, minutes };
  }
  return best?.date ?? null;
}

/** 사건이 없고 하루 기록이 온전한 날 중 평균 점수가 중앙인 날. 기록이 끊긴 날의 평균은 하루를 대표하지 않는다. */
export function usualDay(days: readonly ObservationDay[], events: readonly RecordedEvent[]): string | null {
  const full = Math.max(0, ...days.map(day => day.count)) * 0.95;
  const candidates = days.filter(day => day.count >= full && !eventOn(events, day.date))
    .sort((a, b) => a.score - b.score);
  return candidates[Math.floor((candidates.length - 1) / 2)]?.date ?? null;
}

/** 구간 평균을 선으로 잇는다. 기록이 비어 있던 시간은 이어 그리지 않는다. */
export function dayTrace(page: ScoringTimeline, sensor: boolean): [number, number | null][] {
  const points: [number, number | null][] = [];
  let previous: number | null = null;
  for (const item of page.items) {
    const start = minuteOf(item.start), width = Math.max(1, (Date.parse(item.end) - Date.parse(item.start)) / 60_000);
    if (previous !== null && start - previous > width * 2.5) points.push([(previous + start) / 2, null]);
    points.push([start + width / 2, (sensor ? item.feature_mean : item.score_mean) ?? null]);
    previous = start;
  }
  return points;
}

/** 여러 날을 같은 눈금으로 비교하기 위한 세로축. */
export function sharedAxis(traces: readonly (readonly (readonly [number, number | null])[])[]) {
  const values = traces.flatMap(trace => trace.flatMap(([, value]) => value === null ? [] : [value]));
  if (!values.length) return null;
  const low = Math.min(...values), high = Math.max(...values);
  const rough = (high - low || Math.abs(high) || 1) / 3, power = 10 ** Math.floor(Math.log10(rough));
  const step = ([1, 2, 2.5, 5, 10].find(unit => unit * power >= rough) ?? 10) * power;
  // 부동소수 오차로 눈금이 한 칸 늘어나지 않게 한다.
  const fixed = (value: number) => Number(value.toPrecision(12));
  return { min: fixed(Math.floor(fixed(low / step)) * step), max: fixed(Math.ceil(fixed(high / step)) * step), interval: step };
}

/** 선택한 시각과 이보다 떨어진 관측은 그 시각의 기록으로 보지 않는다. */
const NEAREST_MINUTES = 5;
/** 선택한 시각에 가장 가까운 실제 관측. 집계값으로 입력을 만들지 않는다. */
export function nearestObservation(page: ScoringTimeline, minute: number) {
  let best: { observation: ScoringTimeline["items"][number]["observation"]; distance: number } | null = null;
  for (const { observation } of page.items) {
    if (!observation.observed_at) continue;
    const distance = Math.abs(minuteOf(observation.observed_at) - minute);
    if (distance <= NEAREST_MINUTES && (!best || distance < best.distance)) best = { observation, distance };
  }
  return best?.observation ?? null;
}

/** 그래프에 그린 선의 해당 시각 높이. 실제 관측을 읽기 전 시각을 옮기는 동안 사용한다. */
export function traceValue(trace: readonly (readonly [number, number | null])[], minute: number): number | null {
  let best: readonly [number, number | null] | undefined;
  for (const point of trace) if (!best || Math.abs(point[0] - minute) < Math.abs(best[0] - minute)) best = point;
  return best && Math.abs(best[0] - minute) <= NEAREST_MINUTES ? best[1] : null;
}

export type GroupObservation = ScoringTimeline["items"][number]["observation"] & { observed_at: string };

/** 한 그룹의 하루가 관측 하나인 기록만 비교한다. 하루에 여러 관측이 있으면 대표 하나로 줄이지 않고 null을 반환한다. */
export function groupDays(page: ScoringTimeline): GroupObservation[] | null {
  const days = page.items.flatMap(item => item.count === 1 && item.observation.observed_at
    ? [item.observation as GroupObservation] : []);
  return days.length === page.items.length && days.length ? days : null;
}

/** 한 그룹의 하루를 1분 간격 관측을 모두 읽을 수 있는 구간으로 나눈 조회 조건. 구간마다 집계 상한보다 적은 480분이다. */
export function groupMinuteQueries(group: string, date: string): URLSearchParams[] {
  return [0, 8, 16].map(hour => {
    const at = (value: number, rest: string) => date + "T" + String(value).padStart(2, "0") + rest;
    return new URLSearchParams({ group_value: group, start: at(hour, ":00:00Z"), end: at(hour + 7, ":59:59.999999Z"), limit: "500" });
  });
}

/** 구간별 조회에서 모은 1분 간격 실제 관측. 한 분에 여러 관측이 있으면 대표 하나로 줄이지 않고 null을 반환한다. */
export function groupMinutes(pages: readonly ScoringTimeline[]): GroupObservation[] | null {
  const items = pages.flatMap(page => page.items);
  const minutes = items.flatMap(item => item.count === 1 && item.observation.observed_at ? [item.observation as GroupObservation] : []);
  const distinct = new Set(minutes.map(row => Math.floor(minuteOf(row.observed_at))));
  return minutes.length === items.length && distinct.size === minutes.length ? minutes : null;
}

/** 특성별 중앙값에 가장 가까운 실제 기록. 횟수는 규모가 크게 다르므로 로그에 가까운 척도로 거리를 잰다. */
export function typicalObservation(days: readonly GroupObservation[], features: readonly string[]): GroupObservation {
  const value = (day: GroupObservation, name: string) => Math.asinh(Number(day.features[name] ?? 0));
  const centers = features.map(name => {
    const sorted = days.map(day => value(day, name)).sort((a, b) => a - b), middle = sorted.length >> 1;
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  });
  const distance = (day: GroupObservation) => features.reduce((sum, name, index) => sum + Math.abs(value(day, name) - centers[index]), 0);
  return days.reduce((best, day) => distance(day) < distance(best) ? day : best);
}

/** 두 기록의 차이가 큰 순서의 특성. ties이면 마지막 순위와 차이가 같은 특성을 모두 포함한다. */
export function differingFeatures(a: GroupObservation, b: GroupObservation, features: readonly string[], limit: number, ties = false): string[] {
  const difference = (name: string) => Math.abs(Math.asinh(Number(a.features[name] ?? 0)) - Math.asinh(Number(b.features[name] ?? 0)));
  const ranked = features.filter(name => difference(name) > 0).sort((x, y) => difference(y) - difference(x));
  return ranked.filter((name, index) => index < limit || ties && difference(name) === difference(ranked[limit - 1]));
}

/** 1과 수만 회를 한 축에서 읽기 위한 로그 눈금의 막대 길이(0~1). */
export function countRatio(value: number, max: number): number {
  return max > 0 ? Math.log1p(Math.max(0, value)) / Math.log1p(max) : 0;
}
