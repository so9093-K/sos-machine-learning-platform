import { CHART_COLORS, DataChart } from "./DataChart";
import { FeatureResultDetails } from "./FeatureResultDetails";
import { featureLabel, formatFeatureValue, type FeaturePresentationContext } from "./feature-presentation";
import type { ExplanationResult } from "./types";
const numeric = (value: unknown): number | null => typeof value === "number" && Number.isFinite(value) ? value : null;

/** ECharts 기본 HTML 툴팁에 Dataset/모델 Feature 이름을 직접 삽입하지 않는다. */
export function escapeSensitivityTooltipText(text: string): string {
  const entities: Record<string, string> = {
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  };
  return text.replace(/[&<>"']/g, char => entities[char]);
}

const formatSensitivityValue = (value: number) =>
  value !== 0 && Math.abs(value) < 1e-8 ? value.toExponential(3)
    : value.toLocaleString("ko-KR", { maximumFractionDigits: 8 });

export function SensitivityChart({ result, presentation, headingLevel = 6 }: {
  result: ExplanationResult; presentation?: FeaturePresentationContext;
  /** 놓이는 화면의 제목 단계에 맞춘다. */
  headingLevel?: 3 | 4 | 5 | 6;
}) {
  const Heading = `h${headingLevel}` as "h3" | "h4" | "h5" | "h6";
  const raw = result.output.feature_sensitivities;
  const entries = (Array.isArray(raw) ? raw as Array<Record<string, unknown>> : [])
    .filter(entry => typeof entry.feature === "string" && numeric(entry.anomaly_score_delta) !== null)
    .sort((a, b) => Math.abs(Number(b.anomaly_score_delta)) - Math.abs(Number(a.anomaly_score_delta)));
  const ranked = entries.filter(entry => entry.anomaly_score_delta !== 0).slice(0, 5);
  if (!entries.length) return <p>점수 민감도 결과 없음</p>;
  const shown = [...ranked].reverse();
  const option = { baseOption: {
    aria: { enabled: true },
    tooltip: { trigger: "axis", formatter: (params: Array<{ dataIndex: number }>) => {
      const item = shown[params[0]?.dataIndex ?? -1];
      return item ? `${escapeSensitivityTooltipText(featureLabel(String(item.feature),presentation))}<br/>점수 차이 ${formatSensitivityValue(Number(item.anomaly_score_delta))}` : "";
    } },
    grid: { left: 210, right: 35, top: 18, bottom: 40 },
    xAxis: { type: "value" as const, name: "점수 차이", nameLocation: "middle" as const, nameGap: 28,
      axisLabel: { formatter: (value: number) => value !== 0 && Math.abs(value) < 0.001
        ? value.toExponential(1) : value.toFixed(3) } },
    yAxis: { type: "category" as const, data: shown.map(x => featureLabel(String(x.feature),presentation)),
      axisLabel: { width: 180, overflow: "truncate" as const, fontSize: 12 } },
    series: [{ type: "bar" as const, name: "점수 차이",
      data: shown.map(x => Number(x.anomaly_score_delta)),
      itemStyle: { color: (params: { value: number }) =>
        params.value >= 0 ? CHART_COLORS.positive : CHART_COLORS.negative },
      markLine: { silent: true, symbol: "none", label: { show: false }, data: [{ xAxis: 0 }] } }],
  }, media: [{ query: { maxWidth: 620 }, option: {
    grid: { left: 135, right: 25, top: 18, bottom: 48 },
    yAxis: { axisLabel: { width: 110, overflow: "truncate" as const, fontSize: 11 } },
  } }] };
  const number = (value: unknown) => numeric(value) === null ? "결측" : formatSensitivityValue(Number(value));
  return <div className="sensitivity-result">
    {ranked.length ? <>
      <Heading>점수 변화가 큰 항목 {ranked.length}개</Heading>
      <DataChart option={option} ariaLabel="점수 변화의 절댓값이 큰 상위 5개 항목의 치환 민감도" />
      <p className="hint">각 항목을 학습 중앙값으로 바꿨을 때의 점수 차이입니다. 양수는 점수가 낮아진 경우이며 인과적 기여도는 아닙니다.</p>
    </> : <div className="shap-zero" role="status">{entries.every(item => numeric(item.actual_value) !== null && item.actual_value === item.reference_median)
      ? <p>입력값이 이미 학습 중앙값과 같습니다. 이번 치환에서는 실제 입력값이 달라지지 않았습니다.</p>
      : entries.some(item => numeric(item.actual_value) !== null && numeric(item.reference_median) !== null && item.actual_value !== item.reference_median)
        ? <p>기준값과 다른 입력을 각각 바꿔도 이번 비교에서 점수가 달라지지 않았습니다. 이 결과만으로 항목의 전반적인 중요도를 판단할 수는 없습니다.</p>
        : <p>점수 변화 0 · 변경 전 입력값 미기록</p>}</div>}
    <FeatureResultDetails presentation={presentation} key={result.id} summary={`특성별 상세 · ${entries.length}개 항목`}
      columns={["관측값", "학습 중앙값", "치환 후 점수", "점수 차이"]}
      rows={entries.map(item => ({ feature: String(item.feature), values: [
        item.missing_imputed ? "결측값 대체" : numeric(item.actual_value) === null ? "결측" : formatFeatureValue(String(item.feature),Number(item.actual_value),4,presentation),
        numeric(item.reference_median) === null ? "결측" : formatFeatureValue(String(item.feature),Number(item.reference_median),4,presentation),
        number(item.score_if_replaced), number(item.anomaly_score_delta),
      ] }))} />
  </div>;
}
