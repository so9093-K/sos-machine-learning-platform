/** 실제 기록의 값을 고쳐 보는 실험의 입력 계산. */
import type { ModelRevision } from "./types";

export type NumericFeatures = Record<string, number | null>;
/** 막대 눈금. log는 1과 수만 회를 함께 읽는 횟수에, 나머지는 측정값에 쓴다. */
export type ValueScale = { min: number; max: number; log: boolean };
/** 항목에서 정해지는 합계 입력. sum은 항목의 합, kinds는 값이 있는 항목의 수다. */
export type LinkedTotal = { name: string; kind: "sum" | "kinds"; items: readonly string[] };

export function numericFeatures(model: ModelRevision, features: Record<string, unknown>): NumericFeatures {
  return Object.fromEntries(model.features.map(name => [name, typeof features[name] === "number" ? features[name] : null]));
}

export function valueRatio(value: number, { min, max, log }: ValueScale): number {
  if (!(max > min)) return 0;
  const ratio = log ? Math.log1p(Math.max(0, value - min)) / Math.log1p(max - min) : (value - min) / (max - min);
  return Math.min(1, Math.max(0, ratio));
}

/** 막대 위치의 값. 정수형 입력은 정수로, 나머지는 유효숫자 세 자리로 맞춘다. */
export function valueAt(ratio: number, { min, max, log }: ValueScale, integer: boolean): number {
  const at = Math.min(1, Math.max(0, ratio));
  if (at === 0) return min;
  if (at === 1) return max;
  const value = min + (log ? Math.expm1(at * Math.log1p(max - min)) : at * (max - min));
  return integer ? Math.round(value) : Number(value.toPrecision(3));
}

/** 모든 기록에서 항목의 합이나 종류 수와 일치한 입력. 항목을 고치면 함께 바꿔 실제로 있을 수 있는 입력을 유지한다. */
export function linkedTotals(records: readonly Record<string, unknown>[], totals: readonly string[], items: readonly string[]): LinkedTotal[] {
  const value = (record: Record<string, unknown>, name: string) => Number(record[name] ?? 0);
  const sum = (record: Record<string, unknown>) => items.reduce((total, name) => total + value(record, name), 0);
  const kinds = (record: Record<string, unknown>) => items.filter(name => value(record, name) > 0).length;
  return totals.flatMap((name): LinkedTotal[] => {
    if (records.length < 2) return [];
    if (records.every(record => value(record, name) === sum(record))) return [{ name, kind: "sum", items }];
    return records.every(record => value(record, name) === kinds(record)) ? [{ name, kind: "kinds", items }] : [];
  });
}

export function editedFeatures(record: NumericFeatures, edits: Record<string, number>, links: readonly LinkedTotal[]): NumericFeatures {
  const features = { ...record, ...edits };
  for (const { name, kind, items } of links) features[name] = kind === "sum"
    ? items.reduce((total, item) => total + (features[item] ?? 0), 0) : items.filter(item => (features[item] ?? 0) > 0).length;
  return features;
}

/** baseline에서 시작해 이름의 순서대로 이어지는 기여 구간. 마지막 구간의 끝은 지금 입력의 log2(점수)다. */
export function contributionSteps(baseline: number, contributions: Record<string, number>, names: readonly string[]) {
  let end = baseline;
  const steps: Record<string, { start: number; end: number }> = {};
  for (const name of names) {
    const start = end;
    end += contributions[name] ?? 0;
    steps[name] = { start, end };
  }
  return { steps, end };
}
