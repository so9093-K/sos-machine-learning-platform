import { useState } from "react";
import { ExternalLink } from "lucide-react";
import { PublicDataImport } from "./PublicDataImport";
import type { TopicGuide } from "./ModelLabGuide";
import { dagsterUrl, isLocalOperatorHost } from "./operator-tools";
import type { Dataset } from "./types";

/** 제공 모델이 없는 주제의 첫 화면. 주제의 목적, 사용할 수 있는 공개 데이터, 모델이 연결되는 경로를 보인다.
 *
 *  가져오기 카탈로그에 원본이 있는 주제는 이 화면에서 등록하고, 없는 주제는 안내가 소유한 원본 정보를 보인다.
 */
export function TopicStart({ topicId, summary, guide, canImport, canProduce, onRefresh, onDatasetRegistered,
  onOpenDataset, onOpenData }: {
  topicId: string;
  summary: string;
  guide?: TopicGuide;
  canImport: boolean;
  canProduce: boolean;
  onRefresh: () => void;
  onDatasetRegistered: (dataset: Dataset) => void;
  onOpenDataset: (datasetId: string) => void;
  onOpenData: () => void;
}) {
  const [registered, setRegistered] = useState<Dataset | null>(null);
  const source = guide?.publicData;
  return <div className="topic-start">
    <p className="guide-lead">{summary}</p>
    {guide && <section className="guide-section" aria-labelledby="topic-start-uses">
      <h2 id="topic-start-uses">활용</h2>
      <ul className="experience-guide-list">{guide.uses.map(item =>
        <li key={item.title}><strong>{item.title}</strong><p>{item.text}</p></li>)}</ul>
      <p className="muted">입력 · {guide.input.summary}</p>
      {guide.input.steps && <details className="guide-reference"><summary>입력 준비 순서</summary>
        <ul className="experience-guide-list">{guide.input.steps.map(item =>
          <li key={item.title}><strong>{item.title}</strong><p>{item.text}</p></li>)}</ul></details>}
    </section>}
    <section className="guide-section" aria-labelledby="topic-start-data">
      <div className="topic-start-heading"><h2 id="topic-start-data">공개 데이터</h2>
        <button type="button" className="ghost" onClick={onOpenData}>등록된 데이터 탐색 →</button></div>
      {registered && <p role="status" className="topic-start-registered">등록 완료 · {registered.name}
        <button type="button" className="secondary" onClick={() => onOpenDataset(registered.id)}>데이터 탐색 →</button></p>}
      {source ? <div className="public-source">
        <strong>{source.title}</strong>
        <p className="hint">{source.text}</p>
        <p className="hint">이용 조건 · {source.terms}</p>
        <p className="hint">준비 · 원본을 <code>{source.script}</code>로 변환해 데이터 탐색에서 파일로 등록</p>
        <a href={source.url} target="_blank" rel="noopener noreferrer">원본 제공처 <ExternalLink size={13} aria-hidden="true" /></a>
      </div> : <PublicDataImport topicId={topicId} canImport={canImport}
        onImported={dataset => { onDatasetRegistered(dataset); setRegistered(dataset); }} />}
    </section>
    <section className="guide-section" aria-labelledby="topic-start-model">
      <h2 id="topic-start-model">모델</h2>
      <p className="muted">이 주제에 제공 중인 모델이 없습니다. Dagster 등에서 학습한 모델을 SOS에 연결해 제공하면 이 화면에서 바로 실행할 수 있습니다.</p>
      <div className="topic-start-actions">
        <button type="button" className="secondary" onClick={onRefresh}>제공 모델 다시 조회</button>
        {canProduce && isLocalOperatorHost() && <a href={dagsterUrl()} target="_blank" rel="noopener noreferrer">
          Dagster에서 모델 생산 <ExternalLink size={13} aria-hidden="true" /></a>}
      </div>
    </section>
  </div>;
}
