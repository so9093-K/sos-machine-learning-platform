import { activityFeatureLabel, groupFeatures, featureUnit } from "./feature-presentation";
/** 한 모델의 입력을 탐색하고 실제 응답을 비교하는 작업 공간. */
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, RotateCcw, SlidersHorizontal, ArrowRight, Search, Play, History, Check, X } from "lucide-react";
import "./model-workbench.css";
import { WorkbenchSelect } from "./WorkbenchSelect";
import { profileFeatureNames, trainingFeatureRanges } from "./FeatureProfile";
import { ApiError, formatError, jsonPost, request, submitJob } from "./api";
import { ScoreDistribution } from "./ScoreDistribution";
import { modelTrainingHistogram } from "./score-distribution";
import { FeatureReferenceControl } from "./FeatureControl";
import { PlaygroundResult, formatPlaygroundScore } from "./PlaygroundResult";
import { PlaygroundExplanations } from "./PlaygroundExplanations";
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
function fieldValid(raw: string, dtype: string): boolean {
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
    if (!fieldValid(raw, dtype)) invalid.push(name);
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
type Purpose = "run" | "save" | "explain";

export function ModelLabPlayground({ model, canRun, canCancel, canInfer, endpoint, onRecheckEndpoint,
  selection, sourcePicker, onBackToAnalysis, onLatestRun, onAnalyze, onBusyChange, topicId }: {
  model: ModelRevision; canRun: boolean; canCancel: boolean; canInfer: boolean;
  endpoint: ServingEndpoint | null; onRecheckEndpoint: () => void;
  selection: { id: string; input?: ObservationExperiment | null; mode: "empty" | "reference" };
  sourcePicker: (busy: boolean, inputLabel: string) => ReactNode;
  onBackToAnalysis: (id: string) => void;
  onLatestRun: (run: PlaygroundRun | null) => void;
  onAnalyze: (datasetId?: string) => void;
  onBusyChange: (busy: boolean) => void;
  topicId?: string;
}) {
  const reference = exampleValues(model);
  const ranges = trainingFeatureRanges(model);
  const dtypes = model.runtime.feature_dtypes as string[];
  const defaultFields = () => selection.input?.fields ??
    (selection.mode === "reference" ? reference : null) ??
    Object.fromEntries(model.features.map(name => [name, ""]));
  const [fields, setFields] = useState(defaultFields);
  const [baseline, setBaseline] = useState(defaultFields);
  const [inputName, setInputName] = useState("");
  const [origin, setOrigin] = useState<ObservationExperiment | null>(selection.input ?? null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("overview");
  const [expandedFeature, setExpandedFeature] = useState("");
  const [experiments, setExperiments] = useState<Experiment[]>([]);
  const [currentId, setCurrentId] = useState("");
  const [compareId, setCompareId] = useState("");
  const [busy, setBusy] = useState<Purpose | null>(null);
  const [pendingJob, setPendingJob] = useState<Job | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [explainId, setExplainId] = useState("");
  const [cancelBusy, setCancelBusy] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const nextRun = useRef(0);
  const current = experiments.find(item => item.id === currentId);
  const comparison = experiments.find(item => item.id === compareId && item.id !== currentId);
  const source = selection.input;
  const label = source ? sourceLabel(source) : selection.mode === "reference" && reference ? "학습 중앙값" : "직접 입력";

  // 입력 원본과 편집값, 모델 응답 스냅샷은 독립적이다. 출처를 바꿔도 비교 기록은 남는다.
  useEffect(() => {
    const initial = defaultFields();
    controller.current?.abort(); controller.current = null;
    setBusy(null); setPendingJob(null);
    setFields(initial); setBaseline(initial); setInputName(label); setOrigin(source ?? null);
    setSearch(""); setFilter(!source && (selection.mode === "empty" || !reference) ? "all" : "overview");
    setExpandedFeature(""); setError(""); setNotice(""); setExplainId("");
    if (source?.originalScore != null) {
      const entry: Experiment = { id: "source:" + source.id, label,
        modelRevisionId: model.id, features: asValues(source.fields), score: source.originalScore,
        job: "job" in source ? source.job : undefined, origin: source, inputLabel: label };
      const existing = experiments.find(item => item.id === entry.id || (entry.job && item.job?.id === entry.job.id));
      if (existing) {
        if (currentId !== existing.id) setCompareId(currentId || compareId);
        setCurrentId(existing.id);
      } else {
        setExperiments(previous => [...previous.filter(item => item.id !== entry.id && (!entry.job || item.job?.id !== entry.job.id)), entry]);
        setCompareId(currentId || compareId); setCurrentId(entry.id);
      }
    } else {
      setCompareId(currentId); setCurrentId("");
    }
    // selection.id는 동일 모델에서 명시적으로 다른 입력을 선택했을 때만 바뀐다.
  }, [selection.id]);
  useEffect(() => { onLatestRun(current ?? null); }, [current]);
  useEffect(() => { onBusyChange(busy !== null); return () => onBusyChange(false); }, [busy, onBusyChange]);
  useEffect(() => () => controller.current?.abort(), []);

  const invalid = model.features.filter((name, index) => !fieldValid(fields[name] ?? "", dtypes[index] ?? ""));
  const changed = playgroundChangedFeatures(fields, baseline, model.features);
  const groups = groupFeatures(asValues(fields), topicId);
  const ranked = profileFeatureNames(model, asValues(baseline), model.features.length);
  const representative = (entries: typeof groups[number]["entries"]) =>
    entries.find(([name]) => ranges?.[name] && ranges[name].p90 > ranges[name].p10)?.[0] ?? entries[0]?.[0];
  // 대표 목록의 순서는 원본에 고정한다. 값을 수정해도 편집 중인 행이 사라지지 않는다.
  const overview = origin ? ranked.slice(0, 6)
    : [...new Set([...groups.map(item => representative(item.entries)).filter((name): name is string => !!name), ...ranked])].slice(0, 6);
  const term = search.trim().toLocaleLowerCase();
  const activeFilter = term && filter === "overview" ? "all" : filter;
  const shown = (activeFilter === "overview" ? overview : model.features).filter(name =>
    [name, activityFeatureLabel(name)].some(value => value.toLocaleLowerCase().includes(term)) &&
    (activeFilter === "overview" || activeFilter === "all" || (activeFilter === "changed" && changed.includes(name)) ||
      (activeFilter === "invalid" && invalid.includes(name)) ||
      groups.find(item => item.id === activeFilter)?.entries.some(([entry]) => entry === name)));
  const group = groups.find(item => item.id === activeFilter);
  const fast = canInfer && endpoint?.ready && endpoint.active_model_revision_id === model.id;
  const explanationAvailable = model.explanation_methods.includes("permutation_shap_median_v1");
  const editing = current && !playgroundInputMatchesResult(fields, current.features, model.features);
  const initialHistogram = !current ? modelTrainingHistogram(model) : null;
  const referenceInput = !origin && inputName === "학습 중앙값";
  const runDisabled = !!busy || invalid.length > 0 || !canRun;

  function record(entry: Experiment) {
    setExperiments(previous => [...previous.filter(item => item.id !== entry.id), entry]);
    setCompareId(compareId && compareId !== currentId ? compareId : currentId || compareId);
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
    if (controller.current || !canRun || (purpose === "run" && invalid.length) ||
        (purpose !== "run" && !current)) return;
    const target = purpose === "run" ? undefined : current;
    const features = target?.features ?? asValues(fields);
    const abort = new AbortController();
    controller.current = abort;
    setBusy(purpose); setError(""); setNotice("");
    try {
      let score: number | undefined, job: Job | undefined;
      if (purpose === "run" && fast && endpoint) {
        try {
          const result = await jsonPost<Prediction>(
            "/api/serving/endpoints/" + encodeURIComponent(endpoint.id) + "/predict",
            { expected_model_revision_id: model.id, inputs: [features] });
          if (result.model_revision_id !== model.id || !Number.isFinite(result.outputs[0]?.anomaly_score))
            throw new Error("선택한 모델의 출력값을 받지 못했습니다.");
          score = result.outputs[0].anomaly_score;
        } catch (cause) {
          if (!(cause instanceof ApiError) || !["SOS-SERVING-NOT-READY", "SOS-SERVING-UNAVAILABLE"].includes(cause.code ?? "")) throw cause;
          if (!abort.signal.aborted) { onRecheckEndpoint(); setNotice("모델 작업으로 이어서 계산합니다."); }
        }
      }
      if (abort.signal.aborted) return;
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
      if (!abort.signal.aborted) setError(formatError(cause));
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
    setSearch(name ?? ""); setFilter("all");
    setExpandedFeature(name ?? "");
    requestAnimationFrame(() => {
      (name ? document.getElementById("pg-all-" + encodeURIComponent(name)) ?? document.getElementById("pg-all-" + encodeURIComponent(name) + "-expand") : document.getElementById("pg-feature-search"))?.focus();
    });
  }
  function restore(run: Experiment) {
    setFields(asFields(run.features)); setBaseline(asFields(run.features)); setInputName(run.inputLabel ?? run.label); setOrigin(run.origin ?? null);
    setCompareId(currentId); setCurrentId(run.id); setExplainId(""); setNotice(""); setError("");
    setSearch(""); setFilter("overview"); setExpandedFeature("");
  }
  function setValue(name: string, value: string) {
    setFields(previous => ({ ...previous, [name]: value }));
  }
  function featureField(name: string) {
    const dtype = dtypes[model.features.indexOf(name)] ?? "";
    const fieldId = "pg-all-" + encodeURIComponent(name);
    const value = fields[name] ?? "";
    const original = baseline[name] ?? "";
    const modified = changed.includes(name);
    const valid = fieldValid(value, dtype);
    const expanded = expandedFeature === name;
    const unit = featureUnit(name);
    return <Fragment key={name}>
      <tr className={modified ? "is-changed" : ""} data-expanded={expanded || undefined}>
        <th scope="row">
          <button type="button" id={fieldId + "-expand"} className="ghost pg-feature-label" aria-expanded={expanded}
            aria-controls={expanded ? fieldId + "-reference" : undefined}
            onClick={() => setExpandedFeature(expanded ? "" : name)}>
            <ChevronDown size={13} aria-hidden="true" className={expanded ? "" : "closed"} />
            <span><strong>{activityFeatureLabel(name)}</strong><small>{unit || dtype}{modified ? " · 변경" : ""}</small></span>
          </button>
        </th>
        <td className="pg-original" title={original === MISSING ? "결측값" : original}>
          {original === MISSING ? "결측" : original || "—"}
        </td>
        <td className="pg-value-cell">
          {value === MISSING ? <span className="pg-missing-value">결측값</span>
            : <input id={fieldId} type="number" step={/^U?Int/.test(dtype) ? 1 : "any"} inputMode="decimal"
                aria-label={activityFeatureLabel(name) + " 현재 입력" + (unit ? " (" + unit + ")" : "")}
                aria-invalid={!valid} value={value} onChange={event => setValue(name, event.target.value)} />}
        </td>
        <td className="pg-row-actions">
          <button type="button" className="ghost pg-null-toggle" aria-pressed={value === MISSING}
            aria-label={activityFeatureLabel(name) + " 결측값"} title="결측값"
            onClick={() => setValue(name, value === MISSING ? (original !== MISSING && original !== "" ? original : reference?.[name] ?? "") : MISSING)}>결측</button>
          <button type="button" className="ghost pg-row-reset" disabled={!modified}
            aria-label={activityFeatureLabel(name) + " 원본값 복원"} title="원본값 복원" onClick={() => setValue(name, original)}>
            <RotateCcw size={14} aria-hidden="true" />
          </button>
        </td>
      </tr>
      {expanded && <tr id={fieldId + "-reference"} className="pg-reference-row">
        <td colSpan={4}><div className="pg-reference-raw"><span>원본값 <strong>{original === MISSING ? "결측" : original || "—"}</strong></span><span>현재 입력 <strong>{value === MISSING ? "결측" : value || "—"}</strong></span></div><FeatureReferenceControl name={name} value={value} dtype={dtype}
          range={ranges?.[name]} reference={reference?.[name]} onChange={newValue => setValue(name, newValue)} /></td>
      </tr>}
    </Fragment>;
  }

  return <section className="pg-workbench" aria-label="모델 Playground">
    <div className="pg-compact-summary">
      <span>{editing ? "이전 점수" : "이상 점수"} <strong>{current ? formatPlaygroundScore(current.score) : "—"}</strong></span>
      <button type="submit" form="pg-input-form" disabled={runDisabled}><Play size={14} aria-hidden="true" /> {busy === "run" ? "계산 중" : "계산"}</button>
    </div>
    <div className="model-lab-workspace">
      <form id="pg-input-form" className="pg-input model-lab-input-pane" onSubmit={event => { event.preventDefault(); void execute(); }}>
        <div className="pg-pane-heading"><div><h2>관측 입력</h2><small>{model.features.length}개 특성 · 단일 관측</small></div>
          <div className="pg-actions pg-run-actions">
            <button type="button" className="secondary" onClick={() => setFields({ ...baseline })} disabled={!changed.length}><RotateCcw size={14} aria-hidden="true" /> 복원</button>
            <button type="submit" disabled={runDisabled}><Play size={14} aria-hidden="true" /> {busy === "run" ? "계산 중" : "점수 계산"}</button>
          </div>
        </div>
        <div className="pg-source-label">
          <span>입력 출처</span>
          {sourcePicker(busy !== null, inputName || label)}
          {origin && "scoringResultId" in origin && <button type="button" className="ghost pg-origin-link"
            onClick={() => onBackToAnalysis(origin.scoringResultId)}>원본 분석 <ArrowRight size={14} aria-hidden="true" /></button>}
        </div>
        {referenceInput && <p className="pg-input-hint">학습 중앙값 기준 · 값 편집 또는 관측값 선택</p>}
        <div className="pg-feature-toolbar">
          <div className="pg-filter-tabs segmented-control" role="group" aria-label="특성 표시 범위">
            <button type="button" className="ghost" aria-pressed={activeFilter === "overview"}
              onClick={() => { setFilter("overview"); setSearch(""); }}>주요 특성</button>
            <button type="button" className="ghost" aria-pressed={activeFilter === "all"}
              onClick={() => { setFilter("all"); setSearch(""); }}>전체 {model.features.length}</button>
            <button type="button" className="ghost" aria-pressed={activeFilter === "changed"}
              onClick={() => { setFilter("changed"); setSearch(""); }}>변경 {changed.length}</button>
          </div>
          <div className="pg-feature-group"><SlidersHorizontal size={14} aria-hidden="true" />
            <WorkbenchSelect label="특성 그룹" value={group?.id ?? (activeFilter === "invalid" ? "invalid" : "")}
              onChange={value => { setFilter(value || "all"); setSearch(""); }} options={[
                { value: "", label: "그룹 선택" },
                ...groups.map(item => ({ value: item.id, label: item.title + " · " + item.entries.length })),
                { value: "invalid", label: "입력 오류 · " + invalid.length },
              ]} />
          </div>
        </div>
        <label className="pg-feature-search"><Search size={15} aria-hidden="true" />
          <input id="pg-feature-search" type="search" aria-label="특성 이름으로 검색" placeholder="특성 이름으로 검색" value={search}
            onChange={event => setSearch(event.target.value)} />
          {search && <button type="button" className="ghost" aria-label="검색 지우기" onClick={() => setSearch("")}><X size={14} /></button>}
        </label>
        {group && <p className="pg-group-description">{group.description}</p>}
        <section className="pg-editor" aria-label="특성 편집">
          <div className="pg-feature-table-wrap">
            <table className="pg-feature-table">
              <colgroup><col className="pg-label-col" /><col className="pg-original-col" /><col className="pg-value-col" /><col className="pg-actions-col" /></colgroup>
              <thead><tr><th scope="col">특성 / 단위</th><th scope="col">원본값</th><th scope="col">현재 입력</th><th scope="col"><span className="sr-only">편집 작업</span></th></tr></thead>
              <tbody>{shown.map(featureField)}</tbody>
            </table>
          </div>
          {!shown.length && <div className="pg-editor-empty">{activeFilter === "changed" && !changed.length ? "수정한 특성이 없습니다." : "해당하는 특성이 없습니다."}</div>}
          <div className="pg-editor-foot"><span>{shown.length} / {model.features.length}개 · 행 선택 시 학습 참고값</span>
            {activeFilter === "overview" && <button type="button" className="ghost" onClick={() => setFilter("all")}>전체 특성 보기 <ArrowRight size={14} aria-hidden="true" /></button>}
          </div>
        </section>
        {invalid.length > 0 && <button type="button" className="secondary" onClick={() => { setSearch(""); setFilter("invalid"); }}>입력 오류 {invalid.length}개 확인</button>}
        <div className="pg-input-status"><span>{changed.length ? `변경 ${changed.length}개` : "원본값과 동일"}</span><span>{fast ? "온라인 추론 · 선택 저장" : "작업 계산 · 자동 기록"}</span></div>
      </form>
      <section className="pg-output model-lab-results-pane" aria-label="모델 출력">
        <div className="pg-pane-heading"><div><h2>실험 결과</h2><small>동일 모델 판본에서 비교</small></div>
          <div className="pg-actions">
            {busy && <span role="status" className="chip">{busy === "run" ? "계산 중" : "저장 중"}</span>}
            <button type="button" className="ghost pg-analysis-link" disabled={!!busy} onClick={() => onAnalyze(origin && "datasetId" in origin ? origin.datasetId : undefined)}>데이터 분석 <ArrowRight size={14} aria-hidden="true" /></button>
          </div>
        </div>
        {experiments.length > 1 && <div className="pg-compare">
          <div className="pg-compare-select"><span>비교 기준 A</span><WorkbenchSelect label="비교 기준 A" value={comparison?.id ?? ""}
            onChange={setCompareId} options={[
              { value: "", label: "비교하지 않음" },
              ...experiments.filter(item => item.id !== currentId).slice().reverse().map(item =>
                ({ value: item.id, label: item.label + " · " + formatPlaygroundScore(item.score) })),
            ]} /></div>
          {comparison && <button type="button" className="ghost" disabled={!!busy}
            onClick={() => restore(comparison)}>A 입력으로 전환</button>}
        </div>}
        {current ? <PlaygroundResult model={model} run={current} comparison={comparison} editing={Boolean(editing)}
          onEdit={editFeature} /> :
          <><div className="pg-start-result">
            <span className="pg-result-kicker">모델 출력 · 이상 점수</span>
            <h3>{busy === "run" ? "점수를 계산하는 중입니다" : "입력 점수 계산"}</h3>
            <p>학습 패턴과의 차이를 이상 점수로 표시합니다. 입력값에 따른 점수 변화와 특성 기여도를 비교할 수 있습니다.</p>
            <button type="submit" form="pg-input-form" disabled={runDisabled}><Play size={14} aria-hidden="true" /> {busy === "run" ? "계산 중" : "입력값으로 점수 계산"}</button>

          </div>
          {initialHistogram && <div className="pg-learning-reference"><ScoreDistribution histogram={initialHistogram} compact label="학습 데이터의 이상 점수" /><p>모델이 학습한 데이터에서 계산된 분포입니다. 현재 입력을 계산하면 결과의 위치를 함께 표시합니다.</p></div>}</>}
        {current && <div className="pg-actions pg-result-actions">
          {!current.job && <button type="button" className="secondary" disabled={!!busy} title="이 입력을 기록형 계산으로 보존" onClick={() => void execute("save")}>실험 저장</button>}
          {current.job && <span className="muted pg-saved"><Check size={14} aria-hidden="true" /> 저장됨</span>}
          {explanationAvailable && explainId !== current.id && <button type="button" className="secondary" disabled={!!busy}
            onClick={() => current.job ? setExplainId(current.id) : void execute("explain")}>
            {current.job ? "점수 기여도" : "저장 후 점수 기여도"}</button>}
          {explanationAvailable && explainId === current.id && <button type="button" className="ghost" onClick={() => setExplainId("")}>기여도 접기</button>}
        </div>}
        {current?.job && explainId === current.id && <PlaygroundExplanations key={current.job.id} source={current.job} canRun={canRun} canCancel={canCancel} />}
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
