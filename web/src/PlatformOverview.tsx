/** 서비스의 목적과 사용 흐름을 소개한다. 자원 목록이나 작업 이력을 복제하지 않는다. */
import { ArrowRight, Boxes, Database, ChartNoAxesCombined, Workflow } from "lucide-react";
import { topicGuides, taskGuides } from "./ModelLabGuide";
import type { AnalysisTopic } from "./types";
import type { WorkspaceTab } from "./PlatformNavigation";
import "./platform-overview.css";

export function PlatformOverview({ brandName, topics, canViewModels, onNavigate, onOpenTopic }: {
  brandName: string; topics: readonly AnalysisTopic[] | null; canViewModels: boolean;
  onNavigate: (tab: WorkspaceTab) => void; onOpenTopic: (id: string) => void;
}) {
  return <div className="service-overview">
    <section className="service-intro">
      <div className="service-intro-content">
        <span className="service-eyebrow"><Workflow size={16} aria-hidden="true"/> {brandName} · Machine Learning Platform</span>
        <h2>데이터에서 패턴을 발견하고<br/>모델을 실제 분석에 활용합니다.</h2>
        <p>데이터 탐색부터 모델 적용, 관측값 분석과 판정 기준 설정까지 하나의 작업 공간에서 연결합니다.</p>
        <div className="service-intro-actions">
          {canViewModels && <button type="button" onClick={()=>onNavigate("ml")}>모델 탐색 <ArrowRight size={16} aria-hidden="true"/></button>}
          <button type="button" className="secondary" onClick={()=>onNavigate("understanding")}>데이터 탐색 <ArrowRight size={16} aria-hidden="true"/></button>
        </div>
      </div>
      <div className="service-diagram" aria-label="데이터에서 모델을 거쳐 분석 결과로 연결">
        <div><Database size={24} aria-hidden="true"/><span>데이터</span><small>탐색 · 준비</small></div>
        <ArrowRight size={18} aria-hidden="true"/>
        <div><Boxes size={24} aria-hidden="true"/><span>모델</span><small>입출력 · 적용</small></div>
        <ArrowRight size={18} aria-hidden="true"/>
        <div><ChartNoAxesCombined size={24} aria-hidden="true"/><span>분석 결과</span><small>탐색 · 해석</small></div>
      </div>
    </section>
    {canViewModels && topics && topics.length > 0 && <section className="service-topics">
      <header><h3>분석 주제</h3><p>해결하려는 문제에 맞는 모델과 활용 방법</p></header>
      <div className="service-topic-grid">
        {topics.map(topic=><button type="button" className="surface-button service-topic" key={topic.id} onClick={()=>onOpenTopic(topic.id)}>
          <div><span className="service-eyebrow">{taskGuides[topic.task_type]?.title ?? topic.task_type}</span>
            <h4>{topic.name}</h4><p>{topicGuides[topic.id]?.summary ?? taskGuides[topic.task_type]?.summary ?? "모델의 입력과 결과를 탐색합니다."}</p></div><ArrowRight size={20} aria-hidden="true"/>
        </button>)}
      </div>
    </section>}
  </div>;
}
