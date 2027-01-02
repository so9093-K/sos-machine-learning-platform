/** 하루 24시간의 전력수요 입력과 결과 계산. 화면과 요청에 의존하지 않는다. */
import type { ModelOutlook, ModelRevision, Prediction, ScoringTimeline } from "./types";

export type HourRecord = { hour: number; features: Record<string, number>; predicted: number; actual: number | null };
export type DemandDay = { date: string; records: HourRecord[] };
export type HourExplanation = { baseline: number; groups: { label: string; contribution: number }[] };
export type HourResult = { value: number; explanation: HourExplanation | null };

export const HOURS = 24;
const DAY = HOURS * 3600_000;
const dateText = (at: number) => new Date(at).toISOString().slice(0, 10);
const REQUIRED = ["hour", "weekday", "holiday_kind", "day_after_off", "day_before_off", "temperature", "temperature_24h"];

/** 시간별 달력·기온 입력으로 값을 예측하는 모델. 이 입력이 있어야 하루의 기온과 휴일을 바꿀 수 있다. */
export function predictsDemandDay(model: ModelRevision): boolean {
  return model.output_type === "value_prediction_v1" && Boolean(model.runtime.regression) && REQUIRED.every(name => model.features.includes(name));
}

/** 지역 입력의 이름. 첫 값은 전국이다. 지역을 나누지 않는 모델은 빈 목록이다. */
export const regionNames = (model: ModelRevision): readonly string[] => model.runtime.regression?.input_labels?.region ?? [];
export const inRegion = (inputs: readonly Record<string, number>[], region: number) => inputs.map(features => ({ ...features, region }));

/** 0시부터 23시까지 한 시간에 하나씩 모두 있는 기록. 빠지거나 겹친 시간이 있으면 null. */
export function demandDay(items: ScoringTimeline["items"]): HourRecord[] | null {
  const records = items.flatMap(({ count, observation }) => {
    const { features, predicted_value: predicted, actual_value: actual } = observation;
    return count === 1 && typeof predicted === "number" && Object.values(features).every(value => typeof value === "number")
      ? [{ hour: Number(features.hour), features: features as Record<string, number>, predicted, actual: actual ?? null }] : [];
  }).sort((a, b) => a.hour - b.hour);
  return records.length === HOURS && items.length === HOURS && records.every((record, hour) => record.hour === hour) ? records : null;
}

/** started는 이미 시작한 날짜, 곧 오늘이다. */
export type OutlookDay = { date: string; started: boolean; inputs: Record<string, number>[]; actual: (number | null)[] };
/** 전망 앞에 잇는 지난 하루의 실제값. 기록이 없는 시각은 null이다. */
export type PastDay = { date: string; actual: (number | null)[] };
/** 전망 입력을 날짜별 24시간으로 나눈다. 이미 지난 날짜와 24시간이 온전하지 않은 날짜는 제외한다. */
export function outlookDays(outlook: ModelOutlook, now: number): OutlookDay[] {
  // 입력의 시각에는 현지 시간대가 있어 앞의 열 글자가 현지 날짜다.
  const dates = [...new Set(outlook.inputs.map(item => item.at.slice(0, 10)))].sort();
  return dates.flatMap(date => {
    const hours = outlook.inputs.filter(item => item.at.slice(0, 10) === date);
    const complete = hours.length === HOURS && hours.every(({ features }, hour) =>
      features.hour === hour && Object.values(features).every(value => typeof value === "number"));
    return complete && Date.parse(hours[HOURS - 1].at) > now
      ? [{ date, started: Date.parse(hours[0].at) <= now, inputs: hours.map(item => item.features as Record<string, number>), actual: recordedHours(outlook, date) }] : [];
  });
}

function recordedHours(outlook: ModelOutlook, date: string): (number | null)[] {
  const values = new Map(outlook.recent.filter(item => item.at.slice(0, 10) === date).map(item => [Number(item.at.slice(11, 13)), item.value]));
  return Array.from({ length: HOURS }, (_, hour) => values.get(hour) ?? null);
}

/** 전망의 첫 날짜보다 앞선 실제값. 전망과 끊기지 않게 마지막 날짜부터 이어진 날짜만 사용한다. */
export function recentDays(outlook: ModelOutlook, first: string): PastDay[] {
  const recorded = new Set(outlook.recent.map(item => item.at.slice(0, 10)));
  const days: PastDay[] = [];
  for (let at = Date.parse(first) - DAY; recorded.has(dateText(at)); at -= DAY)
    days.unshift({ date: dateText(at), actual: recordedHours(outlook, dateText(at)) });
  return days;
}

export const DAY_KINDS = ["평일", "토요일", "일요일", "공휴일", "설·추석"] as const;
export type DayKind = typeof DAY_KINDS[number];

export function dayKind({ weekday, holiday_kind }: Record<string, number>): DayKind {
  return holiday_kind === 2 ? "설·추석" : holiday_kind === 1 ? "공휴일" : weekday === 6 ? "일요일" : weekday === 5 ? "토요일" : "평일";
}

/** 기록된 하루의 기온을 모든 시각에서 같은 폭으로 옮기고 요일 구분을 바꾼 입력. 나머지 값은 기록 그대로다. */
export function changedDay(records: readonly HourRecord[], shift: number, kind: DayKind): Record<string, number>[] {
  const calendar = (features: Record<string, number>): Record<string, number> => {
    if (kind === dayKind(features)) return {};
    // 주말을 평일이나 공휴일로 바꿀 때는 주중의 가운데인 수요일로 둔다.
    const weekday = features.weekday < 5 ? features.weekday : 2;
    return kind === "평일" ? { weekday, holiday_kind: 0, day_after_off: 0, day_before_off: 0 }
      : kind === "토요일" ? { weekday: 5, holiday_kind: 0, day_after_off: 0, day_before_off: 1 }
      : kind === "일요일" ? { weekday: 6, holiday_kind: 0, day_after_off: 1, day_before_off: 0 }
      : kind === "공휴일" ? { weekday, holiday_kind: 1 }
      : { weekday, holiday_kind: 2, day_after_off: 1, day_before_off: 1 };
  };
  return records.map(({ features }) => ({ ...features, ...calendar(features),
    temperature: features.temperature + shift, temperature_24h: features.temperature_24h + shift }));
}

/** 온라인 추론 응답을 시각별 예측값과 예측 설명으로 읽는다. */
export function hourResults(response: Prediction): HourResult[] {
  return response.outputs.map((output, index) => {
    const value = output.predicted_value, explained = response.contributions?.[index];
    if (typeof value !== "number") throw new Error("모델의 예측값을 확인하지 못했습니다.");
    return { value, explanation: explained && "groups" in explained ? { baseline: explained.baseline, groups: explained.groups } : null };
  });
}

export const total = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0);
export const peakHour = (values: readonly number[]) => values.reduce((best, value, hour) => value > values[best] ? hour : best, 0);
