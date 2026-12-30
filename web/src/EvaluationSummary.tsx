import type { EvaluationRevision } from "./types";

const kindLabels: Record<string, string> = {
  labeled: "판정 평가",
  ranking_only: "순위 평가",
  unlabeled: "검토량 집계",
};
const relationLabels: Record<string, string> = {
  same_scoring_result: "동일 점수 데이터 평가",
  distinct_calibration_test_time_ranges: "시간 구간 비중복",
  different_scoring_result_disjointness_unverified: "다른 점수 데이터 · 구간 관계 미확인",
};

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
function amount(value: unknown): string {
  const n = finite(value);
  return n === null ? "—" : n.toLocaleString("ko-KR", { maximumSignificantDigits: 6 });
}
function count(value: unknown): string {
  const n = finite(value);
  return n === null ? "—" : `${n.toLocaleString("ko-KR")}건`;
}
function percent(value: unknown): string {
  const n = finite(value);
  return n === null ? "—" : `${(n * 100).toLocaleString("ko-KR", { maximumSignificantDigits: 4 })}%`;
}

function RatioMetric({label,value,detail}:{label:string;value:unknown;detail?:string}) {
  const n=finite(value);
  return <div className="evaluation-metric">
    <span>{label}</span><strong>{percent(value)}</strong>
    {n!==null&&n>=0&&n<=1&&<span className="evaluation-metric-track" role="img" aria-label={label+" "+percent(n)}><i style={{width:n*100+"%"}}/></span>}
    {detail&&<small>{detail}</small>}
  </div>;
}

/** 실제 판정량을 중심으로, 레이블이 있는 결과에서만 포착과 누락의 관계를 표시한다. */
export function EvaluationSummary({ evaluation }: { evaluation: EvaluationRevision }) {
  const metrics=evaluation.decision_metrics;
  const kind=String(metrics.evaluation_kind??"");
  const labeled=evaluation.label_coverage==="full"&&kind==="labeled";
  const applied=metrics.threshold!=null;
  const ranking=evaluation.ranking_metrics??{};
  const relation=typeof metrics.policy_reference_relation==="string"?metrics.policy_reference_relation:null;
  const total=finite(metrics.score_count), reviewed=finite(metrics.predicted_positive ?? metrics.predicted_anomalies);
  const truePositive=finite(metrics.true_positives),falseNegative=finite(metrics.false_negatives);
  const classification=typeof metrics.predicted_positive === "number";
  const actualAnomalies=truePositive!==null&&falseNegative!==null?truePositive+falseNegative:null;
  const cells=[
    {label:"포착 · 정탐",value:metrics.true_positives,style:"matched"},
    {label:"누락 · 미탐",value:metrics.false_negatives,style:"missed"},
    {label:"오탐",value:metrics.false_positives,style:"missed"},
    {label:"정상 판정",value:metrics.true_negatives,style:"matched"},
  ];
  return <section className="evaluation-summary" aria-label="평가 결과">
    <div className="evaluation-summary-heading"><h4>{kind==="unlabeled"&&!applied?"점수 집계":kindLabels[kind]??"평가 결과"}</h4>
      <span className="muted">{count(total)} · {evaluation.label_coverage==="full"?"레이블 포함":"레이블 미포함"}</span></div>
    {applied&&<div className="evaluation-review">
      <div className="evaluation-review-primary"><span>실제 검토량</span><strong>{count(reviewed)}</strong><b>{percent(metrics.alert_rate)}</b></div>
      <div className="evaluation-review-secondary"><span>점수 경계</span><strong>{amount(metrics.threshold)}</strong></div>
      {total!==null&&reviewed!==null&&total>0&&reviewed>=0&&reviewed<=total&&<div className="evaluation-review-distribution">
        <div className="evaluation-review-track" role="img" aria-label={`검토 대상 ${count(reviewed)}, 그 외 ${count(total-reviewed)}`}><i style={{width:reviewed/total*100+"%"}}/></div>
        <div><span>검토 대상 {count(reviewed)}</span><span>그 외 {count(total-reviewed)}</span></div>
      </div>}
    </div>}
    {labeled&&<><div className="evaluation-metrics">
      <RatioMetric label="정밀도" value={metrics.precision} detail={`포착 ${count(truePositive)} / 검토 ${count(reviewed)}`}/>
      <RatioMetric label="재현율" value={metrics.recall} detail={`포착 ${count(truePositive)} / 실제 대상 ${count(actualAnomalies)}`}/>
      <div className="evaluation-metric"><span>F1</span><strong>{amount(metrics.f1)}</strong></div>
    </div>
    <div className="evaluation-matrix"><h5>실제 레이블과 판정 결과</h5>
      <table aria-label="실제 레이블과 판정 결과"><thead><tr><th scope="col">실제 구분</th><th scope="col">검토 대상</th><th scope="col">그 외</th></tr></thead>
        <tbody>{(classification?["실제 대상 클래스","실제 그 외"]:["실제 이상","실제 정상"]).map((label,i)=><tr key={label}><th scope="row">{label}</th>
          {cells.slice(i*2,i*2+2).map(cell=><td key={cell.label} className={cell.style}><span>{cell.label}</span><strong>{count(cell.value)}</strong></td>)}</tr>)}</tbody></table>
    </div></>}
    {evaluation.label_coverage==="full"&&(finite(ranking.roc_auc)!==null||finite(ranking.average_precision)!==null)&&
      <div className="evaluation-ranking"><h5>순위 지표</h5><div className="evaluation-metrics">
        {finite(ranking.roc_auc)!==null&&<div className="evaluation-metric"><span>ROC-AUC</span><strong>{amount(ranking.roc_auc)}</strong></div>}
        {finite(ranking.average_precision)!==null&&<div className="evaluation-metric"><span>평균 정밀도 (AP)</span><strong>{amount(ranking.average_precision)}</strong></div>}
      </div></div>}
    {relation&&<p className="evaluation-relation">{relationLabels[relation]??relation}</p>}
  </section>;
}
