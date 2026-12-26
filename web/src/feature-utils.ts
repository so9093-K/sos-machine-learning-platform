/** API 변환 계약은 Pydantic에서 생성된 타입을 그대로 사용한다. */
import type { components } from "./api.generated";

type ApiStep = components["schemas"]["Step"];
/** 한 변환 요청의 최대 단계 수. 서버 `Transform.steps`의 `max_length`와 같다. */
export const MAX_TRANSFORM_STEPS = 30;
// Pydantic가 기본값을 채우는 필드는 UI 요청 초안에서 생략할 수 있다.
export type FeatureStep = Omit<ApiStep, "periods" | "window"> &
  Partial<Pick<ApiStep, "periods" | "window">>;
export function createStep(
  op: string, column: string, raw: string, dtype?: string, size?: number,
  columns?: string[],
): FeatureStep {
  if (op === "select") {
    if (!columns?.length || new Set(columns).size !== columns.length) {
      throw new Error("서로 다른 컬럼을 하나 이상 선택해 주세요.");
    }
    return { op, columns };
  }
  if (!column) throw new Error("컬럼을 선택해 주세요.");
  if (op === "fill_null") {
    if (!raw.trim()) throw new Error("결측값 대체 값을 입력해 주세요.");
    if (dtype === "String" || dtype === "Categorical") {
      return { op, column, value: raw };
    }
    const parsed = Number(raw);
    return { op, column, value: Number.isFinite(parsed) ? parsed : raw };
  }
  if (op === "cast") return { op, column, dtype: "Float64" };
  if (op === "rename") {
    // 모델 입력 이름은 정확히 대조하므로 입력한 이름을 다듬지 않는다.
    if (!raw.trim()) throw new Error("새 컬럼 이름을 입력해 주세요.");
    if (raw === column) throw new Error("현재 이름과 다른 새 이름을 입력해 주세요.");
    return { op, column, alias: raw };
  }
  if (op === "lag" || op === "rolling_mean") {
    const parameter = size ?? (op === "lag" ? 1 : 3);
    const minimum = op === "lag" ? 1 : 2;
    if (!Number.isInteger(parameter) || parameter < minimum || parameter > 1000) {
      throw new Error(`크기는 ${minimum}~1000 범위의 정수여야 합니다.`);
    }
    return op === "lag" ? { op, column, periods: parameter }
      : { op, column, window: parameter };
  }
  if (op === "filter_not_null" || op === "null_non_finite") return { op, column };
  throw new Error("지원하지 않는 변환입니다.");
}
export function needsTimeOrder(steps: FeatureStep[]): boolean {
  return steps.some(step => step.op === "lag" || step.op === "rolling_mean");
}
export function histogram(rows: Record<string, unknown>[], column: string, bins = 8):
  { labels: string[]; counts: number[] } | null {
  if (!column) return null;
  const values = rows.map(row => row[column]).filter(
    (value): value is number => typeof value === "number" && Number.isFinite(value));
  if (!values.length) return null;
  const min = Math.min(...values), max = Math.max(...values);
  if (min === max) return { labels: [min.toLocaleString("ko-KR", { maximumSignificantDigits: 8 })], counts: [values.length] };
  const counts = Array.from({ length: bins }, () => 0);
  values.forEach(value => {
    const index = Math.min(bins - 1, Math.floor((value - min) / (max - min) * bins));
    counts[index]++;
  });
  const edges = counts.map((_, i) => min + (max - min) * (i / bins));
  // 고정 소수 둘째 자리 대신 구간마다 구별 가능한 표시 정밀도를 사용한다.
  // 매우 작은 값(예: 1e-6) 또는 큰 값에서도 모든 축 라벨이 같은 값으로 보이지 않게 한다.
  const formatEdge = (value: number, digits: number) => {
    const absolute = Math.abs(value);
    return absolute !== 0 && (absolute < 0.001 || absolute >= 1e9)
      ? Number(value.toPrecision(digits)).toExponential()
      : value.toLocaleString("ko-KR", { maximumSignificantDigits: digits });
  };
  let digits = 4;
  let labels = edges.map(value => formatEdge(value, digits));
  while (new Set(labels).size < new Set(edges).size && digits < 17) {
    digits += 1;
    labels = edges.map(value => formatEdge(value, digits));
  }
  return { labels, counts };
}
