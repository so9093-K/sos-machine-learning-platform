/** 기존 독립 설명 Job을 SHAP 방법으로 요청하고 해당 결과를 탐구한다. */
import { activityFeatureLabel, formatFeatureValue } from "./feature-presentation";
import { useEffect, useMemo, useRef, useState } from "react";
import { FeatureResultDetails } from "./FeatureResultDetails";
import { EvidenceFacts } from "./EvidenceFacts";


import { formatError, request, submitJob } from "./api";
import type { MLResourceKind } from "./PlatformNavigation";
import type { ExplanationResult, Job, JobPage } from "./types";

/** ECharts 기본 HTML 툴팁에 Dataset/모델 Feature 이름을 직접 삽입하지 않는다. */
export function escapeShapTooltipText(text: string): string {
  const entities: Record<string, string> = {
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  };
  return text.replace(/[&<>"']/g, char => entities[char]);
}

const METHOD = "permutation_shap_median_v1";
const terminal = new Set(["Succeeded", "Failed", "Cancelled"]);
export type ShapContribution = { feature: string; shap_value: number; actual_value: number | null;
  reference_median: number; missing_imputed: boolean };

const numeric = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** 동일한 불변 설명 출력을 조사 화면과 Playground가 같은 기준으로 읽는다. */
export function readShapContributionData(result: ExplanationResult) {
  const output = result.output;
  const values = Array.isArray(output.feature_contributions) ? output.feature_contributions as ShapContribution[] : [];
  const baseline = output.baseline_score, score = output.score;
  const reconstructed = output.reconstructed_score, residual = output.additivity_residual;
  const valid = values.length > 0 && values.every(item => item &&
    typeof item.feature === "string" && item.feature.length > 0 &&
    numeric(item.shap_value) && numeric(item.reference_median) &&
    (item.actual_value === null || numeric(item.actual_value)));
  const sum = valid ? values.reduce((total, item) => total + item.shap_value, 0) : NaN;
  const tolerance = 1e-7;
  if (!(output.method === METHOD && output.additive_attribution === true &&
    output.model_output === "negative_sklearn_score_samples" &&
    output.baseline_row_count === 1 && valid &&
    numeric(baseline) && numeric(score) && numeric(reconstructed) && numeric(residual) &&
    Math.abs(baseline + sum - score) <= tolerance &&
    Math.abs(reconstructed - score) <= tolerance &&
    Math.abs(residual - (score - reconstructed)) <= tolerance)) return null;
  return { values, baseline, score, sum, reconstructed, residual };
}
export type ShapContributionData = NonNullable<ReturnType<typeof readShapContributionData>>;

export function ShapContributionChart({ result, valueLabel = "관측값",
  headingLevel = 6 }: {
  result: ExplanationResult; valueLabel?: string;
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
                <span className="shap-contribution-name">{activityFeatureLabel(item.feature)}</span>
                <span className="shap-contribution-track" aria-hidden="true"><span className="shap-zero-line" />
                  <span className={positive ? "shap-contribution-increase" : "shap-contribution-decrease"}
                    style={{ left: positive ? "50%" : `${50 - extent}%`, width: `${extent}%` }} /></span>
                <strong className={positive ? "shap-positive" : "shap-negative"}>{signed(item.shap_value)}</strong>
              </button>;
            })}
          </div>
          <div className="shap-feature-focus" aria-label="선택 특성 상세" aria-live="polite">
            <strong title={selected.feature}>{activityFeatureLabel(selected.feature)}</strong>
            <dl className="shap-feature-values">
              <div><dt>{valueLabel}</dt>
                <dd>{selected.missing_imputed ? "결측 대체" : selected.actual_value === null ? "결측" : formatFeatureValue(selected.feature, selected.actual_value)}</dd></div>
              <div><dt>학습 중앙값</dt><dd>{formatFeatureValue(selected.feature, selected.reference_median)}</dd></div>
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
            { label: "모델 점수 출력", value: "-score_samples" },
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
      <FeatureResultDetails key={result.id} summary={`특성별 상세 · ${contributions.length}개 항목`}
        columns={["관측값", "학습 중앙값", "점수 기여"]}
        rows={contributions.map(item => ({ feature: item.feature, values: [
          item.missing_imputed ? "결측 대체" : key(item.actual_value), key(item.reference_median), key(item.shap_value),
        ] }))} />
    </details>
  </section>;
}

export function ShapExplanation({
  candidate, scoringResultId, modelRevisionId, canRun, canCancel, onOpenResource,
}: {
  candidate: { row_index: number; anomaly_score: number };
  scoringResultId: string; modelRevisionId: string | null;
  canRun: boolean; canCancel: boolean;
  onOpenResource: (kind: MLResourceKind, id: string) => void;
}) {
  const [job, setJob] = useState<Job | null>(null);
  const [result, setResult] = useState<ExplanationResult | null>(null);
  const [lookup, setLookup] = useState<"loading" | "ready" | "error">("loading");
  const [lookupRetry, setLookupRetry] = useState(0);
  const [olderJobsExist, setOlderJobsExist] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [resultLoading, setResultLoading] = useState(false);
  const submitted = useRef(false);

  useEffect(() => {
    let active = true;
    setLookup("loading");
    void request<JobPage>("/api/jobs?kind=ml_explain&limit=100")
      .then(page => {
        if (!active || submitted.current) return;
        const prior = page.items.filter(item =>
          item.spec.scoring_result_id === scoringResultId &&
          item.spec.row_index === candidate.row_index &&
          item.spec.method === METHOD
        ).sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
        if (!prior) { setOlderJobsExist(Boolean(page.next_cursor)); setLookup("ready"); return; }
        setOlderJobsExist(false);
        return request<Job>("/api/jobs/" + encodeURIComponent(prior.id))
          .then(next => {
            if (!active || submitted.current) return;
            if (next.spec.scoring_result_id !== scoringResultId ||
                next.spec.row_index !== candidate.row_index || next.spec.method !== METHOD) {
              throw new Error("기존 SHAP 작업과 선택한 후보가 일치하지 않습니다.");
            }
            setJob(next);
            setLookup("ready");
          });
      }).catch(() => { if (active && !submitted.current) setLookup("error"); });
    return () => { active = false; };
  }, [scoringResultId, candidate.row_index, lookupRetry]);

  useEffect(() => {
    if (!job || terminal.has(job.status) || error) return;
    let active = true;
    const interval = setInterval(() => {
      void request<Job>("/api/jobs/" + encodeURIComponent(job.id))
        .then(next => { if (active) setJob(next); })
        .catch(reason => { if (active) setError(formatError(reason)); });
    }, 2000);
    return () => { active = false; clearInterval(interval); };
  }, [job?.id, job?.status, error, retry]);

  useEffect(() => {
    if (job?.status !== "Succeeded") return;
    const id = job.result?.explanation_result_id;
    if (typeof id !== "string") { setError("완료된 SHAP 설명 결과를 찾지 못했습니다."); return; }
    let active = true;
    setResultLoading(true);
    void request<ExplanationResult>("/api/ml/explanations/" + encodeURIComponent(id))
      .then(next => {
        if (!active) return;
        const explainedScore = next.output.score;
        if (next.scoring_result_id !== scoringResultId ||
            next.row_index !== candidate.row_index || next.method !== METHOD ||
            (modelRevisionId !== null && next.model_revision_id !== modelRevisionId) ||
            typeof explainedScore !== "number" || !Number.isFinite(explainedScore) ||
            Math.abs(explainedScore - candidate.anomaly_score) >
              1e-10 + 1e-9 * Math.abs(candidate.anomaly_score)) {
          setResult(null);
          setError("SHAP 설명 버전의 모델·관측치·이상 점수가 현재 후보와 일치하지 않습니다.");
        } else { setResult(next); setError(""); }
      }).catch(reason => { if (active) setError(formatError(reason)); })
      .finally(() => { if (active) setResultLoading(false); });
    return () => { active = false; };
  }, [job?.id, job?.status, job?.result?.explanation_result_id,
    scoringResultId, candidate.row_index, candidate.anomaly_score, modelRevisionId, retry]);

  async function submit() {
    if (!canRun || busy || lookup !== "ready" || (job && !terminal.has(job.status))) return;
    submitted.current = true;
    setBusy(true); setJob(null); setResult(null); setError("");
    try {
      setJob(await submitJob<Job>("/api/ml/explanations/jobs", {
        scoring_result_id: scoringResultId, row_index: candidate.row_index, method: METHOD,
      }));
    } catch (e) {
      submitted.current = false;
      setError("SHAP 계산 요청에 실패했습니다: " + formatError(e));
    }
    finally { setBusy(false); }
  }

  async function cancel() {
    if (!job || terminal.has(job.status) || job.cancel_requested || busy || !canCancel) return;
    setBusy(true); setError("");
    const id = job.id;
    try {
      const next = await request<Job>(
        "/api/jobs/" + encodeURIComponent(id) + "/cancel", { method: "POST" });
      setJob(previous => previous?.id === id ? next : previous);
    } catch (e) { setError(formatError(e)); }
    finally { setBusy(false); }
  }

  return <div className="shap-explanation">
    <h6>점수 기여도 <small>SHAP</small></h6>

    {!result && <p className="explanation-baseline">학습 중앙값 기준</p>}
    {lookup === "loading" && <p role="status">기여도 결과 조회 중</p>}
    {lookup === "error" && <div role="alert">
      <p>이전 SHAP 작업을 확인하지 못했습니다.</p>
      <button type="button" className="secondary" onClick={() => setLookupRetry(n => n + 1)}>
        작업 이력 다시 조회</button>
    </div>}
    {canRun && !result && (!job || terminal.has(job.status)) &&
      <button type="button" disabled={busy || lookup !== "ready"} onClick={() => void submit()}>
        {busy ? "기여도 계산 요청 중" :
          job ? "기여도 재계산" : "기여도 계산"}
      </button>}
    {!job && lookup === "ready" && olderJobsExist && <p className="hint">
      최근 100건에 기존 SHAP 작업이 없습니다. 오래된 결과는 독립 설명 작업 이력에서 확인하세요.
    </p>}
    {!canRun && <p className="hint">조회 전용 · 기여도 계산 권한 필요</p>}
    {job && <p role="status" className="shap-job-status">
      {job.status === "Succeeded" ? "SHAP 분석 완료" :
        job.status === "Running" ? "SHAP 분석 중" :
        job.status === "Queued" ? "SHAP 분석 대기 중" :
        job.status === "Cancelled" ? "SHAP 분석 취소됨" : "SHAP 분석 실패"}
      {job.cancel_requested ? " · 취소 요청됨" : ""}
      {job.error_code ? " · 오류 " + job.error_code : ""}
    </p>}
    {job && !terminal.has(job.status) && canCancel && <button type="button"
      className="secondary" disabled={busy || job.cancel_requested} onClick={() => void cancel()}>
      {job.cancel_requested ? "취소 처리 중" : "SHAP 계산 취소 요청"}
    </button>}
    {job?.status === "Succeeded" && !result && !error && resultLoading &&
      <p role="status">SHAP 계산이 완료됐습니다. 결과 버전을 불러오는 중입니다.</p>}
    {error && <div role="alert">
      <p>{error}</p>
      {job && <button type="button" className="secondary"
        onClick={() => { setError(""); setRetry(n => n + 1); }}>설명 결과 다시 조회</button>}
      {!job && <p className="hint">위의 ‘SHAP 기여도 계산’으로 다시 요청할 수 있습니다.</p>}
    </div>}
    {job?.status === "Failed" && <p role="alert">SHAP 계산이 실패했습니다. 작업 이력에서 오류를 확인하세요.</p>}
    {job?.status === "Cancelled" && <p>SHAP 계산이 취소됐습니다.</p>}
    {result && <><ShapContributionChart result={result} />
      <button type="button" className="secondary"
        onClick={() => onOpenResource("explanation", result.id)}>SHAP 결과 상세 →</button>
      {canRun && <button type="button" className="secondary shap-recalculate"
        disabled={busy || lookup !== "ready"} onClick={() => void submit()}>
        {busy ? "기여도 계산 요청 중" : "SHAP 다시 계산"}
      </button>}
    </>}
  </div>;
}
