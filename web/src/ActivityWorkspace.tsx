import type { ReactNode } from "react";
import { MLActivityPanel } from "./MLActivityPanel";
import type { AnalysisTopic, Dataset } from "./types";
import type { MLResourceKind } from "./PlatformNavigation";

export type ActivityView = "data" | "ml";

/** 데이터 작업과 모델 적용 작업을 작업 맥락별로 나눠 보인다. 조회·취소는 모두 공통 Job API를 쓴다. */
export function ActivityWorkspace({ active, onChange, onOpenResource, onOpenExperiment, datasets, topics, canCancel, selectedMLJobId, onSelectMLJob, children }: {
  active: ActivityView;
  onChange: (view: ActivityView) => void;
  onOpenExperiment: (modelId: string, jobId: string) => void;
  onOpenResource: (kind: MLResourceKind, id: string) => void;
  datasets: Dataset[];
  topics: readonly AnalysisTopic[] | null;
  canCancel: boolean;
  selectedMLJobId?: string;
  onSelectMLJob: (id: string) => void;
  children: ReactNode;
}) {
  return <div className="platform-activity">
    <nav className="activity-scope-nav" aria-label="작업 이력 종류">
      <button type="button" aria-current={active === "data" ? "page" : undefined}
        className="secondary" onClick={() => onChange("data")}>
        데이터·탐색 작업
      </button>
      <button type="button" aria-current={active === "ml" ? "page" : undefined}
        className="secondary" onClick={() => onChange("ml")}>
        모델 적용 작업
      </button>
    </nav>
    {active === "data" ? children :
      <MLActivityPanel onOpenExperiment={onOpenExperiment} onOpenResource={onOpenResource} canCancel={canCancel}
        datasets={datasets} topics={topics} selectedJobId={selectedMLJobId} onSelectJob={onSelectMLJob} />}
  </div>;
}
