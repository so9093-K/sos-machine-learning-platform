import type { ReactNode } from "react";
import { MLActivityPanel } from "./MLActivityPanel";
import type { Dataset } from "./types";
import type { MLResourceKind } from "./PlatformNavigation";

type ActivityView = "data" | "ml";

/** 데이터 작업과 모델 적용 작업을 작업 맥락별로 나눠 보인다. 조회·취소는 모두 공통 Job API를 쓴다. */
type ActivityProps = { onChange: (view: ActivityView) => void } & (
  { active: "data"; children: ReactNode } |
  { active: "ml"; onOpenExperiment: (modelId: string, jobId: string) => void;
    onOpenResource: (kind: MLResourceKind, id: string) => void; datasets: Dataset[];
    canCancel: boolean; canManageModel?:boolean; selectedMLJobId?: string; onSelectMLJob: (id: string) => void }
);

export function ActivityWorkspace(props: ActivityProps) {
  const { active, onChange } = props;
  return <div className="platform-activity">
    <nav className="activity-scope-nav" aria-label="작업 이력 종류">
      <button type="button" aria-current={active === "data" ? "page" : undefined}
        className="secondary" onClick={() => onChange("data")}>
        데이터·탐색 작업
      </button>
      <button type="button" aria-current={active === "ml" ? "page" : undefined}
        className="secondary" onClick={() => onChange("ml")}>
        모델 작업
      </button>
    </nav>
    {props.active === "data" ? props.children :
      <MLActivityPanel onOpenExperiment={props.onOpenExperiment} onOpenResource={props.onOpenResource} canCancel={props.canCancel} canManageModel={props.canManageModel}
        datasets={props.datasets} selectedJobId={props.selectedMLJobId} onSelectJob={props.onSelectMLJob} />}
  </div>;
}
