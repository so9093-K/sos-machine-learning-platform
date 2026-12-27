import { groupFeatures, featureOverviewNames } from "./feature-presentation";
import type { ModelRevision } from "./types";

export const DEFAULT_INTEREST_COUNT = 6;

/** 주제별 특성 묶음의 대표 항목을 제안한다. 중요도나 점수 기여도의 추정이 아니다. */
export function playgroundSummaryNames(model: ModelRevision, topicId?: string | null, count = DEFAULT_INTEREST_COUNT): string[] {
  const groups = groupFeatures(Object.fromEntries(model.features.map(name => [name, null])), topicId);
  // 한 묶음의 모든 항목보다 다양한 관측 측면을 우선한다.
  const names = featureOverviewNames(model.features,topicId).slice(0,count);
  for (let index = 0; names.length < count && groups.some(group => group.entries.length > index); index++) {
    for (const group of groups) {
      const item = group.entries[index];
      if (item && !names.includes(item[0])) names.push(item[0]);
      if (names.length === count) break;
    }
  }
  return names;
}

