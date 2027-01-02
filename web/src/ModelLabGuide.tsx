/** 학습 유형 → 분석 과제 → 주제로 이어지는 ML 기능 소개 화면.
 *
 *  어떤 분류·주제가 실제로 제공되는지와 주제의 분류 및 기본 생산 예시는 분석 주제 카탈로그(/api/topics)가
 *  정본이고, 사용자에게 보여 줄 가치·활용 설명은 이 파일이 소유한다. 주제는 모델 출처에 묶이지 않는다.
 */
import { useEffect, useState, type ReactNode } from "react";
import { formatError, request } from "./api";
import { modelLabTree, type ModelLabTree } from "./ModelLabTaxonomy";
import { learningTypeLabel, taskTypeLabel } from "./display-format";
import type { AnalysisTopic } from "./types";
import { ArrowRight } from "lucide-react";
import "./model-workbench.css";

type Point = readonly [number, number];
type GuideItem = { title: string; text: string };
type Guide = {
  summary: string;
  uses: GuideItem[];
  reading?: GuideItem[];
};
/** 주제 화면의 입력 안내. 모델별 입력 계약은 각 판본에서 조회한다. */
type TopicInput = {
  /** 입력이 무엇이며 SOS가 대신 하지 않는 일. */
  summary: string;
  /** 자신의 데이터로 입력을 만드는 순서. */
  steps?: GuideItem[];
};

const learningTypeGuides: Record<string, Guide> = {
  supervised: {summary:"관측과 레이블의 관계를 학습하여 새로운 입력을 예측합니다.", uses:[{title:"예측과 활용",text:"학습된 모델로 새로운 관측의 분류 결과나 예측값을 탐색합니다."}]},
  unsupervised: {
    summary: "데이터의 반복 패턴, 유사 관측 그룹 및 이례적인 관측 탐색",
    uses: [
      { title: "비레이블 데이터", text: "레이블 수집이 제한적인 데이터의 구조 및 변화 탐색." },
      { title: "규칙에 없던 변화", text: "학습 패턴 대비 신규 변화 탐색." },
      { title: "검토 대상 선별", text: "사람이 모든 데이터를 볼 수 없을 때 먼저 확인할 관측을 고릅니다." },
    ],
  },
};

const taskGuides: Record<string, Guide> = {
  classification: {summary:"관측을 학습된 클래스별로 분류합니다.", uses:[{title:"분류 결과 탐색",text:"개별 입력의 예측 결과와 전체 데이터의 분포를 비교합니다."}]},
  regression: {summary:"관측의 조건에서 수량을 예측합니다.", uses:[{title:"조건별 예측",text:"입력 조건을 바꾸어 예측값과 예측 설명의 변화를 비교합니다."}]},
  anomaly_detection: {
    summary: "평소와 다른 관측이나 변화를 탐색하고 조사 대상을 선별하는 분석 과제",
    uses: [
      { title: "검토 우선순위", text: "이상 점수 기반 모델의 경우 높은 점수의 관측부터 확인해 검토 시간을 집중합니다." },
      { title: "변화 모니터링", text: "동일 모델에서 주기적으로 계산한 결과의 변화 추이를 비교합니다." },
      { title: "판정 기준 운영", text: "모델 출력에 맞는 기준을 정해 반복 적용하고 검토량을 조절합니다." },
    ],
    reading: [
      { title: "상대적 순위", text: "동일 모델의 이상 점수에 따른 상대적 이례성 순위. 판정 기준 적용 시 검토 대상 선별." },
      { title: "높은 점수의 입력 특성", text: "이상 점수와 입력의 참고 분포를 비교합니다. 기여도는 해당 모델이 지원하는 경우 계산합니다." },
      { title: "새로운 정상 변화", text: "학습 데이터에 없던 정상적인 변화도 평소와 다르면 높은 점수를 받습니다." },
    ],
  },
};

/** 가져오기 카탈로그(/api/public-datasets)에 없어 직접 준비하는 공개 원본. 카탈로그에 추가하면 여기서 제거한다. */
type TopicPublicData = { title: string; text: string; terms: string; url: string; script: string };
export type TopicGuide = Guide & { input: TopicInput;
  /** 이 주제의 데이터 분석 활용 예시. */
  analysisExample?: string;
  publicData?: TopicPublicData };

export const topicGuides: Record<string, TopicGuide> = {
  phishing_url_detection: {
    summary: "URL 문자열만 읽어 피싱 주소와 정상 주소를 구분합니다.",
    uses: [
      { title: "URL 분류", text: "의심 URL의 모델 점수와 분류 결과를 확인합니다." },
      { title: "링크 목록 분석", text: "이메일 및 웹 접속 기록의 URL 목록을 분석합니다." },
    ],
    input: { summary: "HTTP(S) URL 문자열. 사이트에 접속하지 않고 문자열을 분석합니다." },
    publicData: {
      title: "PhreshPhish",
      text: "실제로 수집한 웹페이지 약 66만 건의 URL과 정상·피싱 레이블. 웹페이지 본문은 받지 않고 URL만 사용합니다.",
      terms: "CC BY 4.0, 피싱 방어 연구 목적",
      url: "https://huggingface.co/datasets/phreshphish/phreshphish",
      script: "scripts/prepare_phreshphish.py",
    },
  },
  power_demand: {
    summary: "날짜와 일기예보로 앞으로의 전국·지역별 시간별 전력수요를 예측합니다.",
    analysisExample: "앞으로 7일의 시간별 전력수요, 지난 기록의 실제와 예측 비교",
    uses: [
      { title: "주간 전망", text: "일기예보로 계산한 시간별 수요에서 최대 수요의 날짜와 시각을 확인합니다." },
      { title: "기온과 휴일의 영향", text: "기온을 올리거나 공휴일로 바꾸어 하루 전체의 수요 변화를 비교합니다." },
      { title: "지역별 수요", text: "10개 지역의 수요와 기온 변화에 대한 반응을 비교합니다." },
      { title: "예측 설명", text: "기온과 휴일이 예측에 더하거나 뺀 전력량을 시각별로 확인합니다." },
    ],
    input: {
      summary: "한 시간 단위의 날짜·요일·공휴일 구분과 여섯 도시 평균 기온·습도·일사량·강수량, 지역. 과거 전력수요는 입력으로 쓰지 않습니다.",
    },
    publicData: {
      title: "시간별 전국·지역별 전력수요",
      text: "한국전력거래소의 2020~2025년 전국 전력수요 52,608시간과 한국전력공사의 2022~2024년 지역별 사용량 26,304시간. 같은 시각의 날씨와 공휴일을 붙여 사용합니다.",
      terms: "이용허락범위 제한 없음(전력수요), CC BY 4.0(Open-Meteo 날씨)",
      url: "https://www.data.go.kr/data/15065266/fileData.do",
      script: "scripts/prepare_power_demand.py",
    },
  },
  activity_anomaly: {
    summary: "사용자·호스트의 활동 집계에서 평소와 다른 패턴을 찾아 먼저 살펴볼 대상을 좁힙니다.",
    uses: [
      { title: "검토 대상 선별", text: "많은 사용자·호스트 중 평소와 가장 다르게 활동한 관측부터 확인합니다." },
      { title: "평소와의 차이 확인", text: "파일·네트워크·프로세스 활동 중 어떤 값이 학습 기준과 달랐는지 관측별로 비교합니다." },
      { title: "운영 연동", text: "같은 입력을 API로 보내 정기 점검이나 알림 우선순위에 점수를 활용합니다." },
    ],
    input: {
      summary: "사용자·호스트 단위 숫자형 활동 집계. 각 모델의 특성 이름과 자료형을 사용합니다. 컬럼 순서 자유, 관측 시각 선택. 원시 로그의 활동 집계는 입력 준비 단계에 해당합니다.",
    },
    publicData: {
      title: "CLUE-LDS",
      text: "클라우드 저장소를 실제로 사용한 계정의 활동 기록 약 5천만 건. 계정별 하루 활동 횟수로 집계해 사용합니다.",
      terms: "CC BY 4.0",
      url: "https://zenodo.org/records/7119953",
      script: "scripts/prepare_clue_lds.py",
    },
  },
  equipment_anomaly: {
    summary: "설비의 센서 관측에서 평소 운전 패턴과 다른 상태를 찾아 변화가 집중된 구간을 탐색합니다.",
    analysisExample: "관측별 이상 점수, 센서 추이 및 운전 상태 비교",
    uses: [
      { title: "이상 구간 탐색", text: "시간에 따른 점수 변화와 센서 상태를 함께 확인합니다." },
      { title: "운전 상태 비교", text: "압력·온도·전류 등 실제 특성을 관측별로 비교합니다." },
      { title: "설비 데이터 적용", text: "모델 입력 계약에 맞는 관측을 분석해 점수 분포와 주요 특성을 탐색합니다." },
    ],
    input: {
      summary: "선택한 모델의 숫자형 센서 및 상태 신호. 관측 시각과 설비 식별자는 조사 문맥이며 모델 입력과 구별합니다.",
    },
  },
  network_flow_anomaly: {
    summary: "네트워크 연결 기록에서 평소와 다르게 통신한 서버나 PC를 찾고, 그 시각과 연결을 확인합니다.",
    analysisExample: "기기별 1분 기록의 이상 점수 추이, 공격 시간대 비교 및 레이블 기반 평가",
    uses: [
      { title: "공격 시간대 탐색", text: "무차별 대입·스캔·서비스 거부처럼 연결이 몰린 서버와 시각을 점수로 찾습니다." },
      { title: "평소와의 차이 확인", text: "연결 수·상대·포트·데이터 크기 중 무엇이 달라졌는지 같은 서버의 평소 1분과 비교합니다." },
      { title: "검토 순서 결정", text: "점수가 높은 기기와 시각부터 연결 기록을 확인합니다." },
    ],
    input: {
      summary: "기기 한 대의 1분 동안 들어온 연결과 나간 연결을 센 표. 기기 주소와 시각은 부가 정보이며 모델 입력과 구별합니다.",
      steps: [
        { title: "연결 기록 추출", text: "PCAP을 CICFlowMeter 같은 도구로 연결 단위 기록으로 바꿉니다. 출발·도착 IP, 도착 포트, 방향별 데이터 크기와 패킷 수, 시작 시각을 사용합니다." },
        { title: "기기별 1분 집계", text: "내부 기기마다 1분 동안의 연결 수, 상대와 포트의 수, 같은 상대·포트의 최대 반복, 무응답 비율, 연결당 패킷 수, 데이터 크기를 들어온 연결과 나간 연결로 나누어 셉니다." },
        { title: "데이터 등록 및 확인", text: "CSV나 Parquet을 등록하면 모델 입력과 이름·자료형을 대조합니다. 분석할 때 기기 주소를 관측 그룹으로, 1분 시작 시각을 관측 시각으로 선택합니다." },
        { title: "내 네트워크의 기준 설정", text: "서버마다 평소 연결량이 다릅니다. 판정 기준은 내 네트워크에서 계산한 점수 분포로 정합니다." },
      ],
    },
  },
};

/** 주제 자체의 활용 안내. 모델 판본의 설명이나 입출력 계약으로 사용하지 않는다. */
export function analysisTopicGuide(topic: Pick<AnalysisTopic, "id" | "task_type">): Guide | undefined {
  return Object.hasOwn(topicGuides, topic.id) ? topicGuides[topic.id]
    : Object.hasOwn(taskGuides, topic.task_type) ? taskGuides[topic.task_type] : undefined;
}

/** 입력 데이터를 준비하는 순서. */
export function PreparationSteps({ steps }: { steps: readonly GuideItem[] }) {
  return <ol className="experience-guide-list">{steps.map(item =>
    <li key={item.title}><strong>{item.title}</strong><p>{item.text}</p></li>)}</ol>;
}

export function analysisTopicSummary(topic: Pick<AnalysisTopic, "id" | "task_type">): string {
  return analysisTopicGuide(topic)?.summary ?? "분석 목적에 맞는 모델과 활용 방법";
}

/** 분석 주제 카탈로그. 제공 분류와 기본 생산 예시를 함께 확인한다.
 *
 *  enabled가 거짓이면(주제를 쓰지 않는 계정) 요청하지 않아 불필요한 접근 거부를 만들지 않는다.
 */
export function useTopicCatalog(enabled = true) {
  const [items, setItems] = useState<AnalysisTopic[] | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    setError("");
    void request<AnalysisTopic[]>("/api/topics")
      .then(value => { if (active) setItems(value); })
      .catch(cause => { if (active) setError(formatError(cause)); });
    return () => { active = false; };
  }, [retry, enabled]);
  return { items, tree: modelLabTree(items ?? []), error, reload: () => setRetry(value => value + 1) };
}

export type TaxonomyLinks = {
  onOpenLearningType: (id: string) => void;
  onOpenTask: (id: string) => void;
  onOpenTopic: (topic: string) => void;
};

/** 분류 경로. 상위 단계로 바로 돌아갈 수 있게 한다. */
export function TaxonomyTrail({ learningType, task, links, currentPage = true }: {
  learningType?: string; task?: string; links: TaxonomyLinks; currentPage?: boolean;
}) {
  const steps: Array<{ key: string; label: string; open?: () => void }> = [];
  if (learningType) steps.push({ key: "learning", label: learningTypeLabel(learningType),
    open: () => links.onOpenLearningType(learningType) });
  if (task) steps.push({ key: "task", label: taskTypeLabel(task), open: () => links.onOpenTask(task) });
  return <nav className="taxonomy-trail" aria-label="분류 경로">
    <ol>{steps.map((step, index) => <li key={step.key}>
      {(index < steps.length - 1 || !currentPage) && step.open
        ? <button type="button" className="ghost" onClick={step.open}>{step.label}</button>
        : <span aria-current="page">{step.label}</span>}
    </li>)}</ol>
  </nav>;
}

function GuideCards({ heading, items }: { heading: string; items: GuideItem[] }) {
  return <section className="guide-section" aria-label={heading}>
    <h2>{heading}</h2>
    <div className="guide-cards">{items.map(item => <article key={item.title} className="guide-card">
      <h3>{item.title}</h3><p>{item.text}</p>
    </article>)}</div>
  </section>;
}

function CatalogState({ error, loading, onRetry }: { error: string; loading: boolean; onRetry: () => void }) {
  if (error) return <div role="alert" className="guide-state"><p>제공 중인 분석 목록을 불러오지 못했습니다. {error}</p>
    <button type="button" className="secondary" onClick={onRetry}>다시 조회</button></div>;
  if (loading) return <p role="status" className="muted">제공 중인 분석을 확인하는 중입니다.</p>;
  return null;
}

/** 학습 유형 소개. 개요·도식과 SOS가 지원하는 분석 과제를 보여준다. */
export function LearningTypePage({ id, links, catalog }: { id: string; links: TaxonomyLinks; catalog: ReturnType<typeof useTopicCatalog> }) {
  const learning = catalog.tree.find(item => item.id === id);
  const guide = learning ? learningTypeGuides[id] : undefined;
  const tasks = learning?.tasks ?? [];
  if (catalog.items && !learning) return <section className="panel"><h2>알 수 없는 학습 유형</h2>
    <p className="muted">요청한 학습 유형을 찾을 수 없습니다. 왼쪽 메뉴에서 다시 선택하세요.</p></section>;
  return <div className="guide-page">
    {guide && <p className="guide-lead">{guide.summary}</p>}
    <section className="guide-section" aria-labelledby="learning-tasks">
      <h2 id="learning-tasks">분석 과제</h2>
      <CatalogState error={catalog.error} loading={catalog.items === null} onRetry={catalog.reload} />
      {catalog.items && tasks.length === 0 && <p className="muted">지원하는 분석 과제가 없습니다.</p>}
      <div className="guide-choices">{tasks.map(task => <button key={task.id} type="button"
        className="surface-button guide-choice" onClick={() => links.onOpenTask(task.id)}>
        <span><strong>{task.label}</strong><small>{taskGuides[task.id]?.summary}</small>
          <small>{task.topics.map(topic => topic.name).join(" · ")}</small></span><ArrowRight size={18} aria-hidden="true" />
      </button>)}</div>
    </section>
    {guide && <details className="guide-reference"><summary>학습 원리 및 활용 상황</summary>
      {id === "unsupervised" && <UnsupervisedDiagram />}
      <GuideCards heading="활용 상황" items={guide.uses} /></details>}
  </div>;
}

/** 분석 과제 소개. 원리 도식·활용·결과 해석과 모델을 적용할 주제로 연결한다. */
export function AnalysisTaskPage({ id, links, catalog }: { id: string; links: TaxonomyLinks; catalog: ReturnType<typeof useTopicCatalog> }) {
  const learning = catalog.tree.find(item => item.tasks.some(task => task.id === id));
  const task = learning?.tasks.find(item => item.id === id);
  const guide = task ? taskGuides[id] : undefined;
  const topics = task?.topics ?? [];
  if (catalog.items && !task) return <section className="panel"><h2>알 수 없는 분석 과제</h2>
    <p className="muted">요청한 분석 과제를 찾을 수 없습니다. 왼쪽 메뉴에서 다시 선택하세요.</p></section>;
  return <div className="guide-page">
    {learning && <TaxonomyTrail learningType={learning.id} task={id} links={links} />}
    {guide && <p className="guide-lead">{guide.summary}</p>}
    <section className="guide-section" aria-labelledby="task-topics">
      <h2 id="task-topics">분석 주제</h2>
      <CatalogState error={catalog.error} loading={catalog.items === null} onRetry={catalog.reload} />
      {catalog.items && topics.length === 0 && <p className="muted">지원하는 분석 주제가 없습니다.</p>}
      <div className="guide-choices">{topics.map(topic => <button key={topic.id} type="button"
        className="surface-button guide-choice" onClick={() => links.onOpenTopic(topic.id)}>
        <span><strong>{topic.name}</strong><small>{analysisTopicSummary(topic)}</small><small>Playground</small></span>
        <ArrowRight size={18} aria-hidden="true" />
      </button>)}</div>
    </section>
    {guide && <details className="guide-reference"><summary>분석 원리 및 활용 방법</summary>
      {id === "anomaly_detection" && <AnomalyDiagram />}
      <GuideCards heading="활용 방법" items={guide.uses} />
      {guide.reading && <GuideCards heading="이상 점수 기반 결과 해석 예시" items={guide.reading} />}
    </details>}
  </div>;
}

export function topicTree(tree: ModelLabTree, topic: string) {
  for (const learning of tree) for (const task of learning.tasks) {
    if (task.topics.some(item => item.id === topic)) return { learningType: learning.id, task: task.id };
  }
  return null;
}

// 도식의 점은 개념 예시다. 실행할 때마다 모양이 바뀌지 않도록 고정 좌표를 쓴다.
const groupA: Point[] = [[70, 98], [86, 108], [96, 90], [80, 122], [102, 114], [112, 100], [92, 130], [74, 112], [104, 128]];
const groupB: Point[] = [[150, 168], [166, 178], [158, 156], [176, 162], [168, 192], [186, 180], [146, 184], [180, 146]];
const strays: Point[] = [[196, 72], [52, 194]];

function Dots({ points, dx = 0, className }: { points: Point[]; dx?: number; className: string }) {
  return <>{points.map(([x, y]) => <circle key={`${x}-${y}`} cx={x + dx} cy={y} r={5} className={className} />)}</>;
}

function Arrow({ x, y }: { x: number; y: number }) {
  return <path d={`M${x} ${y}h26m-7 -6l7 6l-7 6`} className="diagram-arrow" />;
}

function DiagramFrame({ label, children }: { label: string; children: ReactNode }) {
  return <figure className="guide-diagram">
    <svg viewBox="0 0 760 250" role="img" aria-label={label}>{children}</svg>
  </figure>;
}

/** 정답 없는 데이터 → 평소 구조 학습 → 찾아낸 것. */
function UnsupervisedDiagram() {
  return <DiagramFrame label="정답 없는 데이터에서 평소 구조를 학습해 묶음, 벗어난 관측, 핵심 요약을 찾는 비지도 학습의 개념도">
    <text x={20} y={26} className="diagram-title">1. 관측 데이터</text>
    <rect x={20} y={40} width={210} height={190} rx={10} className="diagram-box" />
    <Dots points={[...groupA, ...groupB, ...strays]} className="diagram-dot" />
    <Arrow x={240} y={135} />
    <text x={280} y={26} className="diagram-title">2. 평소 구조 학습</text>
    <rect x={280} y={40} width={210} height={190} rx={10} className="diagram-box" />
    <ellipse cx={351} cy={111} rx={40} ry={32} className="diagram-group" />
    <ellipse cx={426} cy={170} rx={38} ry={34} className="diagram-group" />
    <Dots points={[...groupA, ...groupB]} dx={260} className="diagram-dot-known" />
    {strays.map(([x, y]) => <g key={x}><circle cx={x + 260} cy={y} r={11} className="diagram-ring" />
      <circle cx={x + 260} cy={y} r={5} className="diagram-dot-odd" /></g>)}
    <Arrow x={500} y={135} />
    <text x={540} y={26} className="diagram-title">3. 발견 결과</text>
    <g transform="translate(540 52)">
      <rect width={200} height={52} rx={9} className="diagram-box" />
      <circle cx={22} cy={22} r={4} className="diagram-dot-known" /><circle cx={30} cy={30} r={4} className="diagram-dot-known" />
      <circle cx={18} cy={33} r={4} className="diagram-dot-known" />
      <text x={46} y={23} className="diagram-label">유사한 관측의 묶음</text>
      <text x={46} y={41} className="diagram-note">군집화</text>
    </g>
    <g transform="translate(540 114)">
      <rect width={200} height={52} rx={9} className="diagram-box diagram-box-active" />
      <circle cx={24} cy={26} r={10} className="diagram-ring" /><circle cx={24} cy={26} r={5} className="diagram-dot-odd" />
      <text x={46} y={23} className="diagram-label">평소와 다른 관측</text>
      <text x={46} y={41} className="diagram-note diagram-note-active">이상 탐지 · SOS 지원</text>
    </g>
    <g transform="translate(540 176)">
      <rect width={200} height={52} rx={9} className="diagram-box" />
      <path d="M14 38L34 16M14 26L28 34" className="diagram-axis" />
      <text x={46} y={23} className="diagram-label">핵심 특성 요약</text>
      <text x={46} y={41} className="diagram-note">차원 축소</text>
    </g>
  </DiagramFrame>;
}

const normal: Point[] = Array.from({ length: 34 }, (_, index) => {
  const angle = index * 2.399963;
  const radius = 9 * Math.sqrt(index + 1);
  return [175 + Math.cos(angle) * radius * 1.35, 140 + Math.sin(angle) * radius * 0.85] as const;
});
const outliers: Point[] = [[62, 62], [320, 74], [304, 212]];

/** 평소 패턴에서 벗어난 관측일수록 높은 점수 → 점수순으로 먼저 살펴볼 대상. */
function AnomalyDiagram() {
  const ranks = [
    { label: "관측 A", width: 230, odd: true }, { label: "관측 B", width: 205, odd: true },
    { label: "관측 C", width: 176, odd: true }, { label: "평소 관측", width: 74, odd: false },
    { label: "평소 관측", width: 66, odd: false }, { label: "평소 관측", width: 61, odd: false },
  ];
  return <DiagramFrame label="평소 패턴에서 벗어난 관측일수록 이상 점수가 높아 점수순 상위부터 살펴보는 이상 탐지의 개념도">
    <text x={20} y={26} className="diagram-title">평소 패턴과 벗어난 관측</text>
    <rect x={20} y={40} width={340} height={190} rx={10} className="diagram-box" />
    <ellipse cx={175} cy={140} rx={78} ry={50} className="diagram-group" />
    <Dots points={normal} className="diagram-dot-known" />
    {outliers.map(([x, y]) => <g key={x}><circle cx={x} cy={y} r={11} className="diagram-ring" />
      <circle cx={x} cy={y} r={5} className="diagram-dot-odd" /></g>)}
    <text x={175} y={222} textAnchor="middle" className="diagram-note">평소 패턴</text>
    <Arrow x={372} y={135} />
    <text x={412} y={26} className="diagram-title">이상 점수 순위</text>
    {ranks.map((rank, index) => <g key={index} transform={`translate(412 ${46 + index * 30})`}>
      <text y={15} className="diagram-label">{rank.label}</text>
      <rect x={70} y={4} width={rank.width} height={14} rx={4}
        className={rank.odd ? "diagram-bar-odd" : "diagram-bar"} />
    </g>)}
    <path d="M722 50v80" className="diagram-brace" />
    <text x={740} y={94} className="diagram-note diagram-note-active" transform="rotate(90 740 94)" textAnchor="middle">우선 검토 대상</text>
  </DiagramFrame>;
}
