import { useState } from "react";
import { exampleValues, type LatestPlaygroundRun } from "./playground-input-contract";
import { formatPlaygroundScore } from "./PlaygroundResult";
import type { ModelRevision, ServingEndpoint } from "./types";

type Step = { title: string; result: string; command: string; note?: string };
type Flow = "online" | "dataset";

function CodeBlock({ code, label }: { code: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return <div className="api-code">
    <pre aria-label={label}><code>{code}</code></pre>
    <button type="button" className="ghost" onClick={() => {
      void navigator.clipboard?.writeText(code).then(() => {
        setCopied(true); setTimeout(() => setCopied(false), 1500);
      }).catch(() => setCopied(false));
    }}>{copied ? "복사됨" : "복사"}</button>
  </div>;
}

/** 온라인 추론 예시 입력의 출처. 실제로 계산한 입력 → 학습 기준값 → 값 없는 형식 순서로 고른다.
 *  기준값이 없는 모델에 임의 값을 채워 실행 가능한 예시처럼 보이지 않게 한다.
 */
function exampleInput(model: ModelRevision, lastRun?: LatestPlaygroundRun) {
  const target = model.runtime.regression?.target;
  if (lastRun) return {
    features: Object.fromEntries(model.features.map(name => [name, lastRun.features[name] ?? null])),
    source: `마지막 계산 입력 · ${target ? `${target.label} ${Math.round(lastRun.score).toLocaleString("ko-KR")}${target.unit}`
      : `${model.output_type === "binary_classification_v1" ? "대상 클래스 점수" : "이상 점수"} ${formatPlaygroundScore(lastRun.score)}`}. ` +
      "선택한 버전으로 같은 입력을 외부 서비스에서 사용할 수 있습니다.",
  };
  if (model.playground_input_kind === "url") return {
    features: Object.fromEntries(model.features.map(name => [name, "https://example.org"])),
    source: "예시 URL 문자열을 실제 입력으로 바꾸어 요청합니다.",
  };
  const reference = exampleValues(model);
  if (reference) return {
    features: Object.fromEntries(model.features.map(name => [name, Number(reference[name])])),
    source: "예시 입력 · 학습 중앙값 기반(정수 항목 반올림)",
  };
  return {
    features: null,
    source: "이 모델에는 학습 기준값 기록이 없어 값을 채우지 않았습니다. <값>을 실제 숫자로 바꾸거나, " +
      "값 직접 입력에서 계산하면 그 입력으로 채워집니다.",
  };
}

/** Endpoint가 지금 이 판본으로 요청을 처리한다. 전환 대상으로만 준비 중이면 아직 다른 판본이 계산한다. */
export function servesModel(endpoint: ServingEndpoint | null, modelId: string): boolean {
  return Boolean(endpoint?.ready && endpoint.active_model_revision_id === modelId);
}

/** 화면에서 해본 계산을 외부 시스템에서 같은 계약으로 요청하는 방법.
 *
 *  한 건씩 바로 받는 온라인 추론(서빙 Endpoint)과 Dataset 전체 점수(비동기 Job)를 안내한다.
 *  선택한 모델의 Endpoint, 입력 구조가 확인된 Dataset ID, 값 직접 입력에서 계산한 입력을 채운다.
 */
export function ModelApiUsage({ model, datasetId, lastRun, endpoint, endpointError, onRecheckEndpoint }: {
  model: ModelRevision; datasetId?: string; lastRun?: LatestPlaygroundRun;
  /** 이 판본을 서빙하거나 이 판본으로 전환 중인 Endpoint. 없으면 온라인 API가 아직 없다. */
  endpoint: ServingEndpoint | null;
  /** Endpoint 상태를 확인하지 못한 이유. */
  endpointError: string;
  onRecheckEndpoint: () => void;
}) {
  const [flow, setFlow] = useState<Flow>("online");
  const origin = typeof window === "undefined" ? "http://127.0.0.1:9601" : window.location.origin;
  const auth = `-H "Authorization: Bearer $SOS_TOKEN"`;
  const input = exampleInput(model, lastRun);
  const ready = servesModel(endpoint, model.id);
  const onlineBody = input.features ? JSON.stringify({ expected_model_revision_id: model.id, inputs: [input.features] })
    : `{"expected_model_revision_id": "${model.id}", "inputs": [{${model.features.map(name => `"${name}": <값>`).join(", ")}}]}`;
  const onlineSteps: Step[] = endpoint ? [
    { title: "온라인 추론 요청", result: `관측값마다 모델 입력 특성 ${model.features.length}개를 보냅니다(한 번에 최대 100건). ${input.source}`,
      command: `curl -X POST "$SOS_API/api/serving/endpoints/${endpoint.id}/predict" ${auth} \\\n` +
        `  -H "Content-Type: application/json" \\\n  -d '${onlineBody.replaceAll("'", "'\\''")}'`,
      note: model.runtime.regression ? `outputs[i].predicted_value: 관측별 ${model.runtime.regression.target.label} 예측값(${model.runtime.regression.target.unit}). include_contributions를 true로 보내면 예측 설명 포함.`
        : model.output_type === "binary_classification_v1" ? "outputs[i].positive_score · predicted_class: 클래스 점수 및 분류 결과." : "outputs[i].anomaly_score: 관측별 이상 점수. model_revision_id: 모델 버전. 실시간 추론 응답." },
  ] : [];
  const datasetSteps: Step[] = [
    { title: "데이터 등록", result: "응답의 id가 데이터셋 ID입니다. 이미 등록한 데이터셋이면 건너뜁니다.",
      command: `curl -X POST "$SOS_API/api/datasets/files" ${auth} \\\n  -F "file=@data.parquet"` },
    { title: "데이터 분석 요청", result: "첫 줄은 새 요청의 키를 생성합니다(Python 3 필요). 응답을 받지 못했다면 키를 유지한 채 curl 부분만 다시 실행합니다. 데이터셋이나 요청 조건을 바꾸면 새 키를 생성합니다. 응답의 id로 진행 상태를 확인합니다.",
      command: `SOS_SCORING_KEY=$(python3 -c 'import uuid; print(uuid.uuid4())')\ncurl -X POST "$SOS_API/api/ml/scoring/jobs" ${auth} \\\n  -H "Idempotency-Key: $SOS_SCORING_KEY" -H "Content-Type: application/json" \\\n` +
        `  -d "{\\"model_revision_id\\": \\"${model.id}\\", \\"dataset_id\\": \\"${datasetId || "$DATASET_ID"}\\"}"`,
      note: datasetId ? undefined : "$DATASET_ID에는 이 모델의 입력 조건과 맞는 데이터셋의 ID를 넣습니다." },
    { title: "완료 확인", result: "status가 Succeeded이면 result.scoring_result_id로 결과를 조회합니다.",
      command: `curl "$SOS_API/api/jobs/$JOB_ID" ${auth}` },
    { title: "점수 상위 관측 조회", result: "items는 모델 점수가 높은 순서이며 관측의 입력값과 관측 시각을 함께 줍니다. next_cursor로 다음 페이지를 받습니다.",
      command: `curl "$SOS_API/api/ml/scoring/results/$RESULT_ID/observations?limit=25" ${auth}` },
  ];
  const steps = flow === "online" ? onlineSteps : datasetSteps;
  return <details className="panel playground-details api-usage">
    <summary>서비스 연동 · API 요청 예시</summary>
    <p className="hint">직접 입력한 값은 온라인 추론으로, 전체 데이터는 분석 작업으로 요청합니다.</p>
    <div className="api-usage-flows" role="group" aria-label="연결 방식">
      <button type="button" className="secondary" aria-pressed={flow === "online"}
        onClick={() => setFlow("online")}>온라인 추론</button>
      <button type="button" className="secondary" aria-pressed={flow === "dataset"}
        onClick={() => setFlow("dataset")}>전체 데이터 분석</button>
    </div>
    {flow === "online" && !endpoint && <div className="api-online-state">
      <p className="muted" role={endpointError ? "alert" : undefined}>{endpointError
        ? `온라인 API 상태를 확인하지 못했습니다. ${endpointError}`
        : "이 모델은 아직 온라인 API로 배포되지 않았습니다. 모델 공급 과정에서 배포되면 이곳에서 호출 방법과 실제 요청을 제공합니다. " +
          "전체 데이터 분석은 API로 요청할 수 있습니다."}</p>
      <button type="button" className="secondary" onClick={onRecheckEndpoint}>다시 확인</button>
    </div>}
    {flow === "online" && endpoint && !ready && <p className="muted" role="status">
      온라인 API 준비 중</p>}
    {steps.length > 0 && <>
      <CodeBlock label="API 접속 정보" code={`export SOS_API="${origin}"\nexport SOS_TOKEN="<발급받은 토큰>"`} />
      <ol className="api-steps">{steps.map(step => <li key={step.title}>
        <strong>{step.title}</strong>
        <CodeBlock label={step.title} code={step.command} />
        <p className="hint">{step.result}{step.note ? ` ${step.note}` : ""}</p>
      </li>)}</ol>
    </>}
    <a className="api-reference-link" href="/docs" target="_blank" rel="noreferrer">API Reference · 요청·응답 전체 형식 ↗</a>
  </details>;
}
