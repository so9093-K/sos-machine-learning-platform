import { useEffect, useState } from "react";
import { formatError, request } from "./api";
import { useDecisionJobs, useCompletedScorings } from "./usePagedJobs";
import { MLDecisionPanel, type DecisionView } from "./MLDecisionPanel";
import type { Dataset, ScoringResult } from "./types";
import { formatRecordedAt } from "./display-format";
import { jobConditionLabel, jobModelId, useEvaluationPolicies, useModelNames, useDatasetNames } from "./analysis-history";
import { WorkbenchSelect } from "./WorkbenchSelect";
import { revisionId, useDatasetName, JobRowSummary, type OpenResource } from "./analysis-resource-ui";

const resultConfig = {
  policy: { title: "판정 기준", field: "policy_revision_id" },
  evaluation: { title: "평가", field: "evaluation_revision_id" },
} as const;

/** Scoring Result를 직접 선택해 정책·평가·설명을 독립 실행한다. */
export function DecisionWorkspace({ view, preferredScoringId, preferredFraction, preferredPolicyId, canRun, canCancel,
  onOpenResource, onScoringSelected, onNavigate, onEvaluatePolicy, datasets = [] }: {
  view: DecisionView; preferredScoringId: string; datasets?: Dataset[];
  preferredFraction?: number; preferredPolicyId?: string;
  onEvaluatePolicy: (scoringId:string,policyId?:string)=>void;
  canRun: boolean; canCancel: boolean; onOpenResource: OpenResource;
  onScoringSelected: (id: string) => void;
  onNavigate: (tab: "scoring") => void;
}) {
  const scores = useCompletedScorings();
  const history = useDecisionJobs(view === "policy" ? "ml_policy" : "ml_evaluate", preferredScoringId || undefined);
  const evaluationPolicies = useEvaluationPolicies(view === "evaluation" ? history.items : []);
  // 주소에 확정된 결과 참조가 실제 선택이다. 검색은 조회된 결과에서만 동작한다.
  const [search, setSearch] = useState("");
  const [showSelection, setShowSelection] = useState(!preferredScoringId);
  const [scoringLookupRevision, retryScoringLookup] = useState(0);
  const [scoring, setScoring] = useState<ScoringResult | null>(null);
  const modelName = useModelNames([...scores.items.map(jobModelId), scoring?.model_revision_id ?? null]);
  const datasetName = useDatasetNames(scores.items.map(job => job.dataset_id).filter(id => !datasets.some(d => d.id === id)));
  const [error, setError] = useState("");
  const [lookupError, setLookupError] = useState("");
  useEffect(() => {
    setSearch("");
    setShowSelection(!preferredScoringId);
  }, [preferredScoringId]);
  useEffect(() => {
    void scores.refresh().catch(e => setError(formatError(e)));
    void history.refresh().catch(e => setError(formatError(e)));
  }, [view]);
  useEffect(() => {
    let active = true; setScoring(null); setLookupError("");
    if (preferredScoringId) void request<ScoringResult>(
      `/api/ml/scoring/results/${encodeURIComponent(preferredScoringId)}`)
      .then(value => { if (active) {
        if (value.id !== preferredScoringId) throw new Error("선택한 점수 결과와 조회한 결과가 일치하지 않습니다.");
        setScoring(value);
      } })
      .catch(e => { if (active) { setLookupError(formatError(e)); setShowSelection(true); } });
    return () => { active = false; };
  }, [preferredScoringId, scoringLookupRevision]);
  // 점수 결과 ID 대신 분석한 Dataset·모델과 계산 시각으로 고른다.
  const available = (() => {
    const options = new Map<string, string>();
    for (const job of scores.items) {
      const id = revisionId(job, "scoring_result_id");
      if (!id || options.has(id)) continue;
      const dataset = datasets.find(d => d.id === job.dataset_id)?.name ??
        datasetName(job.dataset_id) ?? "데이터 이름 조회 중";
      options.set(id, [dataset, modelName(jobModelId(job)), formatRecordedAt(job.created_at)]
        .filter(Boolean).join(" · "));
    }
    return options;
  })();
  const visibleOptions = [...available].filter(([,label]) => label.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())).map(([value,label]) => ({value,label}));
  const config = resultConfig[view];
  const currentScoring = scoring?.id === preferredScoringId ? scoring : null;
  const listedDatasetName=datasets.find(d=>d.id===currentScoring?.dataset_id)?.name;
  const selectedDatasetName=useDatasetName(listedDatasetName?null:currentScoring?.dataset_id);
  const relevantHistory = preferredScoringId ? history.items.filter(job => job.spec.scoring_result_id === preferredScoringId) : history.items;
  return <div className="ml-resource-workspace">
    <section className="panel result-context">
      {currentScoring ? <div className="result-context-head">
        <div><h2>{listedDatasetName || selectedDatasetName || "선택한 분석 결과"}</h2>
          <p className="muted">{modelName(currentScoring.model_revision_id)} · {currentScoring.row_count.toLocaleString("ko-KR")}건 · {formatRecordedAt(currentScoring.created_at)}</p></div>
        <div className="actions"><button className="ghost" onClick={() => onOpenResource("scoring", currentScoring.id)}>분석 결과 →</button>
          <button className="secondary" aria-expanded={showSelection} onClick={() => setShowSelection(value => !value)}>{showSelection ? "선택 닫기" : "다른 결과 선택"}</button></div>
      </div> : <h2>점수 결과 선택</h2>}
      {(error || lookupError) && <p role="alert">{lookupError || error}{lookupError && <button type="button" className="ghost" onClick={() => retryScoringLookup(n => n + 1)}>다시 조회</button>}</p>}
      {!currentScoring && preferredScoringId && !lookupError && <p role="status">분석 결과 확인 중…</p>}
      {(showSelection || !currentScoring) && <>
      <div className="form-row">
        <label>조회된 분석 결과 검색
          <input type="search" value={search} onChange={event => setSearch(event.target.value)}
            placeholder="데이터 이름·모델·분석 시각" />
        </label>
        <WorkbenchSelect label="분석 결과 선택" placeholder="분석 결과 선택"
          options={visibleOptions}
          disabled={!visibleOptions.length}
          value={available.has(preferredScoringId) ? preferredScoringId : ""}
          onChange={onScoringSelected} />
        {!visibleOptions.length && <p className="muted">{available.size ? "조회 범위에 검색 결과가 없습니다." : "현재 조회된 분석 결과가 없습니다."}{scores.nextCursor ? " 이전 분석 결과도 조회할 수 있습니다." : ""}</p>}
      </div>
      {scores.nextCursor && <button className="secondary"
        onClick={() => void scores.loadMore().catch(e => setError(formatError(e)))}>이전 분석 결과 더 보기</button>}
      {!preferredScoringId && <div className="steps">
        <p className="hint">분석 결과를 선택해 이어서 작업하거나 새로운 데이터에 모델을 적용할 수 있습니다.</p>
        <button type="button" className="secondary" onClick={() => onNavigate("scoring")}>
          데이터 분석 →
        </button>
      </div>}
      </>}
    </section>
    {currentScoring && <section className="panel">
      <MLDecisionPanel key={currentScoring.id + view} scoring={currentScoring} view={view}
        canRun={canRun} canCancel={canCancel}
        initialFraction={preferredFraction} initialPolicyId={preferredPolicyId}
        onEvaluatePolicy={policyId=>onEvaluatePolicy(currentScoring.id,policyId)}
        onHistoryRefresh={()=>void history.refresh().catch(e=>setError(formatError(e)))}
        onOpenResult={(kind,id) => onOpenResource(kind,id)} />
    </section>}
    <section className="panel">
      <div className="panel-head"><div><h2>작업 이력</h2>
        <p>{preferredScoringId?"선택한 분석 결과의 실행 이력":"전체 "+config.title+" 이력"}</p></div>
        <button className="secondary" onClick={() => void history.refresh().catch(e => setError(formatError(e)))}>새로고침</button>
      </div>
      <div className="ml-resource-list">
        {relevantHistory.map(j => <div className="ml-resource-row" key={j.id}>
          <JobRowSummary job={j} subject={[config.title, jobConditionLabel(j, evaluationPolicies)].filter(Boolean).join(" · ")}
            detail={datasets.find(d => d.id === j.dataset_id)?.name} />
          {revisionId(j,config.field) && <button className="secondary"
            onClick={() => onOpenResource(view, revisionId(j,config.field)!)}>
            결과 상세 →
          </button>}
        </div>)}
        {relevantHistory.length === 0 && <p className="muted">현재 조회 범위에 {config.title} 결과가 없습니다.</p>}
      </div>
      {history.nextCursor && <button className="secondary"
        onClick={() => void history.loadMore().catch(e => setError(formatError(e)))}>이전 결과 조회</button>}
    </section>
  </div>;
}
