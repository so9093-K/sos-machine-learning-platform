import {formatObservedAt} from "./display-format";
import type {ScoringResult} from "./types";

type Context = {observed_at?: string|null; observation_group?: string|null; row_index?:number};
type Summary = ScoringResult["score_summary"];

/** 저장 결과의 실제 날짜와 그룹을 함께 표시하며 행 번호는 보조 식별자다. */
export function observationContextLabel(row:Context, summary:Summary):string {
  const groupLabel=summary.observation_group_label??summary.observation_group_column;
  const parts=[
    row.observed_at ? formatObservedAt(row.observed_at,summary.observation_time_kind) : "",
    groupLabel && row.observation_group!==undefined ? groupLabel+" · "+(row.observation_group??"결측") : "",
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : row.row_index!==undefined ? "결과 행 #"+row.row_index.toLocaleString("ko-KR") : "관측값";
}
