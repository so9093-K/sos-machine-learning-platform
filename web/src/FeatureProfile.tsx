import { useState } from "react";
import { groupFeatures } from "./FeatureGroups";
import { activityFeatureLabel } from "./ActivityFeatureLabels";
import { formatFeatureValue } from "./feature-format";
import type { ModelRevision } from "./types";

type Range = { min: number; p10: number; p50: number; p90: number; max: number };
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);


/** 실제 학습 때 기록한 분위수만 쓴다. 중앙값만 있는 판본에서 분포를 추정하지 않는다. */
export function trainingFeatureRanges(model: ModelRevision): Record<string, Range> | null {
  const profile = model.runtime.feature_training_profile as {
    method?: unknown; input_space?: unknown; row_count?: unknown; sample_rows?: unknown; features?: Record<string, Range>;
  } | undefined;
  const quantitiesVisible = model.creation_evidence_visible !== false;
  if (!profile || !["linear_quantiles_v1", "sampled_linear_quantiles_v1"].includes(String(profile.method)) || profile.input_space !== "model_input_after_preprocessing" || !profile.features) return null;
  if (quantitiesVisible && (!finite(profile.row_count) || !Number.isInteger(profile.row_count) || profile.row_count < 1)) return null;
  if (quantitiesVisible && profile.method === "sampled_linear_quantiles_v1" &&
      (!finite(profile.row_count) || !finite(profile.sample_rows) || !Number.isInteger(profile.sample_rows) ||
       profile.sample_rows < 1 || profile.sample_rows >= profile.row_count)) return null;
  if (!model.features.every(name => {
    const row = profile.features?.[name];
    return row && [row.min, row.p10, row.p50, row.p90, row.max].every(finite) &&
    row.min <= row.p10 && row.p10 <= row.p50 && row.p50 <= row.p90 && row.p90 <= row.max;
  })) return null;
  return profile.features;
}

function referenceMedian(model: ModelRevision, name: string): number | null {
  const values = model.runtime.feature_reference_medians;
  const value = Array.isArray(values) ? values[model.features.indexOf(name)] : null;
  return finite(value) ? value : null;
}

/** 구간 밖 여부와 학습 기준 대비 차이로 고른다. 관측값 자체로 차이를 나누지 않는다. */
export function profileFeatureNames(model: ModelRevision, values: Record<string, number | null>, limit = 6): string[] {
  const ranges = trainingFeatureRanges(model);
  const priority = (name: string) => model.features.indexOf(name);
  const ranked = model.features.map(name => {
    const value = values[name];
    const median = ranges?.[name].p50 ?? referenceMedian(model, name);
    const range = ranges?.[name];
    const valid = finite(value) && median !== null;
    const difference = valid ? Math.abs(value - median) : 0;
    // 고정 구간에서는 학습 중앙값 대비 변화율을 쓴다. 큰 관측값이 자기 차이를 축소하지 않게 한다.
    const scale = range && range.p90 > range.p10 ? range.p90 - range.p10 : Math.abs(median ?? 0);
    return { name, outside: Boolean(range && valid && (value < range.p10 || value > range.p90)),
      // 폭도 중앙값도 0이면 배수는 정의되지 않는다. 0에서 벗어난 값끼리는 기존 표시 순서를 쓴다.
      zeroReferenceChange: scale === 0 && difference > 0,
      distance: scale > 0 ? difference / scale : 0 };
  });
  return ranked.sort((a, b) => {
    if (a.outside !== b.outside) return a.outside ? -1 : 1;
    if (a.zeroReferenceChange !== b.zeroReferenceChange) return a.zeroReferenceChange ? -1 : 1;
    if (a.distance !== b.distance) return a.distance > b.distance ? -1 : 1;
    return priority(a.name) - priority(b.name);
  }).slice(0, limit).map(item => item.name);
}

/** 관측값의 입력 특성을 학습 구간과 비교하고 묶음별로 탐색한다. */
export function FeatureProfile({ model, values }: {
  model: ModelRevision; values: Record<string, number | null>;
}) {
  const ranges = trainingFeatureRanges(model);
  const profile = model.runtime.feature_training_profile as { method?: string } | undefined;
  const sampled = ranges !== null && profile?.method === "sampled_linear_quantiles_v1";
  const [group, setGroup] = useState("overview");
  const [expanded, setExpanded] = useState(false);
  const groups = groupFeatures(values);
  const ranked = profileFeatureNames(model, values, model.features.length);
  const groupNames = groups.find(item => item.id === group)?.entries.map(([name]) => name);
  const names = groupNames ? ranked.filter(name => groupNames.includes(name)) : ranked;
  const selected = expanded ? names : names.slice(0, 4);
  return <section className="feature-profile" aria-label="입력 특성과 학습 데이터 비교">
    <div className="feature-profile-heading"><h4>관측 특성</h4><span className="muted">{model.features.length}개</span></div>
    <div className="pg-feature-groups" role="group" aria-label="관측 특성 묶음">
      <button type="button" className="ghost" aria-pressed={group === "overview"} onClick={() => { setGroup("overview"); setExpanded(false); }}>차이가 큰 특성</button>
      {groups.map(item => <button key={item.id} type="button" className="ghost" aria-pressed={group === item.id}
        onClick={() => { setGroup(item.id); setExpanded(false); }}>{item.title}</button>)}
    </div>
    <p className="hint">{ranges ? "학습 P10–P90 구간과 비교" + (sampled ? " · 표본 기준" : "") : "학습 중앙값과 비교"} · 모델 중요도 순위는 아닙니다.</p>
    <div className="feature-profile-rows">{selected.map(name => {
      const value = values[name], range = ranges?.[name], reference = referenceMedian(model, name);
      const median = range?.p50 ?? reference;
      const span = range ? range.p90 - range.p10 : 0;
      const padding = span > 0 ? span / 4 : Math.max(Math.abs(median ?? 0) / 10, 1);
      const low = range ? range.p10 - padding : 0;
      const width = span + padding * 2;
      const position = (number: number) => Math.max(1, Math.min(99, (number - low) / width * 100));
      const direction = range && finite(value) ? value < range.p10 ? -1 : value > range.p90 ? 1 : 0 : 0;
      return <div className="feature-profile-row" key={name}>
        <div className="feature-profile-feature"><strong title={name}>{activityFeatureLabel(name)}</strong>
          <strong className="feature-profile-value" title={finite(value) ? String(value) : undefined}>{finite(value) ? formatFeatureValue(name, value) : "결측값"}</strong></div>
        {range && <div className="feature-profile-scale" role="img" aria-label={`${activityFeatureLabel(name)} · P10 ${range.p10}, P50 ${range.p50}, P90 ${range.p90}, 현재 ${finite(value) ? value : "결측"}`}>
          <span className="feature-profile-band" style={{ left: position(range.p10) + "%", width: span / width * 100 + "%" }} />
          <span className="feature-profile-median" style={{ left: position(range.p50) + "%" }} />
          {finite(value) && <span className={"feature-profile-dot" + (direction ? direction < 0 ? " outside-low" : " outside-high" : "")} style={{ left: position(value) + "%" }} />}
        </div>}
        <div className="feature-profile-quantiles">
          {range ? <><span>P10 {formatFeatureValue(name, range.p10)}</span><span>P90 {formatFeatureValue(name, range.p90)}</span></>
            : <span>학습 기준 {reference === null ? "기록 없음" : formatFeatureValue(name, reference)}</span>}
          {direction !== 0 && <strong className="range-outside">{direction < 0 ? "P10 미만" : "P90 초과"}</strong>}
        </div>
      </div>;
    })}</div>
    {names.length > 4 && <button className="ghost" type="button" onClick={() => setExpanded(value => !value)}>{expanded ? "간단히 보기" : `이 묶음의 ${names.length}개 특성 보기`}</button>}
  </section>;
}
