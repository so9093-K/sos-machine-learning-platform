/** 저장된 SHAP 설명 결과를 표시한다. 실행과 조회는 별도 훅에서 담당한다. */
import { featureLabel, formatFeatureValue, type FeaturePresentationContext } from "./feature-presentation";
import { useMemo, useState } from "react";
import { FeatureResultDetails } from "./FeatureResultDetails";
import { EvidenceFacts } from "./EvidenceFacts";
import type { ExplanationResult } from "./types";
import { readShapContributionData } from "./explanation-contract";

const numeric = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

export function ShapContributionChart({ result, presentation, valueLabel = "관측값",
  headingLevel = 6 }: {
  result: ExplanationResult; presentation?: FeaturePresentationContext; valueLabel?: string;
  /** 놓이는 화면의 제목 단계에 맞춘다. 결과 상세처럼 상위 제목이 h2이면 3을 쓴다. */
  headingLevel?: 3 | 4 | 5 | 6;
}) {
  const Heading = `h${headingLevel}` as "h3" | "h4" | "h5" | "h6";
  // Explanation 판본별로 선택을 묶어 다른 관측값의 Feature 선택이 남지 않게 한다.
  const [featureSelection, setFeatureSelection] = useState<{
    resultId: string; feature: string;
  } | null>(null);
  const output = result.output;
  const parsed = readShapContributionData(result);
  const values = parsed?.values ?? [];
  const baseline = parsed?.baseline, score = parsed?.score;
  const residual = parsed?.residual, shapSum = parsed?.sum ?? NaN;
  const isValid = parsed !== null;
  // 선택 항목만 바뀌어도 ECharts를 재초기화하지 않도록 불변 설명 출력별로 차트 데이터를 보존한다.
  const { contributions, shown, rest, restSum } = useMemo(() => {
    const contributions = [...values].sort((a, b) =>
      Math.abs(b.shap_value) - Math.abs(a.shap_value));
    const shown = contributions.filter(item => item.shap_value !== 0).slice(0, 5);
    const rest = contributions.slice(shown.length);
    const restSum = rest.reduce((sum, item) => sum + item.shap_value, 0);
    return { contributions, shown, rest, restSum };
  }, [output]);
  const key = (value: unknown) => typeof value === "number" && Number.isFinite(value)
    ? value.toLocaleString("ko-KR", { maximumFractionDigits: 7 }) : "미정의";
  const selected = (featureSelection && featureSelection.resultId === result.id
    ? shown.find(item => item.feature === featureSelection.feature) : undefined) ?? shown[0];
  const maxMagnitude = Math.max(...shown.map(item => Math.abs(item.shap_value)), Number.EPSILON);
  const signed = (value: number) => (value > 0 ? "+" : value < 0 ? "−" : "") + key(Math.abs(value));
  // 학습 중앙값 기준 입력을 그대로 설명하면 유효한 SHAP 결과도 모두 0이다.
  // 설명의 근거를 숨기지 않되 값이 없는 차트를 일반 기여도 순위처럼 보여주지 않는다.
  const zeroContributions = isValid && values.every(item => item.shap_value === 0);
  // 기여도가 모두 0이어도 실제 입력 Feature가 기준 입력과 같다고 추론할 수는 없다.
  const sameAsMedianReference = zeroContributions && values.every(item =>
    !item.missing_imputed && numeric(item.actual_value) &&
    item.actual_value === item.reference_median);
  if (!isValid) {
    return <p role="alert">SHAP 결과 불일치 · 결과 버전 확인 필요</p>;
  }
  return <section aria-label="SHAP 모델 점수 기여도" className="shap-result">
    <p className="explanation-baseline">학습 중앙값 기준</p>
    <Heading>{zeroContributions ? "기준 점수와 동일" :
      `주요 특성 기여도 · ${shown.length}개`}</Heading>
    {zeroContributions
      ? <div className="shap-zero" role="status">
          <strong>전체 특성 기여도 0</strong>
          <p>기준 점수 <strong>{key(baseline)}</strong> · 실제 점수 <strong>{key(score)}</strong>:
            허용 오차 내 일치</p>
          {sameAsMedianReference
            ? <p>전체 입력값과 학습 중앙값 일치</p>
            : <p>학습 중앙값과 다른 입력값 포함</p>}

        </div>
      : <>
          <div className="shap-summary-line"><div><span>기준 점수</span><strong>{key(baseline)}</strong></div>
            <span aria-hidden="true">+</span><div><span>전체 기여</span><strong>{signed(shapSum)}</strong></div>
            <span aria-hidden="true">=</span><div><span>이상 점수</span><strong>{key(score)}</strong></div></div>
          <div className="shap-contribution-list" role="group" aria-label="주요 특성 기여도">
            <div className="shap-contribution-legend"><span>점수 감소</span><span>점수 증가</span></div>
            {shown.map(item => {
              const positive = item.shap_value > 0;
              const extent = Math.abs(item.shap_value) / maxMagnitude * 50;
              return <button key={item.feature} type="button" className="shap-contribution-row surface-button"
                aria-pressed={selected.feature === item.feature} title={item.feature}
                onClick={() => setFeatureSelection({ resultId: result.id, feature: item.feature })}>
                <span className="shap-contribution-name">{featureLabel(item.feature,presentation)}</span>
                <span className="shap-contribution-track" aria-hidden="true"><span className="shap-zero-line" />
                  <span className={positive ? "shap-contribution-increase" : "shap-contribution-decrease"}
                    style={{ left: positive ? "50%" : `${50 - extent}%`, width: `${extent}%` }} /></span>
                <strong className={positive ? "shap-positive" : "shap-negative"}>{signed(item.shap_value)}</strong>
              </button>;
            })}
          </div>
          <div className="shap-feature-focus" aria-label="선택 특성 상세" aria-live="polite">
            <strong title={selected.feature}>{featureLabel(selected.feature,presentation)}</strong>
            <dl className="shap-feature-values">
              <div><dt>{valueLabel}</dt>
                <dd>{selected.missing_imputed ? "결측 대체" : selected.actual_value === null ? "결측" : formatFeatureValue(selected.feature, selected.actual_value,4,presentation)}</dd></div>
              <div><dt>학습 중앙값</dt><dd>{formatFeatureValue(selected.feature, selected.reference_median,4,presentation)}</dd></div>
              <div><dt>점수 기여</dt><dd>{signed(selected.shap_value)}</dd></div>
            </dl>
          </div>
          {rest.length > 0 && <div className="shap-remainder">
            <span>기타 특성 {rest.length}개 · 기여도 합계</span>
            <strong>{key(restSum)}</strong>

          </div>}
        </>}
    <details className="score-meaning"><summary>기여도 정보</summary><p>현재 입력의 모델 점수와 기준 점수 차이에 대한 Permutation SHAP 근사 기여도.</p></details>
    <details className="shap-technical">
      <summary>SHAP 계산 상세</summary>
      <div className="shap-technical-content">
        <section aria-label="SHAP 설명 방법과 기준">
          <Heading>설명 방법과 기준</Heading>
          <EvidenceFacts facts={[
            { label: "설명 방법", value: "Permutation SHAP" },
            { label: "모델 점수 척도", value: String(output.model_output) },
            { label: "기준 배경", value: `합성 관측값 ${key(output.baseline_row_count)}개` },
          ]} />
          <p className="hint">점수 합산 잔차: {key(residual)} · 기준 점수와 기여도 합의 재구성 오차</p>
        </section>
        <section aria-label="SHAP 재현 설정">
          <Heading>재현 설정</Heading>
          <EvidenceFacts compact facts={[
            { label: "순열 반복", value: typeof output.permutation_rounds === "number"
              ? `${key(output.permutation_rounds)}회` : "미정의" },
            { label: "Seed", value: key(output.sampling_seed) },
            { label: "SHAP 라이브러리", value: String(output.shap_version ?? "미정의") },
          ]} />
        </section>
      </div>
      <FeatureResultDetails presentation={presentation} key={result.id} summary={`특성별 상세 · ${contributions.length}개 항목`}
        columns={["관측값", "학습 중앙값", "점수 기여"]}
        rows={contributions.map(item => ({ feature: item.feature, values: [
          item.missing_imputed ? "결측 대체" : item.actual_value === null ? "결측값" : formatFeatureValue(item.feature,item.actual_value,4,presentation), formatFeatureValue(item.feature,item.reference_median,4,presentation), key(item.shap_value),
        ] }))} />
    </details>
  </section>;
}
