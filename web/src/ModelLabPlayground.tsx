/** Dataset 등록 없이 실제 Worker Playground Job으로 한 관측치를 점수화한다. */
import { useEffect, useMemo, useRef, useState } from "react";
import { profileFeatureNames } from "./FeatureProfile";
import { formatError, request, submitJob } from "./api";
import { activityFeatureLabel } from "./ActivityFeatureLabels";
import { groupFeatures } from "./FeatureGroups";
import { formatFeatureValue } from "./feature-format";
import { PlaygroundResult, formatPlaygroundScore as formatScore, type PlaygroundComparison } from "./PlaygroundResult";
import { PlaygroundExplanations } from "./PlaygroundExplanations";
import type { Job, ModelRevision } from "./types";

const TERMINAL = new Set(["Succeeded", "Failed", "Cancelled"]);
export function exampleValues(model: ModelRevision): Record<string, string> | null {
  const medians = model.runtime?.feature_reference_medians;
  const dtypes = model.runtime?.feature_dtypes;
  if (!Array.isArray(medians) || !Array.isArray(dtypes) ||
      medians.length !== model.features.length || dtypes.length !== model.features.length ||
      !medians.every(value => typeof value === "number" && Number.isFinite(value))) return null;
  return Object.fromEntries(model.features.map((name, i) => {
    const dtype = String(dtypes[i]);
    const value = dtype.startsWith("Int") || dtype.startsWith("UInt")
      ? Math.round(medians[i] as number) : medians[i];
    return [name, String(Math.max(dtype.startsWith("UInt") ? 0 : -Infinity, value))];
  }));
}

export function playgroundNumberValid(raw: string, dtype: string): boolean {
  if (!raw.trim()) return false;
  const value = Number(raw);
  if (!Number.isFinite(value)) return false;
  if (/^U?Int(8|16|32|64)$/.test(dtype)) {
    if (!Number.isSafeInteger(value)) return false;
    const bits = Number(dtype.match(/\d+$/)?.[0] ?? "0");
    const unsigned = dtype.startsWith("UInt");
    const low = unsigned ? 0 : -(2 ** (bits - 1));
    const high = Math.min(Number.MAX_SAFE_INTEGER,
      unsigned ? 2 ** bits - 1 : 2 ** (bits - 1) - 1);
    return value >= low && value <= high;
  }
  if (dtype === "Float32") return Math.abs(value) <= 3.4028234663852886e38;
  return dtype === "Float64";
}

/** Dataset 관측값은 새로운 Job을 만들지 않고 편집 초깃값으로만 전달한다. */
export type ObservationExperiment = {
  id: string;
  modelRevisionId: string;
  rowIndex: number;
  fields: Record<string, string>;
} & (
  | { scoringResultId: string; originalScore: number; sourceName?: string }
  | { datasetId: string; datasetVersion: string; sourceName: string; originalScore: null }
  | { jobId: string; sourceName: string; originalScore: number }
);

const MISSING = "null";
function fieldValue(raw: string | undefined): number | null {
  return raw === MISSING || raw == null || !raw.trim() ? null : Number(raw);
}
function fieldValid(raw: string, dtype: string): boolean {
  return raw === MISSING ? playgroundNumberValid("0", dtype) : playgroundNumberValid(raw, dtype);
}
function fieldText(value: unknown): string {
  return value === null ? MISSING : typeof value === "number" && Number.isFinite(value) ? String(value) : "";
}
function sourceLabel(source: ObservationExperiment) {
  return "scoringResultId" in source ? `분석 결과 행 #${source.rowIndex}`
    : "datasetId" in source ? `${source.sourceName} · 미리보기 ${source.rowIndex + 1}행` : source.sourceName;
}

/** 관측값 전체가 선택 모델의 Playground 입력 계약에 맞을 때에만 전달한다. */
export function observationInputForPlayground(
  model: ModelRevision, values: Record<string, unknown>,
): { fields: Record<string, string> | null; invalid: string[] } {
  const dtypes = model.runtime?.feature_dtypes;
  const invalid: string[] = [];
  const fields: Record<string, string> = {};
  model.features.forEach((name, index) => {
    const value = values[name];
    const dtype = Array.isArray(dtypes) ? String(dtypes[index] ?? "") : "";
    const raw = fieldText(value);
    if (!fieldValid(raw, dtype)) invalid.push(name);
    else fields[name] = raw;
  });
  return { fields: invalid.length ? null : fields, invalid };
}

/** 관측값을 가져오기 전의 Job을 새 실험 결과처럼 노출하지 않는다. */
export function playgroundJobVisibleAfterImport(
  source: ObservationExperiment | null, jobAtImport: string | null, currentJobId: string | null,
): boolean {
  return source === null || (currentJobId !== null && currentJobId !== jobAtImport);
}

/** 현재 편집값이 실제로 성공한 Job에서 제출한 값과 일치하는지 확인한다. */
export function playgroundInputMatchesResult(
  fields: Record<string, string>, submitted: Record<string, unknown> | null | undefined,
  names: readonly string[],
): boolean {
  return Boolean(submitted) && Object.keys(submitted!).length === names.length &&
    names.every(name => {
      const raw = fields[name]?.trim() ?? "";
      const previous = submitted?.[name];
      return raw === MISSING ? previous === null : raw !== "" && Number.isFinite(Number(raw)) &&
        typeof previous === "number" && Number.isFinite(previous) &&
        Number(raw) === previous;
    });
}

/** 숫자 표기의 차이가 아니라 실제 모델에 전달될 값의 차이를 찾는다. */
export function playgroundChangedFeatures(
  fields: Record<string, string>, reference: Record<string, string>, names: readonly string[],
): string[] {
  return names.filter(name => {
    const current = fields[name]?.trim() ?? "";
    const baseline = reference[name]?.trim() ?? "";
    if (!current || !baseline || !Number.isFinite(Number(current)) ||
        !Number.isFinite(Number(baseline))) return current !== baseline;
    return Number(current) !== Number(baseline);
  });
}

export type PlaygroundRun = { modelRevisionId: string; features: Record<string, number | null>; score: number };

export function ModelLabPlayground({ model, canRun, canCancel, observationInput, onBackToAnalysis, onLatestRun, onAnalyze, initialMode = "reference", onBusyChange, topicId }: {
  model: ModelRevision; canRun: boolean; canCancel: boolean;
  observationInput?: ObservationExperiment | null;
  onBackToAnalysis?: () => void;
  /** 마지막으로 점수가 확인된 실제 제출 입력. 편집 중인 값이 아니다. */
  onLatestRun?: (run: PlaygroundRun) => void;
  onAnalyze?: () => void;
  initialMode?: "empty" | "reference";
  onBusyChange?: (busy: boolean) => void;
  topicId?: string;
}) {
  const reference = exampleValues(model);
  const initialFields = initialMode === "reference" ? reference : null;
  const [inputSearch, setInputSearch] = useState("");
  const [inputFilter, setInputFilter] = useState("all");
  const [importedSource, setImportedSource] = useState<ObservationExperiment | null>(observationInput ?? null);
  const [sourceBaselineScore, setSourceBaselineScore] = useState<number | null>(observationInput?.originalScore ?? null);
  const [fromReference, setFromReference] = useState(initialMode === "reference" && !observationInput && !!reference);
  const [importedAfterJobId, setImportedAfterJobId] = useState<string | null>(null);
  const appliedObservation = useRef<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>(() =>
    observationInput?.fields ?? initialFields ?? Object.fromEntries(model.features.map(name => [name, ""])));
  const [editBaseline, setEditBaseline] = useState<Record<string, string>>(() =>
    observationInput?.fields ?? initialFields ?? Object.fromEntries(model.features.map(name => [name, ""])));
  const [job, setJob] = useState<Job | null>(null);
  const [lastScore, setLastScore] = useState<number | null>(null);
  const [latestSuccessfulJob, setLatestSuccessfulJob] = useState<Job | null>(null);
  const [comparison, setComparison] = useState<PlaygroundComparison | null>(null);
  const [shapVisited, setShapVisited] = useState(false);
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const submitting = useRef(false);
  useEffect(() => {
    if (!job || TERMINAL.has(job.status)) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const poll = async () => {
      try {
        const next = await request<Job>("/api/jobs/" + encodeURIComponent(job.id));
        if (alive) {
          setError("");
          setJob(next);
          const value = next.result?.anomaly_score;
          if (next.status === "Succeeded") {
            if (typeof value === "number" && Number.isFinite(value)) {
              setLastScore(value);
              setLatestSuccessfulJob(next);
            } else setError("점수화가 완료됐지만 결과 점수를 확인할 수 없습니다.");
          }
        }
      } catch (cause) {
        if (alive) setError("실행 상태 조회 실패: " + formatError(cause));
      } finally {
        if (alive) timer = setTimeout(() => void poll(), 2000);
      }
    };
    timer = setTimeout(() => void poll(), 1200);
    return () => { alive = false; if (timer) clearTimeout(timer); };
  }, [job?.id, job?.status]);

  const latestRunHandler = useRef(onLatestRun);
  latestRunHandler.current = onLatestRun;
  useEffect(() => {
    const score = latestSuccessfulJob?.result?.anomaly_score;
    const submitted = latestSuccessfulJob?.spec.features;
    if (!latestSuccessfulJob || typeof score !== "number" || !submitted || typeof submitted !== "object") return;
    latestRunHandler.current?.({ modelRevisionId: model.id, score,
      features: submitted as Record<string, number | null> });
  }, [latestSuccessfulJob?.id, model.id]);

  const featureDtypes = Array.isArray(model.runtime.feature_dtypes)
    ? model.runtime.feature_dtypes as string[] : [];
  const input = model.features.map((name, index) => {
    const raw = fields[name]?.trim() ?? "";
    const dtype = String(featureDtypes[index] ?? "");
    return { name, value: fieldValue(raw),
      valid: fieldValid(raw, dtype) };
  });
  const invalid = input.filter(item => !item.valid);
  const running = sending || Boolean(job && !TERMINAL.has(job.status));
  useEffect(() => { onBusyChange?.(running); return () => onBusyChange?.(false); }, [running, onBusyChange]);
  useEffect(() => {
    if (!observationInput || observationInput.modelRevisionId !== model.id ||
        appliedObservation.current === observationInput.id || running) return;
    // 실행 중 입력을 바꾸지 않으며, 새 관측값을 가져와도 Job은 자동 제출하지 않는다.
    appliedObservation.current = observationInput.id;
    setFields(observationInput.fields);
    setEditBaseline(observationInput.fields);
    setInputSearch(""); setInputFilter("all");
    setImportedSource(observationInput);
    setSourceBaselineScore(observationInput.originalScore);
    setFromReference(false);
    // 과거 Job 결과를 새 관측값 실험의 결과로 표시하지 않는다.
    setImportedAfterJobId(job?.id ?? null);
  }, [observationInput, model.id, running, job?.id]);
  // 미리보기에서 가져온 원본은 첫 실제 계산이 성공한 경우에만 동일 관측의 비교 기준을 얻는다.
  useEffect(() => {
    if (!importedSource || sourceBaselineScore !== null || !latestSuccessfulJob ||
        latestSuccessfulJob.spec.model_revision_id !== model.id) return;
    const score = latestSuccessfulJob.result?.anomaly_score;
    if (typeof score === "number" && Number.isFinite(score) &&
        playgroundInputMatchesResult(importedSource.fields, latestSuccessfulJob.spec.features as Record<string, unknown>, model.features))
      setSourceBaselineScore(score);
  }, [importedSource, sourceBaselineScore, latestSuccessfulJob?.id, model.id]);
  const submittedFeatures = job?.spec.features;
  const submittedInput = submittedFeatures && typeof submittedFeatures === "object" &&
    !Array.isArray(submittedFeatures)
    ? submittedFeatures as Record<string, unknown> : null;
  const matchesCompletedInput = job?.status === "Succeeded" && lastScore !== null &&
    playgroundInputMatchesResult(fields, submittedInput, model.features);
  const editedNames = playgroundChangedFeatures(fields, editBaseline, model.features);
  const observationEdits = importedSource
    ? playgroundChangedFeatures(fields, importedSource.fields, model.features) : [];
  const showCurrentJob = playgroundJobVisibleAfterImport(importedSource, importedAfterJobId, job?.id ?? null);
  const newJobAfterImport = Boolean(importedSource && showCurrentJob);
  const inputGroups = groupFeatures(
    Object.fromEntries(model.features.map(name => [name, null])), topicId);
  const searchedNames = model.features.filter(name => {
    const term = inputSearch.trim().toLocaleLowerCase();
    const matchesSearch = [name, activityFeatureLabel(name)].some(value => value.toLocaleLowerCase().includes(term));
    const matchesFilter = inputFilter === "all" ||
      (inputFilter === "changed" && (importedSource ? observationEdits : editedNames).includes(name)) ||
      (inputFilter === "invalid" && invalid.some(item => item.name === name)) ||
      inputGroups.find(group => group.id === inputFilter)?.entries.some(([entry]) => entry === name);
    return matchesSearch && matchesFilter;
  });
  const explanationAvailable = model.explanation_methods.includes("permutation_shap_median_v1");
  async function execute() {
    if (!canRun || running || invalid.length || submitting.current) return;
    submitting.current = true;
    setSending(true); setError("");
    const anchor: PlaygroundComparison | null = importedSource ? {
      modelId: model.id, label: "원래 입력", score: sourceBaselineScore,
      fields: Object.fromEntries(model.features.map(name => [name, fieldValue(importedSource.fields[name])])),
    } : latestSuccessfulJob ? {
      modelId: model.id, label: "이전 성공 입력", score: Number(latestSuccessfulJob.result?.anomaly_score),
      fields: latestSuccessfulJob.spec.features as Record<string, number | null>,
    } : reference && fromReference ? {
      modelId: model.id, label: "학습 초기 입력", score: null,
      fields: Object.fromEntries(model.features.map(name => [name, Number(reference[name])])),
    } : null;
    try {
      const created = await submitJob<Job>("/api/ml/playground/jobs", {
        model_revision_id: model.id,
        features: Object.fromEntries(input.map(item => [item.name, item.value])),
      });
      // 제출이 실패한 경우에는 이전 결과와 비교 문맥을 잃지 않는다.
      setComparison(anchor);
      setLastScore(null);
      setJob(created);
      // 동일 멱등 키 재제출 시 이미 성공한 Job이 응답할 수 있다.
      // 완료 응답을 Polling 전용 경로에만 기대하면 점수가 사라진다.
      if (created.status === "Succeeded") {
        const score = created.result?.anomaly_score;
        if (typeof score === "number" && Number.isFinite(score)) {
          setLastScore(score);
          setLatestSuccessfulJob(created);
        } else setError("점수화가 완료됐지만 결과 점수를 확인할 수 없습니다.");
      }
    } catch (cause) { setError(formatError(cause)); }
    finally { submitting.current = false; setSending(false); }
  }
  async function cancel() {
    if (!job || TERMINAL.has(job.status) || !canCancel) return;
    try {
      setJob(await request<Job>("/api/jobs/" + encodeURIComponent(job.id) + "/cancel",
        { method: "POST" }));
    } catch (cause) { setError(formatError(cause)); }
  }
  const allInputs = useRef<HTMLDetailsElement>(null);
  useEffect(() => { if (initialMode === "empty" && !observationInput && allInputs.current) allInputs.current.open = true; }, []);
  const profileAnchor = importedSource?.fields;
  const profileNames = useMemo(() => profileFeatureNames(model, Object.fromEntries(
    model.features.map(name => {
      const raw = profileAnchor?.[name];
      return [name, raw !== undefined && raw !== null && String(raw).trim() && Number.isFinite(Number(raw)) ? Number(raw) : null];
    }))), [model.id, importedSource?.id]);
  function editFeature(name?: string) {
    setInputSearch(name ?? ""); setInputFilter("all");
    if (allInputs.current) allInputs.current.open = true;
    requestAnimationFrame(() => {
      const target = allInputs.current?.querySelector<HTMLInputElement>(name ? 'input[type="number"]' : 'input[type="search"]');
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: "center", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    });
  }
  const featureInput = (name: string) => <span className="playground-value-control">
    <input type="number" inputMode="decimal"
      step={/^U?Int/.test(featureDtypes[model.features.indexOf(name)] ?? "") ? 1 : "any"}
      value={fields[name] === MISSING ? "" : fields[name] ?? ""} disabled={running || fields[name] === MISSING}
        aria-invalid={!fieldValid(fields[name] ?? "", featureDtypes[model.features.indexOf(name)] ?? "")}
      onChange={event => setFields(current => ({ ...current, [name]: event.target.value }))}
      aria-label={activityFeatureLabel(name) + " 입력값"} />
    <button type="button" className="ghost missing-toggle" disabled={running}
      aria-pressed={fields[name] === MISSING} aria-label={activityFeatureLabel(name) + " 결측값"}
      onClick={() => setFields(current => ({ ...current, [name]: current[name] === MISSING ? "" : MISSING }))}>결측</button>
  </span>;
  const featureField = (name: string) => <label className="model-lab-feature" key={name}>
    <span title={name + " · " + (featureDtypes[model.features.indexOf(name)] ?? "자료형 미확인")}>
      {activityFeatureLabel(name)}</span>
    {featureInput(name)}
    {reference && <small title={reference[name]}>학습 기준값 {formatFeatureValue(name, Number(reference[name]))}
      {(name === "io_bytes_per_sec" || name === "net_bytes_per_sec") && " · 입력 단위 B/s"}</small>}
  </label>;
  return <section className="panel model-lab-playground" tabIndex={-1} aria-label="직접 모델 점수 계산">
    {observationInput && appliedObservation.current !== observationInput.id && running &&
      <p className="hint" role="status">진행 중인 점수 계산이 끝나면 선택한 관측값을 입력에 가져옵니다.</p>}
    {importedSource && <div className="model-lab-observation-source" role="status">
      <strong>{sourceLabel(importedSource)}</strong>
      {onBackToAnalysis && <button type="button" className="secondary"
        onClick={onBackToAnalysis}>원래 분석 →</button>}
    </div>}
    <div className="model-lab-workspace">
      <div className="model-lab-input-pane">
    <div className="playground-input-heading">
      <h4>실험 입력</h4>
      {reference && <button type="button" className="ghost" disabled={running}
        onClick={() => {
          setFields(reference); setImportedSource(null); setImportedAfterJobId(null); setSourceBaselineScore(null);
          setEditBaseline(reference);
          setFromReference(true);
          setInputSearch(""); setInputFilter("all");
        }}>
        학습 기준값 불러오기</button>}
    </div>
    <p className="hint">{importedSource ? "가져온 관측값에서 바꿀 항목을 고르세요."
      : fromReference ? "학습 중앙값으로 만든 합성 입력입니다. 실제 관측값이 아닙니다."
      : "입력 또는 결측값을 명시해 주세요."}</p>
    <div className="playground-input-summary">
      {profileNames.slice(0, 3).map(name => <div key={name}>
        <span>{activityFeatureLabel(name)}{reference && <small>학습 기준 {formatFeatureValue(name, Number(reference[name]))}</small>}</span>
        <strong>{fields[name] === MISSING ? "결측" : fields[name] && Number.isFinite(Number(fields[name])) ? formatFeatureValue(name, Number(fields[name])) : "미입력"}</strong>
        <button type="button" className="ghost" disabled={running} onClick={() => editFeature(name)}>편집</button>
      </div>)}
    </div>
    <details className="playground-all-inputs" ref={allInputs}>
      <summary>전체 입력 편집 · {model.features.length}개 항목</summary>
    <div className="playground-input-tools">
      <label>항목 찾기<input type="search" value={inputSearch} placeholder="입력 항목 이름"
        onChange={event => { setInputSearch(event.target.value); }} /></label>
      <label>표시 항목<select value={inputFilter}
        onChange={event => { setInputFilter(event.target.value); }}>
        <option value="all">전체 {model.features.length}개</option>
        <option value="changed">수정한 항목 {editedNames.length}개</option>
        {invalid.length > 0 && <option value="invalid">입력 확인 {invalid.length}개</option>}
        {inputGroups.map(group => <option key={group.id} value={group.id}>{group.title}</option>)}
      </select></label>
    </div>
    <div className="compact-feature-editor">{searchedNames.map(featureField)}</div>
    {searchedNames.length === 0 && <p className="hint">조건에 맞는 입력 항목이 없습니다.</p>}
    </details>
    {invalid.length > 0 && <p role="alert" className="model-lab-input-error">
      필수 입력값이나 자료형·정수 범위가 맞지 않는 Feature {invalid.length}개가 있습니다.
      {invalid.length <= 3 && " 확인: " + invalid.map(item => activityFeatureLabel(item.name)).join(", ")}
      <button type="button" className="ghost" onClick={() => editFeature(invalid[0].name)}>입력 오류 확인</button>
    </p>}
      </div>
      <aside className="model-lab-results-pane" aria-label="단일 입력 계산과 결과">
    <h4>모델 출력</h4>
    {importedSource?.originalScore != null && (!showCurrentJob || lastScore === null) && <div className="original-score"><span>저장된 이상 점수</span><strong>{formatScore(importedSource.originalScore)}</strong><p>같은 입력을 계산하거나 값을 수정해 비교할 수 있습니다.</p></div>}
    {(sourceBaselineScore === null || running || job?.status === "Failed" || job?.status === "Cancelled") &&
      (!showCurrentJob || job?.status !== "Succeeded" || lastScore === null) && <p className="model-lab-input-state" role="status">{running
      ? job?.cancel_requested ? "취소 요청 처리 중입니다." : "제출한 입력을 모델에서 계산하는 중입니다."
      : importedSource && !newJobAfterImport
        ? "가져온 입력을 계산할 준비가 됐습니다."
        : job?.status === "Succeeded"
          ? "계산이 완료됐지만 점수 확인이 필요합니다."
          : job?.status === "Failed" || job?.status === "Cancelled"
            ? "마지막 실행에서는 점수를 얻지 못했습니다. 현재 입력값을 계산하려면 다시 실행해 주세요."
            : "입력값을 준비한 뒤 점수를 계산하세요."}</p>}

    {error && <p role="alert">{error}</p>}
    <div className="model-lab-playground-actions">
      <button type="button" onClick={() => void execute()}
        disabled={!canRun || running || invalid.length > 0}>
        {running ? "모델 실행 중…" : "이상 점수 계산 →"}
      </button>
      {importedSource && observationEdits.length > 0 && <button type="button" className="secondary"
        onClick={() => setFields({ ...importedSource.fields })} disabled={running}>
        가져온 관측값 복원</button>}
      {job && !TERMINAL.has(job.status) && canCancel &&
        <button type="button" className="secondary" disabled={job.cancel_requested} onClick={() => void cancel()}>취소 요청</button>}
    </div>
    {job && showCurrentJob && job.status === "Failed" && <p role="alert">점수 계산에 실패했습니다 · {job.error ?? job.error_code ?? "실행 오류"}</p>}
    {job && showCurrentJob && job.status === "Cancelled" && <p role="status">점수 계산이 취소됐습니다.</p>}
    {job && showCurrentJob && job.status === "Succeeded" && lastScore !== null &&
      <PlaygroundResult model={model} job={job} comparison={comparison} matchesInput={Boolean(matchesCompletedInput)} onAnalyze={onAnalyze}
        onEdit={editFeature} onRestore={values => {
          setFields(Object.fromEntries(model.features.map(name => [name, fieldText(values[name])])));
          setInputSearch(""); setInputFilter("all");
        }} />}
    {showCurrentJob && job?.status === "Succeeded" && (explanationAvailable
      ? <details className="model-lab-explanation-toggle" onToggle={event => {
          if (event.currentTarget.open) setShapVisited(true);
        }}>
          <summary>모델 점수 설명 · SHAP</summary>
          {shapVisited && <PlaygroundExplanations key={job.id} source={job} canRun={canRun}
            canCancel={canCancel} />}
        </details>
      : null)}
      </aside>
    </div>
  </section>;
}
