import assert from "node:assert/strict";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";

// 기존 Vite 변환으로 URL 문맥·결과 식별·입력 검증만 확인한다.
const vite = await createServer({
  configFile: false,
  plugins: [react()],
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true },
  appType: "custom",
});

try {
  const { routeAt, routeFromPath, contextPath, nextNavigationContext, resourcePath } =
    await vite.ssrLoadModule("/src/PlatformNavigation.tsx");

  assert.equal(routeAt("/", "").tab, "overview");
  const explanationRoute = routeFromPath(resourcePath("explanation", "saved-explanation"));
  assert.equal(explanationRoute.tab, "scoring");
  assert.deepEqual(explanationRoute.resource, { kind: "explanation", id: "saved-explanation" });
  assert.deepEqual(routeFromPath(contextPath("playground", { modelId: "m-1", playgroundJobId: "run-1" })).context,
    { modelId: "m-1", playgroundJobId: "run-1" });

  const scoringId = "score-v1";
  const first = routeAt("/evaluations", "?scoring=" + scoringId);
  assert.equal(first.tab, "evaluations");
  assert.equal(first.context.scoringId, scoringId);
  assert.equal(contextPath("policies", nextNavigationContext(first, "policies")),
    "/policies?scoring=score-v1");
  assert.deepEqual(nextNavigationContext(first, "ml"), {});

  assert.equal(routeAt("/scoring", "?model=model-v1").context.modelId, "model-v1");
  const experience = routeFromPath(contextPath("playground", { modelId: "m-1", datasetId: "d-1" }));
  assert.equal(experience.tab, "playground");
  assert.deepEqual(experience.context, { modelId: "m-1", datasetId: "d-1" });
  assert.equal(contextPath("scoring", nextNavigationContext(experience, "scoring")), "/scoring?model=m-1&dataset=d-1");
  const observation = routeFromPath(contextPath("playground", { modelId: "m-1", datasetId: "d-1", scoringId: "result-1", observationRow: 0 }));
  assert.deepEqual(observation.context, { modelId: "m-1", datasetId: "d-1", scoringId: "result-1", observationRow: 0 });
  assert.equal(routeAt("/playground", "?model=m-1&scoring=result-1&row=-1").context.observationRow, undefined);
  assert.equal(contextPath("scoring", nextNavigationContext(observation, "scoring")), "/scoring?model=m-1&dataset=d-1");

  assert.equal(contextPath("playground", nextNavigationContext(routeAt("/models/m-1", "?dataset=d-1"), "playground")),
    "/playground?model=m-1&dataset=d-1");

  // 주제 화면 주소는 주제 ID를 하이픈으로 표기한다. 기존 활동 이상 탐지 주소와 주제 미지정 이동은 같은 화면이다.
  assert.deepEqual(routeAt("/topics/activity-anomaly", "").context, { topicId: "activity_anomaly" });
  assert.equal(contextPath("topic", {}), "/models");
  assert.equal(routeAt("/topics", "").tab, "ml");
  const networkTopic = routeAt("/topics/network-flow-anomaly", "?model=m-1&dataset=d-1");
  assert.equal(networkTopic.tab, "topic");
  assert.deepEqual(networkTopic.context, { topicId: "network_flow_anomaly", modelId: "m-1", datasetId: "d-1" });
  assert.equal(contextPath("topic", networkTopic.context), "/topics/network-flow-anomaly?model=m-1&dataset=d-1");
  assert.equal(nextNavigationContext(networkTopic, "topic").topicId, "network_flow_anomaly");
  assert.equal(nextNavigationContext(networkTopic, "scoring").topicId, undefined);
  // 주제 화면에서 Dataset·모델을 골라도(같은 화면의 문맥 선택) 경로의 주제를 잃지 않는다.
  assert.deepEqual(routeFromPath(contextPath("topic", { ...networkTopic.context, datasetId: "d-2" })).context,
    { topicId: "network_flow_anomaly", modelId: "m-1", datasetId: "d-2" });
  assert.equal(contextPath("scoring", { modelId: "name + / ?" }),
    "/scoring?model=name+%2B+%2F+%3F");
  assert.equal(routeAt("/policies", "").context.scoringId, "");
  assert.equal(routeAt("/data", "?scoring=unrelated").context.scoringId, undefined);
  assert.equal(contextPath("preview", nextNavigationContext(routeAt("/data", "?dataset=data-v1"), "preview")),
    "/data/query?dataset=data-v1");

  const immutablePath = resourcePath("scoring", "score/with space");
  assert.deepEqual(routeAt("/scoring/results/score%2Fwith%20space", "?scoring=other").resource,
    { kind: "scoring", id: "score/with space" });
  assert.equal(immutablePath, "/scoring/results/score%2Fwith%20space");
  assert.deepEqual(routeAt("/models/model-v1", "").context, {});
  // 직접 연 Scoring/Model 상세에서 영역 탭으로 이동해도 동일 자산을 이어받는다.
  assert.equal(nextNavigationContext(
    routeAt("/scoring/results/score-v1", ""), "policies").scoringId, "score-v1");
  assert.equal(contextPath("evaluations", nextNavigationContext(
    routeAt("/scoring/results/score-v1", ""), "evaluations")),
    "/evaluations?scoring=score-v1");
  assert.equal(contextPath("scoring", nextNavigationContext(
    routeAt("/models/model-v1", ""), "scoring")), "/scoring?model=model-v1");
  assert.deepEqual(nextNavigationContext(
    routeAt("/models/model-v1", ""), "evaluations"), {});

  // 데이터 화면 사이 이동에서 선택한 Dataset과 작업 문맥을 유지한다.
  assert.equal(routeAt("/data", "?dataset=chosen").context.datasetId, "chosen");
  for (const [tab, path] of [["understanding", "/data"], ["preview", "/data/query"],
      ["profile", "/data/profile"], ["preparation", "/data/prepare"]]) {
    const target = contextPath(tab, { datasetId: "data / one" });
    assert.equal(routeAt(path, target.slice(target.indexOf("?"))).context.datasetId, "data / one");
  }
  assert.deepEqual(nextNavigationContext(routeAt("/data", "?dataset=one"), "preview"),
    { datasetId: "one" });
  // 데이터 탐색 → 목록 → 모델 상세 → 적용과 직접 URL에서 선택 Dataset을 이어 간다.
  const sourceData = routeAt("/data", "?dataset=data+one");
  // 분류를 경유하거나 주제 링크를 새 탭에서 열어도 선택한 데이터 유지
  let route = sourceData;
  for (const [tab, taxonomyId] of [["learning", "unsupervised"], ["task", "anomaly_detection"]]) {
    route = routeFromPath(contextPath(tab, { ...nextNavigationContext(route, tab), taxonomyId }));
    assert.deepEqual(route.context, { taxonomyId, datasetId: "data one" });
  }
  assert.equal(contextPath("topic", { ...nextNavigationContext(route, "topic"), topicId: "network_flow_anomaly" }),
    "/topics/network-flow-anomaly?dataset=data+one");

  const { evaluationPolicyId } = await vite.ssrLoadModule("/src/MLDecisionPanel.tsx");
  assert.equal(evaluationPolicyId("", undefined, false), null);
  assert.equal(evaluationPolicyId("a", "a", true), undefined);
  assert.equal(evaluationPolicyId("a", undefined, false), undefined);
  assert.equal(evaluationPolicyId("a", "b", false), undefined);
  assert.equal(evaluationPolicyId("a", "a", false), "a");

  const modelsPath = contextPath("ml", nextNavigationContext(sourceData, "ml"));
  assert.equal(modelsPath, "/models?dataset=data+one");
  const modelDetailPath = resourcePath("model", "model-a", sourceData.context);
  assert.equal(modelDetailPath, "/models/model-a?dataset=data+one");
  const modelDetail = routeAt("/models/model-a", "?dataset=data+one");
  const applyContext = nextNavigationContext(modelDetail, "scoring");
  assert.deepEqual(routeAt("/scoring", contextPath("scoring", applyContext).split("?")[1]).context,
    { modelId: "model-a", datasetId: "data one" });
  assert.equal(contextPath("topic", nextNavigationContext(sourceData, "topic")),
    "/models?dataset=data+one");
  const { checkModelDatasetInput } = await vite.ssrLoadModule("/src/ModelDatasetCompatibility.tsx");
  // 화면은 서버가 반환한 입력 불일치를 다음 행동으로 연결한다.
  const report = (missing = [], mismatches = [], unit_mismatches = []) => ({
    model_revision_id: "model-a", missing, mismatches, unit_mismatches,
    ready: !missing.length && !mismatches.length && !unit_mismatches.length,
  });
  const contract = { features: ["count", "ratio"], runtime: { feature_dtypes: ["Int64", "Float64"] } };
  const unitDifference = report([], [], [{name:"ratio", actual:"s", expected:"ms"}]);
  assert.equal(checkModelDatasetInput(contract, [{name:"count",dtype:"Int64"},{name:"ratio",dtype:"Float64"}],unitDifference).ready,false);
  const floats = { features: ["a", "b", "c", "d"], runtime: { feature_dtypes: ["Float64", "Float64", "Float64", "Int64"] } };
  const floatColumns = [{name:"a",dtype:"Int64"},{name:"b",dtype:"String"},{name:"c",dtype:"Boolean"},{name:"d",dtype:"Float64"}];
  const floatReport = report([], [
    {name:"a",actual:"Int64",expected:"Float64"},{name:"b",actual:"String",expected:"Float64"},
    {name:"c",actual:"Boolean",expected:"Float64"},{name:"d",actual:"Float64",expected:"Int64"}
  ]);
  assert.deepEqual(checkModelDatasetInput(floats,floatColumns,floatReport).castable.map(item=>item.name),["a","b"]);
  const named = { features: ["io_bytes", "Net Rate", "x_y"], runtime: { feature_dtypes: ["Float64", "Float64", "Float64"] } };
  const namedColumns = [
    { name: " IO-Bytes ", dtype: "Int64" }, { name: "net_rate", dtype: "Float64" },
    { name: "NET-RATE", dtype: "Float64" }, { name: "X Y", dtype: "Float64" },
  ];
  const namedReport = report(named.features);
  assert.deepEqual(checkModelDatasetInput(named, namedColumns, namedReport).renamed.map(item=>[item.actual,item.name]),
    [[" IO-Bytes ","io_bytes"],["X Y","x_y"]]);
  const { pendingInputSteps } = await vite.ssrLoadModule("/src/ModelInputPreparation.tsx");
  assert.deepEqual(pendingInputSteps(named, namedColumns, [], namedReport), [
    { op: "rename", column: " IO-Bytes ", alias: "io_bytes" },
    { op: "rename", column: "X Y", alias: "x_y" },
    { op: "cast", column: "io_bytes", dtype: "Float64" },
  ]);
  assert.deepEqual(pendingInputSteps(floats, floatColumns, [{op:"cast",column:"a",dtype:"Float64"}],floatReport),
    [{op:"cast",column:"b",dtype:"Float64"}]);
  const {latestJobSnapshot} = await vite.ssrLoadModule("/src/job-client.ts");
  const runningJob = {id:"job",status:"Running",updated_at:"2026-12-26T10:00:00Z",cancel_requested:false};
  const cancellingJob = {...runningJob,updated_at:"2026-12-26T10:00:01Z",cancel_requested:true};
  const finishedJob = {...cancellingJob,status:"Cancelled",updated_at:"2026-12-26T10:00:02Z"};
  assert.equal(latestJobSnapshot(cancellingJob,runningJob),cancellingJob);
  assert.equal(latestJobSnapshot(finishedJob,cancellingJob),finishedJob);
  // 치우친 분포에서도 P50 근처를 고를 수 있고, 정수 입력은 한 칸마다 값이 바뀐다.
  const { featureSliderStops, nearestStop } = await vite.ssrLoadModule("/src/feature-scale.ts");
  for (const [range, integer] of [
    [{ p10: 205, p50: 102562, p90: 64070774.8 }, true], [{ p10: 0, p50: 18211.1, p90: 4583000 }, false],
    [{ p10: -8, p50: -1, p90: 0 }, false], [{ p10: 1, p50: 2, p90: 18 }, true], [{ p10: 0, p50: 0, p90: 5 }, true],
  ]) {
    const stops = featureSliderStops(range, integer);
    assert.equal(stops[0], range.p10);
    assert.equal(stops.at(-1), integer ? Math.floor(range.p90) : range.p90);
    assert.ok(stops.includes(range.p50));
    assert.ok(stops.every((stop, index) => index === 0 || stop > stops[index - 1]));
    if (integer) assert.ok(stops.every(Number.isInteger));
  }
  const duration = featureSliderStops({ p10: 205, p50: 102562, p90: 64070774.8 }, true);
  assert.ok(Math.abs(nearestStop(duration, 102562) / (duration.length - 1) - 0.5) < 0.1);
  assert.deepEqual(featureSliderStops({ p10: 1, p50: 2, p90: 5 }, true), [1, 2, 3, 4, 5]);
  assert.deepEqual(featureSliderStops({ p10: 0, p50: 0, p90: 0 }, true), []);
  // 표시 자릿수를 줄여도 정수 자리는 원본과 같고, 다른 두 값은 같은 글자로 보이지 않는다.
  const { formatFeatureValue, formatFeaturePair } = await vite.ssrLoadModule("/src/feature-presentation.ts");
  assert.equal(formatFeatureValue("Bwd Bytes/Bulk Avg", 5053832), "5,053,832");
  assert.equal(formatFeatureValue("Bwd Bytes/Bulk Avg", 12345.6), "12,346");
  assert.equal(formatFeatureValue("Flow Duration", 101474, 4, {"Flow Duration": {unit:"µs"}}), "101.5\u00a0ms");
  // 익숙한 표시 단위로 입력해도 모델에 전달하는 원본 단위를 유지한다.
  const { shiftDecimal } = await vite.ssrLoadModule("/src/PlaygroundNumericInput.tsx");
  assert.equal(shiftDecimal("101474", -3), "101.474");
  assert.equal(shiftDecimal("1.001", 3), "1001");
  assert.equal(shiftDecimal("3", 6), "3000000");
  assert.equal(shiftDecimal("0x10", 3), "");
  assert.equal(shiftDecimal(shiftDecimal("9007199254740991", -3), 3), "9007199254740991");
  // 분석 결과의 탐색 범위와 판정 기준의 목표 검토량은 같은 비율에서 같은 건수를 쓴다.
  const { topFractionCount } = await vite.ssrLoadModule("/src/score-distribution.ts");
  const { rankScopeCount } = await vite.ssrLoadModule("/src/ScoringRankScope.tsx");
  assert.equal(topFractionCount(490765, 0.05), 24538);
  assert.equal(rankScopeCount({ mode: "percent", value: 5 }, 490765), 24538);
  assert.equal(topFractionCount(543490, 12 / 543490), 12);
  assert.equal(topFractionCount(20, 0.01), 1);

  assert.notEqual(...formatFeaturePair("Bwd Bytes/Bulk Avg", 12345.6, 12345.7));
  const { createStep } = await vite.ssrLoadModule("/src/feature-utils.ts");
  assert.deepEqual(createStep("null_non_finite", "Flow Bytes/s", ""), { op: "null_non_finite", column: "Flow Bytes/s" });
  assert.deepEqual(createStep("rename", " a ", "a"), { op: "rename", column: " a ", alias: "a" });
  assert.throws(() => createStep("rename", "a", "a"));
  assert.throws(() => createStep("rename", "a", "  "));
  // 모델 문맥은 명시적인 데이터 준비 이동에서만 만들고, 데이터 화면·작업 이력을 거쳐 적용 화면으로 돌아간다.
  const preparePath = contextPath("preparation", { datasetId: "source", modelId: "model / a" });
  assert.equal(preparePath, "/data/prepare?dataset=source&model=model+%2F+a");
  const focusPath = contextPath("preparation", {datasetId:"source",modelId:"m",preparationFocus:"observation"});
  assert.equal(routeFromPath(focusPath).context.preparationFocus,"observation");
  const preparing = routeAt("/data/prepare", preparePath.slice(preparePath.indexOf("?")));
  assert.deepEqual(preparing.context, { datasetId: "source", modelId: "model / a" });
  const preparingJobPath = contextPath("jobs", { datasetId: "source", dataJobId: "job-1", dataJobKind: "data",
    modelId: "model / a" });
  const preparingJob = routeAt("/activity/jobs", preparingJobPath.slice(preparingJobPath.indexOf("?")));
  assert.equal(preparingJob.context.modelId, "model / a");
  assert.deepEqual(nextNavigationContext(preparing, "preview"), { datasetId: "source", modelId: "model / a" });
  const transformed = routeAt("/data/query", "?dataset=output&model=model-a");
  assert.deepEqual(nextNavigationContext(transformed, "topic"), { modelId: "model-a", datasetId: "output" });
  assert.deepEqual(nextNavigationContext(transformed, "scoring"), { modelId: "model-a", datasetId: "output" });
  assert.deepEqual(nextNavigationContext(transformed, "ml"), { datasetId: "output" });
  assert.deepEqual(nextNavigationContext(routeAt("/topics/activity-anomaly", "?model=model-a&dataset=d"),
    "preparation"), { datasetId: "d" });
  const jobContext = { datasetId: "one", dataJobId: "job / one", dataJobKind: "exploration" };
  const jobPath = contextPath("jobs", jobContext);
  assert.deepEqual(routeAt("/activity/jobs", jobPath.slice(jobPath.indexOf("?"))).context, jobContext);
  assert.equal(nextNavigationContext(routeAt("/activity/jobs", jobPath.slice(jobPath.indexOf("?"))), "preview").dataJobId, undefined);
  // 다른 Scoring·관측 행·입력 Job의 설명을 현재 결과로 표시하지 않는다.
  const { explanationSourceMatches, explanationJobMatches, shapDataForTarget, SHAP_METHOD } = await vite.ssrLoadModule("/src/explanation-contract.ts");
  const shapResult = {
    scoring_result_id: "score-v1", model_revision_id: "model-v1", row_index: 7,
    output: { scoring_result_id: "score-v1", model_revision_id: "model-v1", row_index: 7 },
  };
  assert.equal(explanationSourceMatches(shapResult), true);
  const playgroundResult = {
    ...shapResult,
    scoring_result_id: null, row_index: null, playground_job_id: "playground-job",
    output: { ...shapResult.output, scoring_result_id: null, row_index: null,
      playground_job_id: "playground-job" },
  };
  assert.equal(explanationSourceMatches(playgroundResult), true);
  assert.equal(explanationSourceMatches({
    ...playgroundResult, output: { ...playgroundResult.output,
      playground_job_id: "different-job" },
  }), false);
  assert.equal(explanationSourceMatches({
    ...playgroundResult, scoring_result_id: "score-v1",
  }), false);
  assert.equal(explanationSourceMatches({
    ...shapResult, output: { ...shapResult.output,
      playground_job_id: "unexpected-playground-job" },
  }), false);
  const source = { scoring_result_id: "score-v1", row_index: 7 };
  const job = { id: "job-v1", kind: "ml_explain", spec: { ...source, method: SHAP_METHOD }, result: { explanation_result_id: "explanation-v1" } };
  const output = { ...shapResult.output, method: SHAP_METHOD, additive_attribution: true,
    model_output: "negative_sklearn_score_samples", baseline_row_count: 1, baseline_score: 0.4,
    score: 0.6, reconstructed_score: 0.6, additivity_residual: 0,
    feature_contributions: [{ feature: "a", actual_value: 3, reference_median: 1, shap_value: 0.2, missing_imputed: false }] };
  const explained = { ...shapResult, id: "explanation-v1", job_id: job.id, method: SHAP_METHOD, output };
  const target = { source, modelRevisionId: "model-v1", scoreScale: "negative_sklearn_score_samples", score: 0.6, features: {a: 3} };
  assert.equal(explanationJobMatches(job, source), true);
  assert.equal(explanationJobMatches(job, {...source, row_index: 8}), false);
  assert.ok(shapDataForTarget(explained, job, target));
  assert.equal(shapDataForTarget(explained, job, {...target, features: {a: 4}}), null);
  assert.equal(shapDataForTarget({...explained, job_id: "other-job"}, job, target), null);
  assert.equal(shapDataForTarget(explained, job, {...target, scoreScale: "other_scale"}), null);
  const { escapeSensitivityTooltipText } = await vite.ssrLoadModule("/src/FeatureSensitivity.tsx");
  assert.equal(escapeSensitivityTooltipText('<img src=x onerror="test()">&'),
    '&lt;img src=x onerror=&quot;test()&quot;&gt;&amp;');
  // 입력을 바꾸거나 관측값을 가져온 뒤 이전 계산 결과를 재사용하지 않는다.
  // 알려진 특성만 의미와 단위를 표시하고, 모델 분류와 새로운 원시 키를 혼동하지 않는다.
  const { featureLabel, featureUnit, modelFeatureContext, groupFeatures, featureOverviewNames } =
    await vite.ssrLoadModule("/src/feature-presentation.ts");
  const durationUs = {feature_metadata:{"Flow Duration":{unit:"µs"}}};
  const durationMs = {feature_metadata:{"Flow Duration":{unit:"ms"}}};
  assert.equal(featureUnit("Flow Duration",modelFeatureContext({...durationUs,topic_id:"activity_anomaly"})),"µs");
  assert.equal(featureUnit("Flow Duration",modelFeatureContext({...durationMs,topic_id:"network_flow_anomaly"})),"ms");
  assert.equal(featureUnit("Flow Duration",modelFeatureContext({topic_id:"network_flow_anomaly"})),"");
  assert.equal(featureLabel("Flow Duration",{"Flow Duration":{label:"지속 시간"}}),"지속 시간");
  assert.equal(featureUnit("cnt_unregistered"),"");
  assert.equal(featureLabel("cnt_unregistered"),"cnt_unregistered");
  assert.deepEqual(groupFeatures({"Flow Duration":10,cnt_unregistered:2}).flatMap(g=>g.entries),
    [["Flow Duration",10],["cnt_unregistered",2]]);
  assert.deepEqual(featureOverviewNames(["custom","Flow Packets/s","Flow Duration"]),
    ["Flow Duration","Flow Packets/s"]);
  const { playgroundInputMatchesResult, playgroundNumberValid, observationInputForPlayground } =
    await vite.ssrLoadModule("/src/playground-input-contract.ts");
  assert.equal(playgroundInputMatchesResult({ a: "1e3", b: "0.25" },
    { a: 1000, b: 0.25 }, ["a", "b"]), true);
  assert.equal(playgroundInputMatchesResult({ a: "1001", b: "0.25" },
    { a: 1000, b: 0.25 }, ["a", "b"]), false);
  assert.equal(playgroundInputMatchesResult({ a: "", b: "0.25" },
    { a: 1000, b: 0.25 }, ["a", "b"]), false);
  assert.equal(playgroundInputMatchesResult({ a: "1000", b: "0.25" },
    { a: 1000, b: 0.25, c: 1 }, ["a", "b"]), false);
  assert.ok(playgroundNumberValid("12", "Int64"));
  assert.ok(!playgroundNumberValid("12.3", "Int64"));
  assert.ok(!playgroundNumberValid("128", "Int8"));
  assert.ok(!playgroundNumberValid("-1", "UInt8"));
  assert.ok(!playgroundNumberValid("1e39", "Float32"));
  assert.ok(playgroundNumberValid("1.75", "Float32"));
  const nullable = { features: ["a", "b"], runtime: { feature_dtypes: ["Float64", "Int32"] } };
  assert.deepEqual(observationInputForPlayground(nullable, { a: null, b: 3 }).fields, { a: "null", b: "3" });
  assert.equal(observationInputForPlayground(nullable, { b: 3 }).fields, null);
  assert.equal(playgroundInputMatchesResult({ a: "null", b: "3" }, { a: null, b: 3 }, ["a","b"]), true);

  // 주제 소속과 입력 호환성은 별개다. 서로 다른 모델 계약도 같은 주제에서 탐색할 수 있다.
  const { belongsToTopic, modelLabTree } = await vite.ssrLoadModule("/src/ModelLabTaxonomy.ts");
  const topic = { id: "network_flow_anomaly", starter_features: ["a", "b"], starter_output_type: "anomaly_score_v1" };
  assert.equal(belongsToTopic({ topic_id: topic.id, features: ["a", "b"], output_type: "anomaly_score_v1" }, topic), true);
  assert.equal(belongsToTopic({ topic_id: topic.id, features: ["c"], output_type: "anomaly_score_v1" }, topic), true);
  assert.equal(belongsToTopic({ topic_id: null, features: ["a", "b"], output_type: "anomaly_score_v1" }, topic), false);
  assert.equal(belongsToTopic({ topic_id: "activity_anomaly", features: ["a", "b"] }, topic), false);
  // 새 주제의 이름과 소속은 서버 카탈로그에서 오며, 모델 설명이 없는 판본에 주제의 예시를 대입하지 않는다.
  const newTopic = { id: "new_topic", name: "서버의 주제 이름", learning_type: "new_learning", task_type: "new_task" };
  assert.deepEqual(modelLabTree([newTopic])[0].tasks[0].topics, [newTopic]);
  const { modelUsageSummary, modelOutputSummary } = await vite.ssrLoadModule("/src/display-format.ts");
  const unnamedPurpose = { topic_id: topic.id, algorithm: "isolation_forest", output_type: "new_output", runtime: {}, usage_description: null };
  assert.equal(modelUsageSummary(unnamedPurpose), modelOutputSummary(unnamedPurpose));
  assert.ok(modelUsageSummary(unnamedPurpose).includes("new_output"));
  assert.equal(modelUsageSummary({ ...unnamedPurpose, usage_description: "모델 공급자의 활용 설명" }), "모델 공급자의 활용 설명");
  // 다른 점수에서 산정한 기준과 실제 검토량을 구별한다.
  const { jobConditionLabel, policyMetrics, reviewedLabel } = await vite.ssrLoadModule("/src/analysis-history.ts");
  const policies = { "policy-a": { scoring_result_id: "score-a", mode: "quantile", alert_fraction: 0.05, threshold: 0.7 } };
  const evaluated = scoring => jobConditionLabel(
    { kind: "ml_evaluate", spec: { scoring_result_id: scoring, policy_revision_id: "policy-a" } }, policies);
  assert.notEqual(evaluated("score-a"), evaluated("score-b"));
  assert.ok(reviewedLabel({ predicted_anomalies: 104, score_count: 2000, alert_rate: 0.052 }).includes("5.2%"));
  // 생산 기록의 임계값은 기록이 공개된 판본에서만 판정 기준으로 고를 수 있다.
  const { producedThreshold } = await vite.ssrLoadModule("/src/ModelCreationEvidence.tsx");
  const producedModel = evaluation => ({ source_kind: "mlflow_registry", source: { training: { evaluation } } });
  assert.deepEqual(producedThreshold(producedModel({ alert_fraction: 0.005, calibration_threshold: 0.6267 })),
    { threshold: 0.6267, condition: "판정 기준 산정 구간의 점수 상위 0.5%" });
  assert.equal(producedThreshold(producedModel({ calibration_threshold: 0 })).threshold, 0);
  assert.equal(producedThreshold(producedModel(undefined)), null);
  assert.equal(producedThreshold({ source_kind: "mlflow_registry" }), null);
  // 레이블이 없거나 평가하지 않은 기준을 0%로 표시하지 않는다. 계산된 0과 정의되지 않은 값도 구별한다.
  const labeled = { label_column: "label" };
  const measured = decision_metrics => policyMetrics({ label_coverage: "full", decision_metrics }, labeled);
  assert.deepEqual(measured({ precision: 0.8, recall: 0 }), { precision: "80%", recall: "0%" });
  assert.deepEqual(measured({ precision: null, recall: 0 }), { precision: "미정의", recall: "0%" });
  assert.equal(policyMetrics(null, labeled), "평가하지 않음");
  assert.equal(policyMetrics(null, { label_column: null }), "레이블 없음");
  assert.equal(policyMetrics({ label_coverage: "none", decision_metrics: {} }, { label_column: null }), "레이블 없음");
  console.log("Navigation, result identity and input contracts: assertions passed");
} finally {
  await vite.close();
}
