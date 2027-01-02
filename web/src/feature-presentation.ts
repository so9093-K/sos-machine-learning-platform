/** 화면 표시 메타데이터의 정본. 원본 입력 키와 값의 의미는 모델 계약과 원본 생성 로직이 소유한다.
 *  이 목록은 알려진 입력 특성의 표기이며 모델의 주제 소속·입력 가능 여부를 결정하지 않는다.
 *  정의하지 않은 이름은 원문·원래 숫자로 표시한다. 이름의 접두사로 단위를 추정하지 않는다.
 */
import type { ModelRevision } from "./types";
export type FeaturePresentationContext = ModelRevision["feature_metadata"];
type FeatureDefinition = { label: string; overview?: number };
type FeatureGroup = { id: string; title: string; description: string; features: Record<string, FeatureDefinition> };

const common: Record<string, FeatureDefinition> = {
  "Flow ID": { label: "흐름 ID" },
  "Src IP": { label: "출발지 IP" },
  "Dst IP": { label: "목적지 IP" },
  "Src Port": { label: "출발지 포트" },
  "Dst Port": { label: "목적지 포트" },
  "Protocol": { label: "프로토콜" },
  "sos_observation_id": { label: "관측 ID" },
  "ts": { label: "관측 시각" },
};

const profiles: Record<string, readonly FeatureGroup[]> = {
  activity: [
    { id: "file", title: "파일 활동", description: "파일 생성·수정·접근·이름 변경", features: {
      "cnt_file_create": { label: "파일 생성 횟수" },
      "cnt_file_del": { label: "파일 삭제 횟수" },
      "cnt_file_write": { label: "파일 쓰기 횟수", overview: 4 },
      "cnt_file_rename": { label: "파일 이름 변경 횟수" },
      "cnt_large_write": { label: "대용량 쓰기 횟수" },
      "cnt_rename_ext_change": { label: "확장자가 바뀐 이름 변경 횟수" },
      "max_write_size": { label: "최대 파일 쓰기 크기" },
      "delta_file_vol": { label: "파일 용량 변화량" },
      "avg_write_chunk_size": { label: "평균 쓰기 단위 크기" },
      "cv_write_chunk_size": { label: "쓰기 단위 크기 변동계수" },
      "uniq_file_touched": { label: "고유 접근 파일 수" },
      "uniq_new_ext_on_rename": { label: "이름 변경 시 새 확장자 종류 수" },
      "uniq_file_ext": { label: "고유 파일 확장자 수" },
      "uniq_dir_touched": { label: "고유 접근 디렉터리 수" },
      "avg_filename_entropy": { label: "평균 파일명 엔트로피" },
      "delta_avg_filename_entropy": { label: "평균 파일명 엔트로피 변화량" },
      "avg_file_path_depth": { label: "평균 파일 경로 깊이" },
      "ratio_hidden_file_ops": { label: "숨김 파일 작업 비율" },
      "read_write_bytes_ratio": { label: "읽기/쓰기 바이트 비율" },
      "ratio_rename_burst": { label: "이름 변경 집중 비율" },
      "ratio_large_write": { label: "대용량 쓰기 비율" },
      "ratio_ext_change_on_rename": { label: "이름 변경 중 확장자 변경 비율" },
      "avg_ops_per_file": { label: "파일당 평균 작업 수" },
    } },
    { id: "process", title: "프로세스 활동", description: "실행·종료·명령 및 활동 패턴", features: {
      "cnt_proc_exec": { label: "프로세스 실행 횟수", overview: 3 },
      "cnt_proc_completed_in_batch": { label: "구간 내 종료된 프로세스 수" },
      "uniq_proc_image": { label: "고유 프로세스 이미지 수" },
      "velocity_proc_exec": { label: "프로세스 실행 변화 속도" },
      "max_cmd_len": { label: "최대 명령줄 길이" },
      "ratio_no_ui": { label: "UI 없는 활동 비율" },
      "ratio_proc_churn": { label: "프로세스 교체 비율" },
    } },
    { id: "network", title: "네트워크 활동", description: "통신량·연결·목적지·송신 비율", features: {
      "net_bytes_per_sec": { label: "초당 네트워크 바이트", overview: 2 },
      "cnt_net_tcp": { label: "TCP 네트워크 이벤트 수" },
      "cnt_net_udp": { label: "UDP 네트워크 이벤트 수" },
      "velocity_net_conn": { label: "네트워크 연결 변화 속도" },
      "uniq_dest_port": { label: "고유 목적지 포트 수" },
      "uniq_dest_ip": { label: "고유 목적지 IP 수", overview: 5 },
      "ratio_private_ip": { label: "사설 IP 통신 비율" },
      "max_url_len": { label: "최대 URL 길이" },
      "avg_net_payload_out": { label: "평균 송신 페이로드 크기" },
      "ratio_top1_dest_bytes_out": { label: "최다 목적지 송신 바이트 비율" },
      "ratio_outbound_traffic": { label: "송신 트래픽 비율" },
      "uniq_browser_pages": { label: "고유 브라우저 페이지 수" },
    } },
    { id: "other", title: "활동량·시간 특성", description: "입출력 및 관측 구간의 활동 특성", features: {
      "io_bytes_per_sec": { label: "초당 입출력 바이트", overview: 1 },
      "ratio_offhour_activity": { label: "업무시간 외 활동 비율", overview: 6 },
    } },
  ],
  networkFlow: [
    { id: "flow-volume", title: "흐름 규모", description: "지속 시간·패킷 수·바이트·방향 비율", features: {
      "Flow Duration": { label: "흐름 지속 시간", overview: 1 },
      "Total TCP Flow Time": { label: "전체 TCP 흐름 시간" },
      "Total Fwd Packet": { label: "순방향 패킷 수" },
      "Total Bwd packets": { label: "역방향 패킷 수" },
      "Total Length of Fwd Packet": { label: "순방향 전송량" },
      "Total Length of Bwd Packet": { label: "역방향 전송량" },
      "Down/Up Ratio": { label: "다운로드/업로드 비율", overview: 6 },
      "Fwd Act Data Pkts": { label: "순방향 데이터 패킷 수" },
      "Subflow Fwd Packets": { label: "하위 흐름 순방향 패킷 수" },
      "Subflow Fwd Bytes": { label: "하위 흐름 순방향 전송량" },
      "Subflow Bwd Packets": { label: "하위 흐름 역방향 패킷 수" },
      "Subflow Bwd Bytes": { label: "하위 흐름 역방향 전송량" },
    } },
    { id: "flow-rate", title: "전송 속도", description: "초당 바이트·패킷", features: {
      "Flow Bytes/s": { label: "초당 전송 바이트", overview: 2 },
      "Flow Packets/s": { label: "초당 패킷 수", overview: 3 },
      "Fwd Packets/s": { label: "초당 순방향 패킷 수" },
      "Bwd Packets/s": { label: "초당 역방향 패킷 수" },
    } },
    { id: "packet-length", title: "패킷 길이", description: "방향별·전체 패킷 길이와 세그먼트 크기", features: {
      "Fwd Packet Length Max": { label: "순방향 최대 패킷 길이" },
      "Fwd Packet Length Min": { label: "순방향 최소 패킷 길이" },
      "Fwd Packet Length Mean": { label: "순방향 평균 패킷 길이" },
      "Fwd Packet Length Std": { label: "순방향 패킷 길이 표준편차" },
      "Bwd Packet Length Max": { label: "역방향 최대 패킷 길이" },
      "Bwd Packet Length Min": { label: "역방향 최소 패킷 길이" },
      "Bwd Packet Length Mean": { label: "역방향 평균 패킷 길이" },
      "Bwd Packet Length Std": { label: "역방향 패킷 길이 표준편차" },
      "Packet Length Min": { label: "최소 패킷 길이" },
      "Packet Length Max": { label: "최대 패킷 길이" },
      "Packet Length Mean": { label: "평균 패킷 길이", overview: 4 },
      "Packet Length Std": { label: "패킷 길이 표준편차" },
      "Packet Length Variance": { label: "패킷 길이 분산" },
      "Average Packet Size": { label: "평균 패킷 크기" },
      "Fwd Segment Size Avg": { label: "순방향 평균 세그먼트 크기" },
      "Bwd Segment Size Avg": { label: "역방향 평균 세그먼트 크기" },
      "Fwd Seg Size Min": { label: "순방향 최소 세그먼트 크기" },
    } },
    { id: "inter-arrival", title: "도착 간격", description: "패킷 사이 시간(IAT)", features: {
      "Flow IAT Mean": { label: "평균 패킷 도착 간격", overview: 5 },
      "Flow IAT Std": { label: "패킷 도착 간격 표준편차" },
      "Flow IAT Max": { label: "최대 패킷 도착 간격" },
      "Flow IAT Min": { label: "최소 패킷 도착 간격" },
      "Fwd IAT Total": { label: "순방향 도착 간격 합계" },
      "Fwd IAT Mean": { label: "순방향 평균 도착 간격" },
      "Fwd IAT Std": { label: "순방향 도착 간격 표준편차" },
      "Fwd IAT Max": { label: "순방향 최대 도착 간격" },
      "Fwd IAT Min": { label: "순방향 최소 도착 간격" },
      "Bwd IAT Total": { label: "역방향 도착 간격 합계" },
      "Bwd IAT Mean": { label: "역방향 평균 도착 간격" },
      "Bwd IAT Std": { label: "역방향 도착 간격 표준편차" },
      "Bwd IAT Max": { label: "역방향 최대 도착 간격" },
      "Bwd IAT Min": { label: "역방향 최소 도착 간격" },
    } },
    { id: "tcp-flags", title: "TCP 플래그", description: "연결 수립·종료·재설정 신호", features: {
      "Fwd PSH Flags": { label: "순방향 PSH 플래그 수" },
      "Bwd PSH Flags": { label: "역방향 PSH 플래그 수" },
      "Fwd RST Flags": { label: "순방향 RST 플래그 수" },
      "Bwd RST Flags": { label: "역방향 RST 플래그 수" },
      "FIN Flag Count": { label: "FIN 플래그 수" },
      "SYN Flag Count": { label: "SYN 플래그 수" },
      "RST Flag Count": { label: "RST 플래그 수" },
      "PSH Flag Count": { label: "PSH 플래그 수" },
      "ACK Flag Count": { label: "ACK 플래그 수" },
      "CWR Flag Count": { label: "CWR 플래그 수" },
      "ECE Flag Count": { label: "ECE 플래그 수" },
    } },
    { id: "header-window", title: "헤더·윈도", description: "헤더 길이와 초기 TCP 윈도 크기", features: {
      "Fwd Header Length": { label: "순방향 헤더 길이" },
      "Bwd Header Length": { label: "역방향 헤더 길이" },
      "FWD Init Win Bytes": { label: "순방향 초기 윈도 크기" },
      "Bwd Init Win Bytes": { label: "역방향 초기 윈도 크기" },
    } },
    { id: "bulk", title: "대량 전송", description: "Bulk 구간의 평균 바이트·패킷·속도", features: {
      "Fwd Bytes/Bulk Avg": { label: "순방향 대량 전송 평균 바이트" },
      "Fwd Packet/Bulk Avg": { label: "순방향 대량 전송 평균 패킷 수" },
      "Fwd Bulk Rate Avg": { label: "순방향 대량 전송 평균 속도" },
      "Bwd Bytes/Bulk Avg": { label: "역방향 대량 전송 평균 바이트" },
      "Bwd Packet/Bulk Avg": { label: "역방향 대량 전송 평균 패킷 수" },
      "Bwd Bulk Rate Avg": { label: "역방향 대량 전송 평균 속도" },
    } },
    { id: "active-idle", title: "활성·유휴", description: "흐름이 활성·유휴 상태였던 시간", features: {
      "Active Mean": { label: "평균 활성 시간" },
      "Active Std": { label: "활성 시간 표준편차" },
      "Active Max": { label: "최대 활성 시간" },
      "Active Min": { label: "최소 활성 시간" },
      "Idle Mean": { label: "평균 유휴 시간" },
      "Idle Std": { label: "유휴 시간 표준편차" },
      "Idle Max": { label: "최대 유휴 시간" },
      "Idle Min": { label: "최소 유휴 시간" },
    } },
  ],
};

const allGroups = Object.entries(profiles).flatMap(([profile,groups])=>groups.map(group=>({...group,id:profile+":"+group.id})));
const has = (record: object, name: string) => Object.prototype.hasOwnProperty.call(record, name);

/** 단위와 명시적 설명은 해당 모델 판본에서만 읽는다. 주제 변경으로 달라지지 않는다. */
export function modelFeatureContext(model: ModelRevision | null | undefined): FeaturePresentationContext | undefined {
  return model?.feature_metadata;
}

/** 알려진 원본 이름의 번역·표시 그룹은 UI 힌트다. 의미와 단위는 추정하지 않는다. */
function definition(name: string): FeatureDefinition | undefined {
  const matches = allGroups.filter(group=>has(group.features,name));
  if (matches.length === 1) return matches[0].features[name];
  return matches.length===0&&has(common,name)?common[name]:undefined;
}

function metadata(name: string, presentation?: FeaturePresentationContext) {
  return presentation && has(presentation,name) ? presentation[name] : undefined;
}

export function featureLabel(name: string, presentation?: FeaturePresentationContext): string {
  return metadata(name,presentation)?.label ?? definition(name)?.label ?? name;
}

export function featureUnit(name: string | undefined, presentation?: FeaturePresentationContext): string {
  return name ? metadata(name,presentation)?.unit ?? "" : "";
}

/** 모델 공급자가 명시한 상태형 특성. 이름이나 수치 범위로 상태 의미를 추정하지 않는다. */
export function isBinaryFeature(name: string, presentation?: FeaturePresentationContext): boolean {
  return metadata(name,presentation)?.value_kind === "binary";
}

/** 관심 항목은 실제 모델에 있는 대표 특성만 추천한다. 중요도나 입력 제약이 아니다. */
function suggestedDefinition(name: string, presentation?: FeaturePresentationContext): FeatureDefinition | undefined {
  const known = definition(name), supplied = metadata(name,presentation)?.label;
  return !supplied || known?.label === supplied ? known : undefined;
}

export function featureOverviewNames(names: readonly string[], presentation?: FeaturePresentationContext): string[] {
  return names.map(name=>({name,order:suggestedDefinition(name,presentation)?.overview}))
    .filter(item=>item.order!==undefined).sort((a,b)=>a.order!-b.order!)
    .map(item=>item.name);
}

/** 실제 입력에 보존된 항목만 묶으며, 새 특성도 빠짐없이 남긴다. */
export function groupFeatures(features: Record<string, number | null>, presentation?: FeaturePresentationContext) {
  const seen = new Set<string>();
  const declared = new Map<string, (readonly [string,number|null])[]>();
  for (const [name,value] of Object.entries(features)) {
    const title = metadata(name,presentation)?.display_group;
    if (!title) continue;
    const entries = declared.get(title) ?? [];
    entries.push([name,value] as const);
    declared.set(title,entries);
    seen.add(name);
  }
  const explicit = [...declared].map(([title,entries])=>({id:"declared:"+title,title,description:"",entries}));
  const groups = allGroups.map(group => {
    const entries = Object.keys(group.features)
      .filter(name=>has(features,name) && !seen.has(name) && suggestedDefinition(name,presentation)===group.features[name])
      .map(name=>{seen.add(name);return [name,features[name]] as const;});
    return {id:group.id,title:group.title,description:group.description,entries};
  }).filter(group=>group.entries.length>0);
  const unknown = Object.entries(features).filter(([name])=>!seen.has(name));
  if (unknown.length) groups.push({id:"unclassified",title:"기타 입력 특성",description:"개별 모델 입력 특성",entries:unknown});
  return [...explicit,...groups];
}

/** 사용자에게 익숙한 단위는 표시와 편집에만 사용하고 원본 특성값의 단위는 그대로 유지한다. */
type FeatureDisplayUnit = { label: string; exponent: number };
export function featureDisplayUnits(feature: string | undefined, presentation?: FeaturePresentationContext): FeatureDisplayUnit[] {
  const unit = featureUnit(feature,presentation);
  if (unit === "µs") return [{label:"µs",exponent:0},{label:"ms",exponent:3},{label:"s",exponent:6}];
  if (unit === "B" || unit === "B/s") return ["","k","M","G","T"].map((prefix,index)=>({label:prefix+unit,exponent:index*3}));
  return [{label:unit,exponent:0}];
}
export function preferredFeatureUnit(feature: string | undefined, value: number, presentation?: FeaturePresentationContext): FeatureDisplayUnit {
  const units = featureDisplayUnits(feature,presentation);
  return units.slice().reverse().find(option=>Math.abs(value)>=10**option.exponent) ?? units[0];
}
export function formatFeatureNumber(value: number, significantDigits = 4, useGrouping = true): string {
  const magnitude = Math.abs(value);
  if (value !== 0 && (magnitude < 0.0001 || magnitude >= 1e9)) return value.toExponential(significantDigits - 1);
  // 자릿수 제한은 소수에만 적용한다. 정수 자리를 반올림하면 원본과 다른 값으로 읽힌다.
  return value.toLocaleString("ko-KR", magnitude >= 10 ** significantDigits
    ? { maximumFractionDigits: 0, useGrouping } : { maximumSignificantDigits: significantDigits, useGrouping });
}
export function formatFeatureValue(feature: string | undefined, value: number, significantDigits = 4, presentation?: FeaturePresentationContext): string {
  const unit = preferredFeatureUnit(feature,value,presentation);
  // "4건", "25%"처럼 한글 단위와 %는 붙여 쓰고 "14 kB"처럼 기호 단위는 띄어 쓴다.
  const gap = /^[가-힣%]/.test(unit.label) ? "" : "\u00a0";
  return formatFeatureNumber(value / 10**unit.exponent, significantDigits) + (unit.label ? gap + unit.label : "");
}

/** 서로 다른 두 실제 값이 표시 반올림으로 같아질 때만 정밀도를 늘린다. */
export function formatFeaturePair(feature: string, a: number | null, b: number | null, presentation?: FeaturePresentationContext): [string, string] {
  const pair = (digits: number): [string, string] => [a === null ? "결측값" : formatFeatureValue(feature, a, digits,presentation),
    b === null ? "결측값" : formatFeatureValue(feature, b, digits,presentation)];
  const short = pair(4);
  return a !== b && short[0] === short[1] ? pair(17) : short;
}
