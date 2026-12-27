/** 사용자 화면 표시명만 한글로 제공하며 모델의 원본 Feature 키는 유지한다.
 * 표시명은 Feature 이름의 직역이며, 집계 정의의 정본은 원본 Feature 생성 로직이다.
 */
const labels: Record<string, string> = {
  "Flow ID": "흐름 ID", "Src IP": "출발지 IP", "Dst IP": "목적지 IP",
  "Src Port": "출발지 포트", "Dst Port": "목적지 포트", "Protocol": "프로토콜",
  sos_observation_id: "관측 ID", ts: "관측 시각",
  "Flow Duration": "흐름 지속 시간", "Total TCP Flow Time": "전체 TCP 흐름 시간",
  "Total Fwd Packet": "순방향 패킷 수", "Total Bwd packets": "역방향 패킷 수",
  "Total Length of Fwd Packet": "순방향 전송량", "Total Length of Bwd Packet": "역방향 전송량",
  "Flow Bytes/s": "초당 전송 바이트", "Flow Packets/s": "초당 패킷 수",
  "Fwd Packets/s": "초당 순방향 패킷 수", "Bwd Packets/s": "초당 역방향 패킷 수",
  "Flow IAT Mean": "평균 패킷 도착 간격", "Flow IAT Std": "패킷 도착 간격 표준편차",
  "Packet Length Mean": "평균 패킷 길이", "Packet Length Max": "최대 패킷 길이",
  "Fwd Packet Length Max": "순방향 최대 패킷 길이", "Fwd Packet Length Min": "순방향 최소 패킷 길이",
  "Fwd Packet Length Mean": "순방향 평균 패킷 길이", "Fwd Packet Length Std": "순방향 패킷 길이 표준편차",
  "Bwd Packet Length Max": "역방향 최대 패킷 길이", "Bwd Packet Length Min": "역방향 최소 패킷 길이",
  "Bwd Packet Length Mean": "역방향 평균 패킷 길이", "Bwd Packet Length Std": "역방향 패킷 길이 표준편차",
  "Flow IAT Max": "최대 패킷 도착 간격", "Flow IAT Min": "최소 패킷 도착 간격",
  "Packet Length Min": "최소 패킷 길이", "Packet Length Std": "패킷 길이 표준편차",
  "SYN Flag Count": "SYN 플래그 수", "FIN Flag Count": "FIN 플래그 수", "ACK Flag Count": "ACK 플래그 수",
  "Down/Up Ratio": "다운로드/업로드 비율",
  "Fwd Act Data Pkts": "순방향 데이터 패킷 수",
  "Subflow Fwd Packets": "하위 흐름 순방향 패킷 수",
  "Subflow Fwd Bytes": "하위 흐름 순방향 전송량",
  "Subflow Bwd Packets": "하위 흐름 역방향 패킷 수",
  "Subflow Bwd Bytes": "하위 흐름 역방향 전송량",
  "Packet Length Variance": "패킷 길이 분산",
  "Average Packet Size": "평균 패킷 크기",
  "Fwd Segment Size Avg": "순방향 평균 세그먼트 크기",
  "Bwd Segment Size Avg": "역방향 평균 세그먼트 크기",
  "Fwd Seg Size Min": "순방향 최소 세그먼트 크기",
  "Fwd IAT Total": "순방향 도착 간격 합계",
  "Fwd IAT Mean": "순방향 평균 도착 간격",
  "Fwd IAT Std": "순방향 도착 간격 표준편차",
  "Fwd IAT Max": "순방향 최대 도착 간격",
  "Fwd IAT Min": "순방향 최소 도착 간격",
  "Bwd IAT Total": "역방향 도착 간격 합계",
  "Bwd IAT Mean": "역방향 평균 도착 간격",
  "Bwd IAT Std": "역방향 도착 간격 표준편차",
  "Bwd IAT Max": "역방향 최대 도착 간격",
  "Bwd IAT Min": "역방향 최소 도착 간격",
  "Fwd PSH Flags": "순방향 PSH 플래그 수",
  "Bwd PSH Flags": "역방향 PSH 플래그 수",
  "Fwd RST Flags": "순방향 RST 플래그 수",
  "Bwd RST Flags": "역방향 RST 플래그 수",
  "RST Flag Count": "RST 플래그 수",
  "PSH Flag Count": "PSH 플래그 수",
  "CWR Flag Count": "CWR 플래그 수",
  "ECE Flag Count": "ECE 플래그 수",
  "Fwd Header Length": "순방향 헤더 길이",
  "Bwd Header Length": "역방향 헤더 길이",
  "FWD Init Win Bytes": "순방향 초기 윈도 크기",
  "Bwd Init Win Bytes": "역방향 초기 윈도 크기",
  "Fwd Bytes/Bulk Avg": "순방향 대량 전송 평균 바이트",
  "Fwd Packet/Bulk Avg": "순방향 대량 전송 평균 패킷 수",
  "Fwd Bulk Rate Avg": "순방향 대량 전송 평균 속도",
  "Bwd Bytes/Bulk Avg": "역방향 대량 전송 평균 바이트",
  "Bwd Packet/Bulk Avg": "역방향 대량 전송 평균 패킷 수",
  "Bwd Bulk Rate Avg": "역방향 대량 전송 평균 속도",
  "Active Mean": "평균 활성 시간",
  "Active Std": "활성 시간 표준편차",
  "Active Max": "최대 활성 시간",
  "Active Min": "최소 활성 시간",
  "Idle Mean": "평균 유휴 시간",
  "Idle Std": "유휴 시간 표준편차",
  "Idle Max": "최대 유휴 시간",
  "Idle Min": "최소 유휴 시간",
  io_bytes_per_sec:"초당 입출력 바이트",net_bytes_per_sec:"초당 네트워크 바이트",
  cnt_file_create:"파일 생성 횟수",cnt_file_del:"파일 삭제 횟수",
  cnt_file_write:"파일 쓰기 횟수",cnt_file_rename:"파일 이름 변경 횟수",
  cnt_proc_exec:"프로세스 실행 횟수",cnt_net_tcp:"TCP 네트워크 이벤트 수",
  cnt_net_udp:"UDP 네트워크 이벤트 수",cnt_large_write:"대용량 쓰기 횟수",
  cnt_rename_ext_change:"확장자가 바뀐 이름 변경 횟수",
  cnt_proc_completed_in_batch:"구간 내 종료된 프로세스 수",
  max_write_size:"최대 파일 쓰기 크기",ratio_offhour_activity:"업무시간 외 활동 비율",
  delta_file_vol:"파일 용량 변화량",velocity_net_conn:"네트워크 연결 변화 속도",
  velocity_proc_exec:"프로세스 실행 변화 속도",
  delta_avg_filename_entropy:"평균 파일명 엔트로피 변화량",
  avg_write_chunk_size:"평균 쓰기 단위 크기",cv_write_chunk_size:"쓰기 단위 크기 변동계수",
  uniq_browser_pages:"고유 브라우저 페이지 수",uniq_file_touched:"고유 접근 파일 수",
  uniq_new_ext_on_rename:"이름 변경 시 새 확장자 종류 수",
  uniq_proc_image:"고유 프로세스 이미지 수",
  uniq_dest_port:"고유 목적지 포트 수",uniq_dest_ip:"고유 목적지 IP 수",
  ratio_private_ip:"사설 IP 통신 비율",uniq_file_ext:"고유 파일 확장자 수",
  uniq_dir_touched:"고유 접근 디렉터리 수",avg_filename_entropy:"평균 파일명 엔트로피",
  max_cmd_len:"최대 명령줄 길이",max_url_len:"최대 URL 길이",
  avg_file_path_depth:"평균 파일 경로 깊이",avg_net_payload_out:"평균 송신 페이로드 크기",
  ratio_no_ui:"UI 없는 활동 비율",ratio_hidden_file_ops:"숨김 파일 작업 비율",
  read_write_bytes_ratio:"읽기/쓰기 바이트 비율",ratio_rename_burst:"이름 변경 집중 비율",
  ratio_large_write:"대용량 쓰기 비율",ratio_ext_change_on_rename:"이름 변경 중 확장자 변경 비율",
  ratio_proc_churn:"프로세스 교체 비율",ratio_top1_dest_bytes_out:"최다 목적지 송신 바이트 비율",
  ratio_outbound_traffic:"송신 트래픽 비율",avg_ops_per_file:"파일당 평균 작업 수",
};
export function activityFeatureLabel(name:string):string { return labels[name] ?? name; }
/** 분석 주제의 입력 Feature를 사용자가 읽을 수 있는 묶음으로만 분류한다.
 * 이 분류는 ML 입력·출력 계약이나 Feature 중요도 계산이 아니다. 계약의 정본은 /api/topics다.
 */
type FeatureGroup = { readonly id: string; readonly title: string; readonly description: string;
  readonly features: readonly string[] };

const activityFeatureGroups: readonly FeatureGroup[] = [
  {
    id: "file", title: "파일 활동", description: "파일 생성·수정·접근·이름 변경",
    features: [
      "cnt_file_create", "cnt_file_del", "cnt_file_write", "cnt_file_rename",
      "cnt_large_write", "cnt_rename_ext_change", "max_write_size",
      "delta_file_vol", "avg_write_chunk_size", "cv_write_chunk_size",
      "uniq_file_touched", "uniq_new_ext_on_rename", "uniq_file_ext",
      "uniq_dir_touched", "avg_filename_entropy", "delta_avg_filename_entropy",
      "avg_file_path_depth", "ratio_hidden_file_ops", "read_write_bytes_ratio",
      "ratio_rename_burst", "ratio_large_write", "ratio_ext_change_on_rename",
      "avg_ops_per_file",
    ],
  },
  {
    id: "process", title: "프로세스 활동", description: "실행·종료·명령 및 활동 패턴",
    features: [
      "cnt_proc_exec", "cnt_proc_completed_in_batch", "uniq_proc_image",
      "velocity_proc_exec", "max_cmd_len", "ratio_no_ui", "ratio_proc_churn",
    ],
  },
  {
    id: "network", title: "네트워크 활동", description: "통신량·연결·목적지·송신 비율",
    features: [
      "net_bytes_per_sec", "cnt_net_tcp", "cnt_net_udp", "velocity_net_conn",
      "uniq_dest_port", "uniq_dest_ip", "ratio_private_ip", "max_url_len",
      "avg_net_payload_out", "ratio_top1_dest_bytes_out",
      "ratio_outbound_traffic", "uniq_browser_pages",
    ],
  },
  {
    id: "other", title: "활동량·시간 특성", description: "입출력 및 관측 구간의 활동 특성",
    features: ["io_bytes_per_sec", "ratio_offhour_activity"],
  },
];

/** 수정 CICFlowMeter가 흐름마다 출력하는 통계. 이름은 도구의 출력 헤더 그대로다. */
const networkFlowFeatureGroups: readonly FeatureGroup[] = [
  {
    id: "flow-volume", title: "흐름 규모", description: "지속 시간·패킷 수·바이트·방향 비율",
    features: [
      "Flow Duration", "Total TCP Flow Time", "Total Fwd Packet", "Total Bwd packets",
      "Total Length of Fwd Packet", "Total Length of Bwd Packet", "Down/Up Ratio", "Fwd Act Data Pkts",
      "Subflow Fwd Packets", "Subflow Fwd Bytes", "Subflow Bwd Packets", "Subflow Bwd Bytes",
    ],
  },
  {
    id: "flow-rate", title: "전송 속도", description: "초당 바이트·패킷",
    features: ["Flow Bytes/s", "Flow Packets/s", "Fwd Packets/s", "Bwd Packets/s"],
  },
  {
    id: "packet-length", title: "패킷 길이", description: "방향별·전체 패킷 길이와 세그먼트 크기",
    features: [
      "Fwd Packet Length Max", "Fwd Packet Length Min", "Fwd Packet Length Mean", "Fwd Packet Length Std",
      "Bwd Packet Length Max", "Bwd Packet Length Min", "Bwd Packet Length Mean", "Bwd Packet Length Std",
      "Packet Length Min", "Packet Length Max", "Packet Length Mean", "Packet Length Std",
      "Packet Length Variance", "Average Packet Size", "Fwd Segment Size Avg", "Bwd Segment Size Avg",
      "Fwd Seg Size Min",
    ],
  },
  {
    id: "inter-arrival", title: "도착 간격", description: "패킷 사이 시간(IAT)",
    features: [
      "Flow IAT Mean", "Flow IAT Std", "Flow IAT Max", "Flow IAT Min",
      "Fwd IAT Total", "Fwd IAT Mean", "Fwd IAT Std", "Fwd IAT Max", "Fwd IAT Min",
      "Bwd IAT Total", "Bwd IAT Mean", "Bwd IAT Std", "Bwd IAT Max", "Bwd IAT Min",
    ],
  },
  {
    id: "tcp-flags", title: "TCP 플래그", description: "연결 수립·종료·재설정 신호",
    features: [
      "Fwd PSH Flags", "Bwd PSH Flags", "Fwd RST Flags", "Bwd RST Flags", "FIN Flag Count",
      "SYN Flag Count", "RST Flag Count", "PSH Flag Count", "ACK Flag Count", "CWR Flag Count", "ECE Flag Count",
    ],
  },
  {
    id: "header-window", title: "헤더·윈도", description: "헤더 길이와 초기 TCP 윈도 크기",
    features: ["Fwd Header Length", "Bwd Header Length", "FWD Init Win Bytes", "Bwd Init Win Bytes"],
  },
  {
    id: "bulk", title: "대량 전송", description: "Bulk 구간의 평균 바이트·패킷·속도",
    features: [
      "Fwd Bytes/Bulk Avg", "Fwd Packet/Bulk Avg", "Fwd Bulk Rate Avg",
      "Bwd Bytes/Bulk Avg", "Bwd Packet/Bulk Avg", "Bwd Bulk Rate Avg",
    ],
  },
  {
    id: "active-idle", title: "활성·유휴", description: "흐름이 활성·유휴 상태였던 시간",
    features: ["Active Mean", "Active Std", "Active Max", "Active Min", "Idle Mean", "Idle Std", "Idle Max", "Idle Min"],
  },
];

/** 주제별 표시 묶음. 묶음이 없는 주제의 Feature는 '기타 입력 특성'로 보인다. */
export const topicFeatureGroups: Record<string, readonly FeatureGroup[]> = {
  activity_anomaly: activityFeatureGroups,
  network_flow_anomaly: networkFlowFeatureGroups,
};
/** 관측을 빠르게 이해하기 위한 표시 우선순위. 모델의 실제 특성에 포함된 항목만 사용한다. */
export const topicOverviewFeatures: Record<string, readonly string[]> = {
  network_flow_anomaly: ["Flow Duration", "Flow Bytes/s", "Flow Packets/s", "Packet Length Mean", "Flow IAT Mean", "Down/Up Ratio"],
  activity_anomaly: ["io_bytes_per_sec", "net_bytes_per_sec", "cnt_proc_exec", "cnt_file_write", "uniq_dest_ip", "ratio_offhour_activity"],
};
// 주제 없는 화면의 표시 보조. 이름이 겹쳐도 한 입력을 중복 표시하지 않는다.
const allFeatureGroups = Object.values(topicFeatureGroups).flat();

/** 결과에 실제 보존된 Feature만 표시한다. 알려지지 않은 이름도 누락하지 않는다. */
export function groupFeatures(features: Record<string, number | null>, topicId?: string) {
  const seen = new Set<string>();
  const groups: Array<{ id: string; title: string; description: string;
    entries: Array<readonly [string, number | null]> }> = (topicId ? topicFeatureGroups[topicId] ?? [] : allFeatureGroups).map(group => {
    const ordered = group.features.filter(name => !seen.has(name) && Object.prototype.hasOwnProperty.call(features, name));
    const entries = ordered.map(name => { seen.add(name); return [name, features[name]] as const; });
    return { id: group.id, title: group.title, description: group.description, entries };
  }).filter(group => group.entries.length > 0);
  const unknown = Object.entries(features).filter(([name]) => !seen.has(name));
  if (unknown.length) groups.push({
    id: "unclassified", title: "기타 입력 특성", description: "현재 분류에 없는 모델 입력",
    entries: unknown,
  });
  return groups;
}
/** 표시 단위의 정본. 원본 Feature 값과 입력 단위는 변경하지 않는다.
 *  흐름 시간은 CNS2022 수정 CICFlowMeter BasicFlow의 마이크로초 타임스탬프 차이다.
 */
export function featureUnit(feature: string | undefined): string {
  if (!feature) return "";
  if (/^(?:Flow Duration|Total TCP Flow Time|(?:Flow|Fwd|Bwd) IAT (?:Total|Mean|Std|Max|Min)|(?:Active|Idle) (?:Mean|Std|Max|Min))$/.test(feature)) return "µs";
  if (["io_bytes_per_sec", "net_bytes_per_sec", "Flow Bytes/s"].includes(feature)) return "B/s";
  if (/Packets\/s$/.test(feature)) return "개/s";
  if (/^cnt_|^uniq_|^Total (Fwd Packet|Bwd packets)$|(?:Flag Count| Flags|Packets|Pkts)$/.test(feature)) return "개";
  if (/^(?:Total Length of (?:Fwd Packet|Bwd Packet)|(?:Fwd |Bwd )?Packet Length (?:Min|Max|Mean|Std)|Average Packet Size|Subflow (?:Fwd|Bwd) Bytes|(?:Fwd|Bwd) Segment Size Avg|Fwd Seg Size Min|(?:Fwd|Bwd) Header Length|(?:FWD|Bwd) Init Win Bytes)$/.test(feature)) return "B";
  return "";
}
/** 사용자에게 익숙한 단위는 표시와 편집에만 사용하고 원본 특성값의 단위는 그대로 유지한다. */
export type FeatureDisplayUnit = { label: string; exponent: number };
export function featureDisplayUnits(feature: string | undefined): FeatureDisplayUnit[] {
  const unit = featureUnit(feature);
  if (unit === "µs") return [{label:"µs",exponent:0},{label:"ms",exponent:3},{label:"s",exponent:6}];
  if (unit === "B" || unit === "B/s") return ["","k","M","G","T"].map((prefix,index)=>({label:prefix+unit,exponent:index*3}));
  return [{label:unit,exponent:0}];
}
export function preferredFeatureUnit(feature: string | undefined, value: number): FeatureDisplayUnit {
  const units = featureDisplayUnits(feature);
  return units.slice().reverse().find(option=>Math.abs(value)>=10**option.exponent) ?? units[0];
}
export function formatFeatureNumber(value: number, significantDigits = 4, useGrouping = true): string {
  const magnitude = Math.abs(value);
  if (value !== 0 && (magnitude < 0.0001 || magnitude >= 1e9)) return value.toExponential(significantDigits - 1);
  // 자릿수 제한은 소수에만 적용한다. 정수 자리를 반올림하면 원본과 다른 값으로 읽힌다.
  return value.toLocaleString("ko-KR", magnitude >= 10 ** significantDigits
    ? { maximumFractionDigits: 0, useGrouping } : { maximumSignificantDigits: significantDigits, useGrouping });
}
export function formatFeatureValue(feature: string | undefined, value: number, significantDigits = 4): string {
  const unit = preferredFeatureUnit(feature,value);
  return formatFeatureNumber(value / 10**unit.exponent, significantDigits) + (unit.label ? "\u00a0" + unit.label : "");
}

/** 서로 다른 두 실제 값이 표시 반올림으로 같아질 때만 정밀도를 늘린다. */
export function formatFeaturePair(feature: string, a: number | null, b: number | null): [string, string] {
  const pair = (digits: number): [string, string] => [a === null ? "결측값" : formatFeatureValue(feature, a, digits),
    b === null ? "결측값" : formatFeatureValue(feature, b, digits)];
  const short = pair(4);
  return a !== b && short[0] === short[1] ? pair(17) : short;
}
