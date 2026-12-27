/** 한 모델의 입력을 탐색하고 실제 응답을 비교하는 작업 공간. */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { RotateCcw, ArrowRight, Play, History, Check } from "lucide-react";
import "./model-workbench.css";
import { WorkbenchSelect } from "./WorkbenchSelect";
import { ApiError, formatError, request, submitJob } from "./api";
import { PlaygroundInput } from "./PlaygroundInput";
import { playgroundSummaryNames } from "./playground-presentation";
import { profileFeatureNames } from "./feature-reference";
import { PlaygroundEmptyResult, PlaygroundResult, formatPlaygroundScore } from "./PlaygroundResult";
import type { Job, ModelRevision, Prediction, ServingEndpoint } from "./types";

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
  | { scoringResultId: string; originalScore: number; sourceName?: string; datasetId?: string }
  | { datasetId: string; datasetVersion: string; sourceName: string; originalScore: null }
  | { jobId: string; sourceName: string; originalScore: number; job: Job }
);

const MISSING = "null";
function fieldValue(raw: string | undefined): number | null {
  return raw === MISSING || raw == null || !raw.trim() ? null : Number(raw);
}
export function playgroundFieldValid(raw: string, dtype: string): boolean {
  return raw === MISSING ? playgroundNumberValid("0", dtype) : playgroundNumberValid(raw, dtype);
}
function fieldText(value: unknown): string {
  return value === null ? MISSING : typeof value === "number" && Number.isFinite(value) ? String(value) : "";
}
function sourceLabel(source: ObservationExperiment) {
  return "scoringResultId" in source ? `${source.sourceName ?? "분석 결과"} · 행 #${source.rowIndex}`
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
    if (!playgroundFieldValid(raw, dtype)) invalid.push(name);
    else fields[name] = raw;
  });
  return { fields: invalid.length ? null : fields, invalid };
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

export type PlaygroundRun = {
  modelRevisionId: string;
  features: Record<string, number | null>;
  score: number;
};
export type Experiment = PlaygroundRun & {
  id: string;
  label: string;
  job?: Job;
  origin?: ObservationExperiment | null;
  inputLabel?: string;
};

const asFields = (values: Record<string, number | null>) =>
  Object.fromEntries(Object.entries(values).map(([name, value]) => [name, fieldText(value)]));
const asValues = (fields: Record<string, string>) =>
  Object.fromEntries(Object.entries(fields).map(([name, value]) => [name, fieldValue(value)]));
type Purpose = "run" | "live" | "save" | "explain";
type SourceKind = "observation" | "reference" | "manual";

export function ModelLabPlayground({ model, canRun, canCancel, canInfer, endpoint, onRecheckEndpoint,
  selection, sourcePicker, onBackToAnalysis, onLatestRun, onAnalyze, onBusyChange, topicId }: {
  model: ModelRevision; canRun: boolean; canCancel: boolean; canInfer: boolean;
  endpoint: ServingEndpoint | null; onRecheckEndpoint: () => void;
  selection: { id: string; input?: ObservationExperiment | null; mode: "empty" | "reference" };
  sourcePicker: (busy: boolean, inputLabel: string, sourceKind: SourceKind) => ReactNode;
  onBackToAnalysis: (id: string) => void;
  onLatestRun: (run: PlaygroundRun | null) => void;
  onAnalyze: (datasetId?: string) => void;
  onBusyChange: (busy: boolean) => void;
  topicId?: string;
}) {
  const reference = exampleValues(model);
  const dtypes = model.runtime.feature_dtypes as string[];
  const defaultFields = () => selection.input?.fields ??
    (selection.mode === "reference" ? reference : null) ??
    Object.fromEntries(model.features.map(name => [name, ""]));
  const suggestedInterests=playgroundSummaryNames(model,topicId);
  const [interests,setInterests]=useState(suggestedInterests);
  const [profileFocus,setProfileFocus]=useState<string>();
  useEffect(()=>{setInterests(suggestedInterests);setProfileFocus(undefined);},[model.id,topicId]);
  const [fields, setFields] = useState(defaultFields);
  const [baseline, setBaseline] = useState(defaultFields);
  const [inputName, setInputName] = useState("");
  const [origin, setOrigin] = useState<ObservationExperiment | null>(selection.input ?? null);
  const [focusFeature, setFocusFeature] = useState<{name?: string; sequence: number}>();
  const [restoreSequence, setRestoreSequence] = useState(0);
  const outputRef = useRef<HTMLElement>(null);
  const [experiments, setExperiments] = useState<Experiment[]>([]);
  const [currentId, setCurrentId] = useState("");
  // undefined: 첫 결과를 기준으로 설정. null: 사용자가 비교를 해제함.
  const [referenceId, setReferenceId] = useState<string | null>();
  const [liveEnabled, setLiveEnabled] = useState(false);
  const [busy, setBusy] = useState<Purpose | null>(null);
  const [pendingJob, setPendingJob] = useState<Job | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [explainId, setExplainId] = useState("");
  const [cancelBusy, setCancelBusy] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const nextRun = useRef(0);
  const current = experiments.find(item => item.id === currentId);
  const referenceRun = experiments.find(item => item.id === referenceId);
  const comparison = referenceRun?.id !== currentId ? referenceRun : undefined;
  const source = selection.input;
  const label = source ? sourceLabel(source) : selection.mode === "reference" && reference ? "학습 중앙값" : "직접 입력";

  // 입력 원본과 편집값, 모델 응답 스냅샷은 독립적이다. 출처를 바꿔도 비교 기록은 남는다.
  useEffect(() => {
    const initial = defaultFields();
    controller.current?.abort(); controller.current = null;
    setBusy(null); setPendingJob(null);
    setFields(initial); setBaseline(initial); setInputName(label); setOrigin(source ?? null);
    setFocusFeature(undefined); setError(""); setNotice(""); setExplainId("");
    // 새 입력값이 정해진 뒤 숫자 칸을 다시 만들어 표시 단위를 그 값에 맞춘다.
    setRestoreSequence(value => value + 1);
    const saved = source?.originalScore != null ? {
      id: "source:" + source.id, label,
      modelRevisionId: model.id, features: asValues(source.fields), score: source.originalScore,
      job: "job" in source ? source.job : undefined, origin: source, inputLabel: label,
    } satisfies Experiment : undefined;
    // 동일 출처·동일 입력으로 실제 계산했던 결과를 다시 사용한다. 집계 점수를 기준값으로 대체하지 않는다.
    const existing = experiments.find(item => (
      saved && (item.id === saved.id || (saved.job && item.job?.id === saved.job.id))
    ) || ((source ? item.origin?.id === source.id : !item.origin && selection.mode === "reference")
      && playgroundInputMatchesResult(initial, item.features, model.features)));
    const entry = existing ?? saved;
    if (entry) {
      if (!existing) setExperiments(previous => [...previous.filter(item => item.id !== entry.id && (!entry.job || item.job?.id !== entry.job.id)), entry]);
      setReferenceId(previous => previous === undefined ? entry.id : previous);
      setCurrentId(entry.id);
    } else setCurrentId("");
    // selection.id는 동일 모델에서 명시적으로 다른 입력을 선택했을 때만 바뀐다.
  }, [selection.id]);
  useEffect(() => { onLatestRun(current ?? null); }, [current]);
  useEffect(() => { onBusyChange(busy !== null); return () => onBusyChange(false); }, [busy, onBusyChange]);
  useEffect(() => () => controller.current?.abort(), []);

  const invalid = model.features.filter((name, index) => !playgroundFieldValid(fields[name] ?? "", dtypes[index] ?? ""));
  const changed = playgroundChangedFeatures(fields, baseline, model.features);
  const fast = Boolean(canInfer && endpoint?.ready && endpoint.active_model_revision_id === model.id);
  const explanationAvailable = model.explanation_methods.includes("permutation_shap_median_v1");
  const editing = current && !playgroundInputMatchesResult(fields, current.features, model.features);
  const referenceInput = !origin && !!reference && playgroundChangedFeatures(baseline, reference, model.features).length === 0;
  const sourceKind: SourceKind = origin ? "observation" : referenceInput ? "reference" : "manual";
  const draftFeatures = Object.fromEntries(model.features.map(name => [name,
    invalid.includes(name) ? undefined : fieldValue(fields[name])]));
  const draftChanges = current ? playgroundChangedFeatures(fields,asFields(current.features),model.features) : changed;
  // 축 순서는 그대로 두고, 사용자가 특성을 고르기 전에는 학습 기준과 차이나는 관심 특성으로 상세를 시작한다.
  const rankedInterests=profileFeatureNames(model,Object.fromEntries(model.features.map(name=>[name,draftFeatures[name]??null])),model.features.length);
  const activeInterest=profileFocus&&interests.includes(profileFocus)?profileFocus:rankedInterests.find(name=>interests.includes(name));
  const runDisabled = !!busy || invalid.length > 0 || !canRun || Boolean(current && !editing);
  const calculating = busy === "run" || busy === "live";

  // 사용자가 선택한 경우에만 준비된 온라인 추론으로 편집 결과를 갱신한다.
  // 작업 제출은 자동 계산의 대체 경로가 아니다.
  useEffect(() => {
    if (!fast && liveEnabled) setLiveEnabled(false);
    if (!liveEnabled || !fast || !canRun || busy || invalid.length || (current && !editing)) return;
    const timeout = window.setTimeout(() => void execute("live"), 450);
    return () => window.clearTimeout(timeout);
  }, [liveEnabled, fast, canRun, busy, invalid.length, fields, currentId, selection.id]);

  function record(entry: Experiment) {
    setExperiments(previous => [...previous.filter(item => item.id !== entry.id), entry]);
    setReferenceId(previous => previous === undefined ? entry.id : previous);
    setCurrentId(entry.id);
    setExplainId("");
  }

  async function worker(features: PlaygroundRun["features"], signal: AbortSignal) {
    let job = await submitJob<Job>("/api/ml/playground/jobs", { model_revision_id: model.id, features });
    if (signal.aborted) throw new Error("작업을 떠났습니다.");
    setPendingJob(job);
    let failures = 0;
    while (!TERMINAL.has(job.status)) {
      await new Promise(resolve => setTimeout(resolve, 700));
      if (signal.aborted) throw new Error("작업을 떠났습니다.");
      try {
        job = await request<Job>("/api/jobs/" + encodeURIComponent(job.id), { signal });
      } catch (cause) {
        if (signal.aborted) throw cause;
        if (++failures >= 3) throw new Error("연결이 끊겼습니다. 제출한 계산은 작업 이력에서 다시 확인할 수 있습니다.");
        setNotice("작업 상태를 다시 확인하고 있습니다.");
        continue;
      }
      failures = 0; setPendingJob(job); setNotice("");
    }
    if (job.status === "Cancelled") throw new Error("계산이 취소되었습니다.");
    const score = job.result?.anomaly_score;
    if (job.status !== "Succeeded") throw new Error(job.error ?? "모델 계산에 실패했습니다.");
    if (typeof score !== "number" || !Number.isFinite(score) || job.spec.model_revision_id !== model.id)
      throw new Error("이 모델의 출력값을 받지 못했습니다.");
    return { job, score };
  }

  async function execute(purpose: Purpose = "run") {
    const inference = purpose === "run" || purpose === "live";
    if (controller.current || !canRun || (inference && (invalid.length || (current && !editing))) ||
        (!inference && !current) || (purpose === "live" && !fast)) return;
    const target = inference ? undefined : current;
    const features = target?.features ?? asValues(fields);
    const abort = new AbortController();
    controller.current = abort;
    setBusy(purpose); setError(""); setNotice("");
    try {
      let score: number | undefined, job: Job | undefined;
      if (inference && fast && endpoint) {
        try {
          const result = await request<Prediction>(
            "/api/serving/endpoints/" + encodeURIComponent(endpoint.id) + "/predict", {
              method:"POST", headers:{"Content-Type":"application/json"}, signal:abort.signal,
              body:JSON.stringify({ expected_model_revision_id:model.id, inputs:[features] }),
            });
          if (result.model_revision_id !== model.id || !Number.isFinite(result.outputs[0]?.anomaly_score))
            throw new Error("선택한 모델의 출력값을 받지 못했습니다.");
          score = result.outputs[0].anomaly_score;
        } catch (cause) {
          if (!(cause instanceof ApiError) || !["SOS-SERVING-NOT-READY", "SOS-SERVING-UNAVAILABLE"].includes(cause.code ?? "")) throw cause;
          if (!abort.signal.aborted) onRecheckEndpoint();
          if (purpose === "live") throw cause;
          if (!abort.signal.aborted) setNotice("모델 작업으로 이어서 계산합니다.");
        }
      }
      if (abort.signal.aborted) return;
      if (purpose === "live" && score === undefined) throw new Error("온라인 추론 준비 필요");
      if (target?.job) {
        job = target.job; score = target.score;
      } else if (score === undefined) {
        ({ job, score } = await worker(features, abort.signal));
      }
      if (abort.signal.aborted) return;
      if (target) {
        // 저장한 실제 Job의 결과를 별도 스냅샷으로 쓰되, 원래 추론 결과는 덮어쓰지 않는다.
        const entry: Experiment = { ...target, score: score!, job };
        if (score !== target.score) {
          entry.id = "run:" + ++nextRun.current;
          entry.label = "저장한 실험 " + nextRun.current;
          record(entry);
        } else setExperiments(previous => previous.map(item => item.id === target.id ? entry : item));
        if (purpose === "explain") setExplainId(entry.id);
        else setNotice("실험이 저장되었습니다.");
      } else {
        const sequence = ++nextRun.current;
        record({ id: "run:" + sequence, label: "실험 " + sequence, modelRevisionId: model.id,
          features, score: score!, job, origin, inputLabel: inputName + (changed.length ? " · " + changed.length + "개 수정" : "") });
      }
    } catch (cause) {
      if (!abort.signal.aborted) {
        if (purpose === "live") { setLiveEnabled(false); setNotice("즉시 계산 중단 · 수동 계산 가능"); }
        setError(formatError(cause));
      }
    } finally {
      if (!abort.signal.aborted) { setBusy(null); setPendingJob(null); }
      if (controller.current === abort) controller.current = null;
    }
  }

  async function cancel() {
    if (!pendingJob || cancelBusy) return;
    setCancelBusy(true);
    try {
      setPendingJob(await request<Job>("/api/jobs/" + encodeURIComponent(pendingJob.id) + "/cancel", { method: "POST" }));
      setNotice("계산 취소를 요청했습니다.");
    } catch (cause) { setError(formatError(cause)); }
    finally { setCancelBusy(false); }
  }

  function editFeature(name?: string) {
    setFocusFeature(previous => ({name, sequence: (previous?.sequence ?? 0) + 1}));
  }
  function restore(run: Experiment) {
    setFields(asFields(run.features)); setBaseline(asFields(run.features)); setInputName(run.inputLabel ?? run.label); setOrigin(run.origin ?? null);
    setCurrentId(run.id); setExplainId(""); setNotice(""); setError("");
    setFocusFeature(undefined); setRestoreSequence(value => value + 1);
  }
  function setValue(name: string, value: string) {
    if(interests.includes(name))setProfileFocus(name);
    setFields(previous => ({ ...previous, [name]: value }));
  }
  function showOutput() {
    outputRef.current?.focus({preventScroll:true});
    outputRef.current?.scrollIntoView({block:"start",behavior:window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth"});
  }
  const compareControl = (experiments.length > 1 || (!current && referenceRun) || (referenceId === null && current)) ? <div className="pg-compare">
    <div className="pg-compare-select"><span>비교 기준</span><WorkbenchSelect label="비교 기준" value={referenceRun?.id ?? ""}
      onChange={value=>setReferenceId(value || null)} disabled={!!busy} options={[
        {value:"",label:"비교 없음"},
        ...experiments.slice().reverse().map(item =>
          ({value:item.id,label:(item.id===currentId?"현재 결과":item.label) + " · " + formatPlaygroundScore(item.score)})),
      ]}/></div>
    {comparison && <button type="button" className="ghost" disabled={!!busy} onClick={()=>restore(comparison)}>기준 입력 복원</button>}
  </div> : undefined;

  const outputActions = <div className="pg-actions">
    {busy && <span role="status" className="chip">{calculating ? "계산 중" : "저장 중"}</span>}
    <button type="button" className="ghost pg-analysis-link" disabled={!!busy} onClick={() => {
      const resultOrigin = current?.origin ?? origin;
      onAnalyze(resultOrigin && "datasetId" in resultOrigin ? resultOrigin.datasetId : undefined);
    }}>데이터 분석 <ArrowRight size={14} aria-hidden="true"/></button>
  </div>;
  return <section className="pg-workbench" aria-label="모델 Playground">
    <div className="pg-compact-summary">
      <button type="button" className="ghost pg-output-jump" aria-label="모델 출력으로 이동" onClick={showOutput}>{editing ? "이전 점수" : "이상 점수"} <strong>{current ? formatPlaygroundScore(current.score) : "—"}</strong><ArrowRight size={14} aria-hidden="true"/></button>
      <button type="button" disabled={runDisabled} onClick={()=>void execute()}><Play size={14} aria-hidden="true" /> {calculating ? "계산 중" : current && !editing ? "계산 완료" : "계산"}</button>
    </div>
    <div className="model-lab-workspace">
      <section className="pg-input model-lab-input-pane" aria-label="모델 입력">
        <div className="pg-pane-heading"><div><h2>입력</h2><small>{model.features.length}개 특성</small></div>
          <div className="pg-actions pg-run-actions">
            <button type="button" className="secondary" onClick={() => setFields({ ...baseline })} disabled={!changed.length}><RotateCcw size={14} aria-hidden="true" /> 복원</button>
            <button type="button" className="pg-run-button" disabled={runDisabled} onClick={()=>void execute()}><Play size={14} aria-hidden="true" /> {calculating ? "계산 중" : current && !editing ? "계산 완료" : "점수 계산"}</button>
          </div>
        </div>
        {fast && <label className="pg-live-mode"><input type="checkbox" checked={liveEnabled}
          onChange={event=>setLiveEnabled(event.target.checked)}/> 즉시 계산</label>}
        <PlaygroundInput model={model} topicId={topicId} fields={fields} baseline={baseline}
          changed={changed} invalid={invalid} reference={reference}
          pins={interests} setPins={setInterests} suggested={suggestedInterests} activeInterest={activeInterest}
          sourceKind={sourceKind}
          sourceLabel={inputName || label}
          sourceControl={sourcePicker(busy !== null, inputName || label, sourceKind)}
          sourceActions={origin && "scoringResultId" in origin ? <button type="button" className="ghost pg-origin-link"
            disabled={!!busy} onClick={() => onBackToAnalysis(origin.scoringResultId)}>원본 분석 <ArrowRight size={14} aria-hidden="true"/></button> : undefined}
          onChange={setValue} onReplaceFields={setFields}
          focusFeature={focusFeature} selectionKey={selection.id + ":" + restoreSequence} />
      </section>
      <section className="pg-output model-lab-results-pane" ref={outputRef} tabIndex={-1} aria-label="모델 출력">
        {current ? <PlaygroundResult model={model} run={current} comparison={comparison} editing={Boolean(editing)}
          onEdit={editFeature} compareControl={compareControl} actions={outputActions}
          draftFeatures={draftFeatures} draftChanges={draftChanges}
          interests={interests} activeInterest={activeInterest} onInterestFocus={setProfileFocus}
          explanationSource={current.job && explainId === current.id ? current.job : undefined}
          canRun={canRun} canCancel={canCancel} explainDisabled={!!busy || Boolean(editing)}
          onExplain={explanationAvailable ? () => current.job ? setExplainId(current.id) : void execute("explain") : undefined} /> :
          <PlaygroundEmptyResult model={model} busy={calculating} actions={outputActions}
            draftFeatures={draftFeatures} draftChanges={draftChanges} interests={interests} activeInterest={activeInterest} onInterestFocus={setProfileFocus} onEdit={editFeature} comparison={comparison} compareControl={compareControl}/>}
        {current && <div className="pg-actions pg-result-actions">
          {!current.job && <button type="button" className="secondary" disabled={!!busy} title="실험 입력 및 결과 저장" onClick={() => void execute("save")}>실험 저장</button>}
          {current.job && <span className="muted pg-saved"><Check size={14} aria-hidden="true" /> 저장됨</span>}
        </div>}
        {pendingJob && canCancel && !TERMINAL.has(pendingJob.status) && <button type="button" className="ghost" disabled={cancelBusy || pendingJob.cancel_requested}
          onClick={() => void cancel()}>계산 취소</button>}
        {notice && <p role="status" className="hint">{notice}</p>}
        {error && <p role="alert" className="pg-error">{error}</p>}
        {experiments.length > 0 && <details className="pg-session">
          <summary><History size={14} aria-hidden="true" /> 이 세션의 실험 · {experiments.length}건</summary>
          <div className="pg-session-list">{[...experiments].reverse().map(item =>
            <button key={item.id} type="button" className="source-row" disabled={!!busy}
              aria-pressed={currentId === item.id} onClick={() => restore(item)}>
              <span>{item.label}<small>{item.inputLabel ? item.inputLabel + " · " : ""}{item.job ? "저장됨" : item.id.startsWith("source:") ? "가져온 결과" : "세션 실험"}</small></span>
              <strong>{formatPlaygroundScore(item.score)}</strong><ArrowRight size={14} aria-hidden="true" />
            </button>)}</div>
        </details>}
      </section>
    </div>
  </section>;
}
