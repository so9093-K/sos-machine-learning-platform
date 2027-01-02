/** 값 예측 결과. 예측과 실제값의 평균 오차와 시간 추이를 본다. 임계값으로 나누는 판정은 없다. */
import { scoreHistogram } from "./score-distribution";
import { ScoreDistribution } from "./ScoreDistribution";
import { modelFeatureContext } from "./feature-presentation";
import { useModelRevision } from "./ModelInputPreparation";
import { ScoringTimeline } from "./ScoringTimeline";
import type { ModelRevision, ScoringResult } from "./types";

const rounded = (value: number, digits = 0) => value.toLocaleString("ko-KR", { maximumFractionDigits: digits });

export function ValuePredictionResults({ result, onTryModel }: { result: ScoringResult; onTryModel: (model: ModelRevision) => void }) {
  const { model, error, retry } = useModelRevision(result.model_revision_id);
  const target = model?.runtime.regression?.target;
  // 시각·요일 대신 예측을 설명하는 첫 입력(예: 기온)의 추이를 예측값과 나란히 그린다.
  const explaining = Object.keys(model?.runtime.regression?.contribution_groups[0]?.reference ?? {})[0];
  const unit = target?.unit ?? "", summary = result.score_summary;
  const histogram = scoreHistogram(summary, result.row_count);
  const figures = [
    { label: "평균 예측", value: summary.score_mean },
    { label: "최소 예측", value: summary.score_min },
    { label: "최대 예측", value: summary.score_max },
  ];
  return <section className="panel value-results">
    <header className="panel-head">
      <div><h3>{target?.label ?? ""} 예측 결과</h3><p>{rounded(result.row_count)}개 관측</p></div>
      {model?.playground_supported && <button type="button" className="secondary" onClick={() => onTryModel(model)}>Playground</button>}
    </header>
    {error && <p role="alert">{error} <button type="button" className="ghost" onClick={retry}>다시 조회</button></p>}
    <dl className="ml-resource-fields">
      {typeof summary.mean_absolute_error === "number" && <div className="ml-resource-field"><dt>실제값과의 평균 오차</dt>
        <dd>{rounded(summary.mean_absolute_error)}{unit}{typeof summary.mean_absolute_percentage_error === "number"
          && ` · ${rounded(summary.mean_absolute_percentage_error * 100, 2)}%`}</dd></div>}
      {figures.map(item => typeof item.value === "number" && <div className="ml-resource-field" key={item.label}><dt>{item.label}</dt><dd>{rounded(item.value)}{unit}</dd></div>)}
    </dl>
    {histogram && <ScoreDistribution histogram={histogram} label="예측값 분포" axisLabel={unit} />}
    <ScoringTimeline result={result} presentation={model ? modelFeatureContext(model) : undefined} firstFeature={explaining} valueTitle={"예측값" + (unit && " · " + unit)} />
  </section>;
}
