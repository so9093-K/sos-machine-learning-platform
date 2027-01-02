// 화면으로는 알아채기 어려운 결함만 확인한다: 단위 변환, 다른 관측의 결과 혼용, 기여도의 합, HTML 삽입.
import assert from "node:assert/strict";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";

const vite = await createServer({
  configFile: false, plugins: [react()], optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true }, appType: "custom",
});
const load = path => vite.ssrLoadModule("/src/" + path);

try {
  // 표시 단위로 입력해도 모델에는 원본 단위의 정확한 값을 전달한다.
  const { shiftDecimal } = await load("PlaygroundNumericInput.tsx");
  assert.equal(shiftDecimal("1.001", 3), "1001");
  assert.equal(shiftDecimal(shiftDecimal("9007199254740991", -3), 3), "9007199254740991");

  // 저장 관측은 같은 모델의 입력으로만 쓰고, 고친 입력에는 저장된 점수를 넘기지 않는다.
  const { recordInput, scoredObservationInput } = await load("playground-input-contract.ts");
  const model = { id: "model-a", features: ["a", "b"], runtime: { feature_dtypes: ["Float64", "Int32"] } };
  const reference = { id: "result-a", model_revision_id: "model-a", dataset_id: "data-a", row_count: 1, score_summary: {}, feature_names: ["a", "b"] };
  const row = { row_index: 0, anomaly_score: .7, features: { a: 1, b: 3 }, observed_at: "2026-01-01T00:00:00+00:00" };
  assert.equal(scoredObservationInput({ ...model, id: "other" }, reference, row), null);
  assert.equal(recordInput(model, reference, row, undefined, null).originalScore, .7);
  assert.equal(recordInput(model, reference, row, undefined, { a: 1, b: 4 }).originalScore, null);

  // 다른 관측이나 입력의 설명을 현재 결과에 적용하지 않는다.
  const { shapDataForTarget, SHAP_METHOD } = await load("explanation-contract.ts");
  const source = { scoring_result_id: "score-v1", row_index: 7 };
  const job = { id: "job-v1", kind: "ml_explain", spec: { ...source, method: SHAP_METHOD }, result: { explanation_result_id: "explanation-v1" } };
  const explanation = { ...source, id: "explanation-v1", job_id: job.id, model_revision_id: "model-v1", method: SHAP_METHOD,
    output: { model_output: "negative_sklearn_score_samples", baseline_score: .4, score: .6,
      feature_contributions: [{ feature: "a", actual_value: 3, reference_median: 1, shap_value: .2, missing_imputed: false }] } };
  const target = { source, modelRevisionId: "model-v1", scoreScale: "negative_sklearn_score_samples", score: .6, features: { a: 3 } };
  assert.ok(shapDataForTarget(explanation, job, target));
  assert.equal(shapDataForTarget(explanation, job, { ...target, source: { ...source, row_index: 8 } }), null);
  assert.equal(shapDataForTarget(explanation, job, { ...target, features: { a: 4 } }), null);

  // 예측 설명의 구간은 빠지거나 겹치지 않고 지금 점수에서 끝난다.
  const { contributionSteps, editedFeatures, linkedTotals } = await load("record-experiment.ts");
  assert.deepEqual(contributionSteps(-2, { a: .5, b: -.25 }, ["a", "b"]), { steps: { a: { start: -2, end: -1.5 }, b: { start: -1.5, end: -1.75 } }, end: -1.75 });
  const { addressSegments } = await load("address-parts.ts");
  const { segments, rest } = addressSegments("http://a.b.c", [0, 0, 0, 0, 0, 0, 0, .1, 0, -.2, 0, 5], 3);
  assert.equal((segments.reduce((total, item) => total + item.value, rest.value)).toFixed(6), "4.900000");

  // 항목에서 정해지는 합계 입력은 항목과 함께 바뀐다.
  const records = [{ total: 5, kinds: 2, a: 3, b: 2 }, { total: 4, kinds: 1, a: 0, b: 4 }];
  assert.deepEqual(editedFeatures(records[0], { b: 0 }, linkedTotals(records, ["total", "kinds"], ["a", "b"])), { total: 3, kinds: 1, a: 3, b: 0 });

  const { escapeSensitivityTooltipText } = await load("FeatureSensitivity.tsx");
  assert.equal(escapeSensitivityTooltipText('<img src=x onerror="test()">'), "&lt;img src=x onerror=&quot;test()&quot;&gt;");
  console.log("Core checks: passed");
} finally {
  await vite.close();
}
