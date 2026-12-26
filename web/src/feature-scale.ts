/** 학습 분위수 구간을 슬라이더 눈금으로 나눈다. 눈금은 표시 간격일 뿐 원본 입력값을 바꾸지 않는다. */
export type FeatureRange = { p10: number; p50: number; p90: number };

const STEPS = 200;

/** P10부터 P90까지 오름차순의 서로 다른 값. 움직일 구간이 없으면 빈 배열이다.
 *  치우친 분포는 P50이 가운데 오도록 로그 간격으로 나눈다. P10이 0이거나 음수여도 같은 식을 쓴다.
 *  P50이 구간의 끝과 같으면 가운데로 둘 값이 없어 같은 간격으로 나눈다.
 *  정수 특성은 겹치는 눈금을 없애 한 칸을 움직이면 값도 반드시 바뀐다.
 */
export function featureSliderStops(range: FeatureRange, integer: boolean): number[] {
  const low = integer ? Math.ceil(range.p10) : range.p10;
  const high = integer ? Math.floor(range.p90) : range.p90;
  const span = high - low;
  if (!Number.isFinite(span) || span <= 0 ||
      (integer && !(Number.isSafeInteger(low) && Number.isSafeInteger(high)))) return [];
  const median = Math.min(high, Math.max(low, integer ? Math.round(range.p50) : range.p50));
  // expm1(k/2) / expm1(k) = (median - low) / span을 만족하는 k. 대칭이면 0, P50이 끝값이면 무한대다.
  const k = 2 * Math.log((high - median) / (median - low));
  const skewed = Number.isFinite(k) && k !== 0;
  const stops = [low];
  for (let step = 1; step <= STEPS; step++) {
    const share = step / STEPS;
    const value = step === STEPS ? high : skewed && share === 0.5 ? median
      : low + span * (skewed ? Math.expm1(k * share) / Math.expm1(k) : share);
    const stop = integer ? Math.round(value) : value;
    if (stop > stops[stops.length - 1] && stop <= high) stops.push(stop);
  }
  return stops;
}

/** 값에 가장 가까운 눈금 번호. 구간 밖의 값은 가까운 끝 눈금이다. */
export function nearestStop(stops: readonly number[], value: number): number {
  return stops.reduce((best, stop, index) =>
    Math.abs(stop - value) < Math.abs(stops[best] - value) ? index : best, 0);
}
