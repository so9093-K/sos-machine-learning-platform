/** 예측 대상의 이름·단위와 숫자 표기. */
import type { ModelRevision } from "./types";

export const signed = (value: number, text: string) => (value < 0 ? "\u2212" : "+") + text;

const digits = (value: number, count: number) => value.toLocaleString("ko-KR", { minimumFractionDigits: count, maximumFractionDigits: count });

/** 한 시간 전력량은 1,000MWh를 1GWh로 읽고, 다른 단위는 기록한 그대로 표시한다.
 *  size는 함께 표시할 값의 크기다. 10보다 작은 지역은 변화가 보이도록 소수 둘째 자리까지 쓴다. */
export function quantity(model: ModelRevision, size?: number) {
  const { target } = model.runtime.regression!, gwh = target.unit === "MWh";
  const scaled = (value: number) => gwh ? value / 1000 : value;
  return { label: target.label, unit: gwh ? "GWh" : target.unit, scaled,
    hourly: (value: number) => digits(scaled(value), scaled(size ?? value) < 10 ? 2 : 1),
    daily: (value: number) => digits(scaled(value), 0) };
}
