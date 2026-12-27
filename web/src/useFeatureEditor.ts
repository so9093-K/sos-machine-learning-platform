import { useEffect, useRef, useState } from "react";
import { jsonPost } from "./api";
import { createStep, needsTimeOrder, type FeatureStep } from "./feature-utils";
import type { FeaturePreviewResult, Preview } from "./types";

/** Feature 편집 초안과 변환 미리보기의 유일한 소유자. 탭 이동에도 보존한다. */
export function useFeatureEditor({
  datasetId, revision, preview, modelId, onError, withFeedback,
}: {
  datasetId: string;
  revision: number;
  preview: Preview | null;
  modelId?: string;
  onError: (cause: unknown) => void;
  withFeedback: (action: () => Promise<void>) => Promise<void>;
}) {
  const [steps, setSteps] = useState<FeatureStep[]>([]);
  const [editingStep, setEditingStep] = useState<number | null>(null);
  const [lagPeriods, setLagPeriods] = useState(1);
  const [rollingWindow, setRollingWindow] = useState(3);
  const [op, setOp] = useState("filter_not_null");
  const [column, setColumn] = useState("");
  const [value, setValue] = useState("");
  const [orderBy, setOrderBy] = useState("");
  const [groupBy, setGroupBy] = useState<string[]>([]);
  const [chosenColumns, setChosenColumns] = useState<string[]>([]);
  const [previewResult, setPreviewResult] = useState<{ signature: string; data: FeaturePreviewResult } | null>(null);
  // 데이터 전환·새로고침 또는 편집 중 돌아온 요청 결과는 폐기한다.
  const activeSignature = useRef("");
  useEffect(() => {
    setPreviewResult(null); setSteps([]); setEditingStep(null);
    setColumn(""); setOrderBy(""); setGroupBy([]); setChosenColumns([]);
  }, [datasetId]);
  const transform = {
    steps,
    ...(needsTimeOrder(steps) && orderBy ? { order_by: orderBy } : {}),
    ...(needsTimeOrder(steps) && groupBy.length ? { group_by: groupBy } : {}),
  };
  // 늦게 돌아온 변환 응답도 원본과 실제 Recipe가 일치할 때만 보인다.
  const signature = JSON.stringify({ dataset_id: datasetId, revision, transform, modelId });
  activeSignature.current = signature;
  const featurePreview = previewResult?.signature === signature ? previewResult.data : null;
  function addStep() {
    try {
      const next = createStep(op, column, value, preview?.schema[column],
        op === "lag" ? lagPeriods : op === "rolling_mean" ? rollingWindow : undefined,
        chosenColumns);
      setSteps(existing => editingStep === null ? [...existing, next]
        : existing.map((step, index) => index === editingStep ? next : step));
      setEditingStep(null); setPreviewResult(null); onError(null);
    } catch (e) { onError(e); }
  }
  /** 화면이 계산한 단계 묶음을 순서대로 덧붙인다. 한도 확인은 호출자가 한다. */
  function appendSteps(next: FeatureStep[]) {
    if (!next.length) return;
    setSteps(existing => [...existing, ...next]);
    setEditingStep(null); setPreviewResult(null); onError(null);
  }
  function editStep(index: number) {
    const step = steps[index];
    if (!step) return;
    setEditingStep(index);
    setOp(step.op); setColumn(step.column ?? "");
    setValue(step.op === "rename" ? step.alias ?? "" : step.value == null ? "" : String(step.value));
    setLagPeriods(step.periods ?? 1); setRollingWindow(step.window ?? 3);
    setChosenColumns(step.columns ?? []);
  }
  function moveStep(index: number, direction: -1 | 1) {
    const destination = index + direction;
    if (destination < 0 || destination >= steps.length) return;
    setSteps(current => {
      const copy = [...current];
      [copy[index], copy[destination]] = [copy[destination], copy[index]];
      return copy;
    });
    setEditingStep(null); setPreviewResult(null);
  }
  function deleteStep(index: number) {
    setSteps(current => current.filter((_, i) => i !== index));
    setEditingStep(null); setPreviewResult(null);
  }
  async function previewFeatures() {
    if (!datasetId || steps.length === 0) return;
    if (needsTimeOrder(steps) && !orderBy) {
      onError("Lag와 Rolling 변환에는 정렬 컬럼을 지정해야 합니다."); return;
    }
    await withFeedback(async () => {
      try {
        const data = await jsonPost<FeaturePreviewResult>("/api/features/preview",
          { dataset_id: datasetId, transform, ...(modelId ? {model_revision_id:modelId} : {}) });
        if (activeSignature.current === signature) {
          setPreviewResult({ signature, data });
        }
      } catch (error) {
        // 이전 Dataset·Recipe·재조회 판본에 속한 실패도 현재 오류로 보이지 않는다.
        if (activeSignature.current === signature) throw error;
      }
    });
  }
  return {
    steps, editingStep, lagPeriods, setLagPeriods, rollingWindow, setRollingWindow,
    op, setOp, column, setColumn, value, setValue, orderBy, setOrderBy,
    groupBy, setGroupBy, chosenColumns, setChosenColumns, transform,
    featurePreview, addStep, appendSteps, editStep, moveStep, deleteStep,
    cancelEdit: () => setEditingStep(null), previewFeatures,
  };
}
