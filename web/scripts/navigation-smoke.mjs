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

  // 데이터 → 모델 → 분석, 분석 결과 → Playground의 문맥을 유지한다.
  const data = routeAt("/data", "?dataset=data+one");
  const modelPath = resourcePath("model", "model-a", data.context);
  const model = routeFromPath(modelPath);
  const applied = routeFromPath(contextPath("scoring", nextNavigationContext(model, "scoring")));
  assert.deepEqual(applied.context, {modelId:"model-a", datasetId:"data one"});
  const observation = {modelId:"model-a", datasetId:"data one", scoringId:"score-v1", observationRow:0};
  assert.deepEqual(routeFromPath(contextPath("playground", observation)).context, observation);
  assert.equal(routeAt("/playground", "?model=model-a&scoring=score-v1&row=-1").context.observationRow, undefined);
  assert.deepEqual(nextNavigationContext(routeFromPath(contextPath("playground", observation)), "scoring"),
    {modelId:"model-a",datasetId:"data one"});
  // 정렬·필터 후 화면 행 번호가 아닌 원본 Dataset UUID를 새 입력으로 연결한다.
  const rawObservation={datasetId:"data one",modelId:"model-a",datasetObservation:{datasetId:"data one",
    version:"v1",column:"sos_observation_id",value:"5c031136-96f6-4c74-a45d-23cb0cba30d9"}};
  assert.deepEqual(routeFromPath(contextPath("playground",rawObservation)).context,rawObservation);
  assert.equal(routeFromPath(contextPath("scoring",rawObservation)).context.datasetObservation,undefined);
  const result = routeFromPath(resourcePath("scoring", "score/with space"));
  assert.equal(routeFromPath(resourcePath("scoring", "score/with space",{observationRow:137})).context.observationRow,137);
  assert.equal(routeAt("/scoring/results/score", "?row=-1").context.observationRow,undefined);
  assert.equal(nextNavigationContext(result, "policies").scoringId, "score/with space");
  assert.equal(nextNavigationContext(result, "evaluations").scoringId, "score/with space");
  const topic = routeAt("/topics/network-flow-anomaly", "?model=model-a&dataset=data+one");
  assert.equal(routeFromPath(contextPath("topic", {...topic.context,datasetId:"other"})).context.topicId, "network_flow_anomaly");
  const prepare = routeFromPath(contextPath("preparation", {datasetId:"data one",modelId:"model-a"}));
  assert.deepEqual(nextNavigationContext(prepare, "preview"), {datasetId:"data one",modelId:"model-a"});

  const { checkModelDatasetInput } = await vite.ssrLoadModule("/src/ModelDatasetCompatibility.tsx");
  // 화면은 서버가 반환한 입력 불일치를 다음 행동으로 연결한다.
  const report = (missing = [], mismatches = [], unit_mismatches = []) => ({
    model_revision_id: "model-a", missing, mismatches, unit_mismatches,
    ready: !missing.length && !mismatches.length && !unit_mismatches.length,
  });
  const contract = { features: ["count", "ratio"], runtime: { feature_dtypes: ["Int64", "Float64"] } };
  const unitDifference = report([], [], [{name:"ratio", actual:"s", expected:"ms"}]);
  assert.equal(checkModelDatasetInput(contract, [{name:"count",dtype:"Int64"},{name:"ratio",dtype:"Float64"}],unitDifference).ready,false);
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
  const {latestJobSnapshot} = await vite.ssrLoadModule("/src/job-client.ts");
  const runningJob = {id:"job",status:"Running",updated_at:"2026-12-26T10:00:00Z",cancel_requested:false};
  const cancellingJob = {...runningJob,updated_at:"2026-12-26T10:00:01Z",cancel_requested:true};
  const finishedJob = {...cancellingJob,status:"Cancelled",updated_at:"2026-12-26T10:00:02Z"};
  assert.equal(latestJobSnapshot(cancellingJob,runningJob),cancellingJob);
  assert.equal(latestJobSnapshot(finishedJob,cancellingJob),finishedJob);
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

  // 다른 분석 결과의 설명을 현재 관측이나 입력에 적용하지 않는다.
  const { explanationJobMatches, shapDataForTarget, SHAP_METHOD } = await vite.ssrLoadModule("/src/explanation-contract.ts");
  const source = {scoring_result_id:"score-v1",row_index:7};
  const job = {id:"job-v1",kind:"ml_explain",spec:{...source,method:SHAP_METHOD},result:{explanation_result_id:"explanation-v1"}};
  const explained = {...source,id:"explanation-v1",job_id:job.id,model_revision_id:"model-v1",method:SHAP_METHOD,
    output:{model_output:"negative_sklearn_score_samples",baseline_score:0.4,score:0.6,
      feature_contributions:[{feature:"a",actual_value:3,reference_median:1,shap_value:0.2,missing_imputed:false}]}};
  const target = {source,modelRevisionId:"model-v1",scoreScale:"negative_sklearn_score_samples",score:0.6,features:{a:3}};
  assert.ok(shapDataForTarget(explained,job,target));
  assert.equal(shapDataForTarget(explained,job,{...target,source:{...source,row_index:8}}),null);
  assert.equal(shapDataForTarget(explained,job,{...target,features:{a:4}}),null);
  assert.equal(explanationJobMatches(job,{...source,row_index:8}),false);
  const { escapeSensitivityTooltipText } = await vite.ssrLoadModule("/src/FeatureSensitivity.tsx");
  assert.equal(escapeSensitivityTooltipText('<img src=x onerror="test()">&'),
    '&lt;img src=x onerror=&quot;test()&quot;&gt;&amp;');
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

  // URL, 선택기, 시간 차트는 동일한 저장 관측 입력을 구성한다.
  const {recordInput,scoredObservationInput} = await vite.ssrLoadModule("/src/playground-input-contract.ts");
  const scoredModel = {...nullable,id:"model-a"};
  const savedRef = {id:"result-a",model_revision_id:"model-a",dataset_id:"data-a",row_count:1,score_summary:{},feature_names:["a","b"]};
  const savedRow = {row_index:0,anomaly_score:.7,features:{a:1,b:3},observed_at:"2026-01-01T00:00:00.123456+00:00"};
  const savedInput = scoredObservationInput(scoredModel,savedRef,savedRow);
  assert.equal(savedInput.id,"scoring:result-a:0");
  assert.equal(savedInput.scoreReference.dataset_id,"data-a");
  assert.equal(scoredObservationInput({...scoredModel,id:"other"},savedRef,savedRow),null);
  // 고친 입력에는 저장된 점수를 넘기지 않는다.
  assert.equal(recordInput(scoredModel,savedRef,savedRow,undefined,null).originalScore,.7);
  const editedInput = recordInput(scoredModel,savedRef,savedRow,"기록",{a:1,b:4});
  assert.deepEqual([editedInput.originalScore,editedInput.fields,"scoreReference" in editedInput],[null,{a:"1",b:"4"},false]);
  assert.ok(editedInput.sourceName.endsWith(" · 1개 값 수정"));
  const {observationTimeOptions} = await vite.ssrLoadModule("/src/observation-source.ts");
  const timeCandidates = [{name:"ts",dtype:"String"},{name:"naive",dtype:"Datetime(time_unit='us', time_zone=None)"},
    {name:"recorded",dtype:"Datetime(time_unit='us', time_zone='UTC')"}];
  assert.deepEqual(observationTimeOptions(timeCandidates).candidates.map(col=>col.name),["ts","recorded"]);
  assert.equal(observationTimeOptions(timeCandidates).suggested,"recorded");
  const {formatObservedAt} = await vite.ssrLoadModule("/src/display-format.ts");
  assert.equal(formatObservedAt(savedRow.observed_at,"instant"),"2026-01-01 00:00:00.123456 UTC");
  assert.equal(formatObservedAt(savedRow.observed_at,"source_clock"),"2026-01-01 00:00:00.123456");
  assert.equal(formatObservedAt("2026-01-01","calendar_date"),"2026-01-01");

  // 모델 소속만으로 입력·출력 계약을 추측하지 않고, 미기록 임계값을 만들지 않는다.
  const {belongsToTopic} = await vite.ssrLoadModule("/src/ModelLabTaxonomy.ts");
  const catalogTopic = {id:"network_flow_anomaly",starter_features:["a","b"],starter_output_type:"anomaly_score_v1"};
  assert.equal(belongsToTopic({topic_id:catalogTopic.id,features:["c"],output_type:"anomaly_score_v1"},catalogTopic),true);
  const {producedThreshold} = await vite.ssrLoadModule("/src/ModelCreationEvidence.tsx");
  assert.equal(producedThreshold({source_kind:"mlflow_registry"}),null);
  assert.equal(producedThreshold({source_kind:"mlflow_registry",source:{training:{evaluation:{calibration_threshold:0}}}}).threshold,0);
  // 레이블이 없거나 평가하지 않은 기준을 0%로 표시하지 않는다. 계산된 0과 정의되지 않은 값도 구별한다.
  const {policyMetrics} = await vite.ssrLoadModule("/src/analysis-history.ts");
  const labeled = { label_column: "label" };
  const measured = decision_metrics => policyMetrics({ label_coverage: "full", decision_metrics }, labeled);
  assert.deepEqual(measured({ precision: 0.8, recall: 0 }), { precision: "80%", recall: "0%" });
  assert.deepEqual(measured({ precision: null, recall: 0 }), { precision: "미정의", recall: "0%" });
  assert.equal(policyMetrics(null, labeled), "평가하지 않음");
  assert.equal(policyMetrics(null, { label_column: null }), "레이블 없음");
  assert.equal(policyMetrics({ label_coverage: "none", decision_metrics: {} }, { label_column: null }), "레이블 없음");
  // 평소 하루는 사건이 없고 기록이 온전한 날에서만 고르며, 기록이 끊긴 시간은 값으로 채우지 않는다.
  // 등록된 도메인과 그 앞부분을 구별해 공식 주소와 이름만 넣은 주소를 나눈다.
  const {addressFamily,addressParts,addressSegments,alignImpacts,disguiseOrder,domainRange,namesService} = await vite.ssrLoadModule("/src/address-parts.ts");
  const split=value=>{const {before,domain,path}=addressParts(value);return [before,domain,path];};
  assert.deepEqual(split("https://www.booking.com-admin.com/sign-in/"),["www.booking","com-admin.com","/sign-in/"]);
  assert.deepEqual(split("https://paypal-login.blogspot.com.br/"),["paypal-login","blogspot.com.br","/"]);
  assert.deepEqual(split("http://192.0.2.7/paypal"),["","192.0.2.7","/paypal"]);
  assert.equal(addressParts("paypal.com"),null);
  const service={title:"Apple",word:"apple",domain:"apple.com",wholeWord:true};
  assert.deepEqual(["https://support.apple.com/ko-kr","https://www.apple-com.us/","https://apple.com.example.org/","https://pineapple.example.org/apple"]
    .map(value=>namesService(addressParts(value),service)),[false,true,true,false]);
  assert.deepEqual(["https://www.apple.com-id.example/","https://apple-id.example.org/","https://apple-id.example/"]
    .map(value=>disguiseOrder(addressParts(value),service)),[0,1,2]);
  const marked=value=>{const range=domainRange(value,addressParts(value));return range&&value.slice(...range);};
  assert.equal(marked("https://example.org.example.org/example.org"),"example.org");
  assert.deepEqual(domainRange("https://example.org.example.org/example.org",addressParts("https://example.org.example.org/")),[20,31]);
  assert.equal(addressFamily(addressParts("http://apple-a.blogspot.com.br/")),addressFamily(addressParts("https://apple-a.blogspot.se/")));
  // 고치는 중인 주소에는 앞뒤로 같은 글자의 기여도만 남는다.
  assert.deepEqual(alignImpacts("abXde","abcde",[1,2,3,4,5]),[1,2,0,4,5]);
  assert.deepEqual(alignImpacts("abde","abcde",[1,2,3,4,5]),[1,2,4,5]);
  assert.deepEqual(alignImpacts("aaa","aa",[1,2]),[1,2,0]);
  assert.deepEqual(alignImpacts("","ab",[1,2]),[]);
  // 구간은 모든 글자를 한 번씩만 담아 기여도의 합을 유지하고, 많으면 작은 구간을 하나로 합친다.
  const segmentsOf=(text,limit=99,characters=Array.from(text,()=>1))=>addressSegments(text,characters,limit);
  assert.deepEqual(segmentsOf("https://www.paypal-login.com/a_b/").segments.map(item=>item.text),["https://","www.","paypal-","login.","com/","a_","b/"]);
  assert.deepEqual(segmentsOf("http://가나.한국/𝒂b").segments.map(({text,from,to,value})=>[text,from,to,value]),[["http://",0,7,7],["가나.",7,10,3],["한국/",10,13,3],["𝒂b",13,15,2]]);
  const folded=segmentsOf("http://a.b.c",3,[0,0,0,0,0,0,0,.1,0,-.2,0,5]);
  assert.deepEqual([folded.segments.map(item=>item.text),folded.rest.count,Number(folded.rest.value.toFixed(6))],[["b.","c"],2,.1]);
  // 막대의 양 끝은 눈금의 끝값이고, 정수형 입력은 정수로 바뀐다.
  const {contributionSteps,editedFeatures,linkedTotals,valueAt,valueRatio} = await vite.ssrLoadModule("/src/record-experiment.ts");
  const tally={min:0,max:190,log:true}, gauge={min:-.04,max:10.5,log:false};
  assert.deepEqual([valueAt(0,tally,true),valueAt(1,tally,true),valueRatio(0,tally),valueRatio(190,tally),valueRatio(500,tally)],[0,190,0,1,1]);
  assert.ok([1,7,59,190].every(value=>valueAt(valueRatio(value,tally),tally,true)===value));
  assert.equal(valueAt(valueRatio(8.11,gauge),gauge,false),8.11);
  assert.equal(valueRatio(3,{min:3,max:3,log:false}),0);
  // 항목에서 정해지는 합계는 항목과 함께 바뀌고, 한 기록이라도 어긋나면 따로 둔다.
  const logs=[{total:5,kinds:2,other:9,a:3,b:2},{total:4,kinds:1,other:4,a:0,b:4}];
  const links=linkedTotals(logs,["total","kinds","other"],["a","b"]);
  assert.deepEqual(links.map(({name,kind})=>[name,kind]),[["total","sum"],["kinds","kinds"]]);
  assert.deepEqual(editedFeatures(logs[0],{b:0},links),{total:3,kinds:1,other:9,a:3,b:0});
  assert.deepEqual(linkedTotals(logs.slice(0,1),["total"],["a","b"]),[]);
  // 기여 구간은 행 순서대로 끊기지 않고 이어져 지금 점수에서 끝난다.
  const walk=contributionSteps(-2,{a:.5,b:-.25,c:1},["c","a","none","b"]);
  assert.deepEqual([walk.steps.c,walk.steps.a,walk.steps.none,walk.steps.b,walk.end],
    [{start:-2,end:-1},{start:-1,end:-.5},{start:-.5,end:-.5},{start:-.5,end:-.75},-.75]);
  const {dailyQuery,dayTrace,eventDay,eventWindow,groupDays,groupMinuteQueries,groupMinutes,nearestObservation,differingFeatures, typicalObservation,usualDay} = await vite.ssrLoadModule("/src/observation-days.ts");
  const leak = {start:"2020-05-29T23:30:00+00:00",end:"2020-05-30T06:00:00+00:00"};
  const daily = [["2020-05-28",8600,.5],["2020-05-29",8600,.52],["2020-05-30",8600,.7],["2020-05-31",300,.51],["2020-06-01",8600,.56],["2020-06-02",8600,.54]]
    .map(([date,count,score])=>({date,count,score}));
  assert.equal(eventDay(leak,daily),"2020-05-30");
  assert.deepEqual(eventWindow(leak,"2020-05-29"),{start:1410,end:1440});
  assert.equal(eventWindow(leak,"2020-05-31"),null);
  assert.equal(usualDay(daily,[leak]),"2020-06-02");
  assert.equal(dailyQuery("2020-04-01T00:00:09+00:00","2020-09-01T03:59:50+00:00").get("limit"),"154");
  const interval = (time,mean)=>({start:`2020-06-01T${time}:00+00:00`,end:`2020-06-01T${time}:59.999999+00:00`,score_mean:mean,
    observation:{row_index:0,features:{},anomaly_score:mean,observed_at:`2020-06-01T${time}:30+00:00`}});
  const broken = {items:[interval("10:00",.5),interval("10:01",.6),interval("12:00",.7)]};
  assert.deepEqual(dayTrace(broken,false).map(([,value])=>value),[.5,.6,null,.7]);
  assert.equal(nearestObservation(broken,602).anomaly_score,.6);
  assert.equal(nearestObservation(broken,660),null);
  // 그룹의 평소 하루는 집계한 값이 아니라 중앙값에 가장 가까운 실제 기록이다. 하루에 관측이 여럿이면 비교하지 않는다.
  const active = (date,files,logins,count=1)=>({count,observation:{row_index:0,anomaly_score:.3,observed_at:date,features:{files,logins}}});
  const accountDays = groupDays({items:[active("2022-04-01",0,2),active("2022-04-02",1,2),active("2022-04-03",24003,11),active("2022-04-04",2,40),active("2022-04-05",1,3)]});
  assert.equal(typicalObservation(accountDays,["files","logins"]).observed_at,"2022-04-05");
  assert.equal(groupDays({items:[active("2022-04-01",0,2),active("2022-04-02",1,2,3)]}),null);
  // 강조는 마지막 순위와 차이가 같은 특성을 함께 포함한다. 같은 변화 중 일부만 진하게 표시하지 않는다.
  const counts=(files,links,shares,logins)=>({observed_at:"2022-04-01",anomaly_score:.3,features:{files,links,shares,logins}});
  assert.deepEqual(differingFeatures(counts(0,0,0,2),counts(190,3,3,2),["logins","links","shares","files"],2,true),["files","links","shares"]);
  assert.deepEqual(differingFeatures(counts(0,0,0,2),counts(190,3,3,2),["logins","links","shares","files"],2),["files","links"]);
  // 호스트의 1분 기록은 집계되지 않는 구간으로 나누어 모두 읽고, 한 분에 관측이 여럿이면 비교하지 않는다.
  const spans = groupMinuteQueries("192.168.10.50","2017-07-04");
  assert.deepEqual(spans.map(query=>[query.get("start"),query.get("end")]),[
    ["2017-07-04T00:00:00Z","2017-07-04T07:59:59.999999Z"],["2017-07-04T08:00:00Z","2017-07-04T15:59:59.999999Z"],
    ["2017-07-04T16:00:00Z","2017-07-04T23:59:59.999999Z"]]);
  assert.ok(spans.every(query=>query.get("group_value")==="192.168.10.50"&&Number(query.get("limit"))>=480));
  const counted = (time,count=1)=>({count,observation:{row_index:0,anomaly_score:.5,observed_at:`2017-07-04T${time}+00:00`,features:{}}});
  assert.equal(groupMinutes([{items:[counted("07:59:00")]},{items:[counted("08:00:00"),counted("08:01:00")]}]).length,3);
  assert.equal(groupMinutes([{items:[counted("08:00:00",2)]}]),null);
  assert.equal(groupMinutes([{items:[counted("08:00:00"),counted("08:00:30")]}]),null);
  console.log("Navigation and input behavior: passed");
} finally {
  await vite.close();
}
