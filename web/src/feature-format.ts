/** 표시 단위의 정본. 원본 Feature 값과 입력 단위는 변경하지 않는다.
 *  흐름 시간은 CNS2022 수정 CICFlowMeter BasicFlow의 마이크로초 타임스탬프 차이다.
 */
export function featureUnit(feature: string | undefined): string {
  if (!feature) return "";
  if (/^(?:Flow Duration|(?:Flow|Fwd|Bwd) IAT (?:Total|Mean|Std|Max|Min)|(?:Active|Idle) (?:Mean|Std|Max|Min))$/.test(feature)) return "µs";
  if (["io_bytes_per_sec", "net_bytes_per_sec", "Flow Bytes/s"].includes(feature)) return "B/s";
  if (/Packets\/s$/.test(feature)) return "개/s";
  if (/^cnt_|^uniq_|^Total (Fwd Packet|Bwd packets)$|(?:Flag Count| Flags|Packets)$/.test(feature)) return "개";
  if (/^(?:Total Length of (?:Fwd Packet|Bwd Packet)|(?:Fwd |Bwd )?Packet Length (?:Min|Max|Mean|Std)|Average Packet Size|(?:Fwd|Bwd) Header Length|(?:FWD|Bwd) Init Win Bytes)$/.test(feature)) return "B";
  return "";
}
function readable(value: number, significantDigits: number): string {
  const magnitude = Math.abs(value);
  if (value !== 0 && (magnitude < 0.0001 || magnitude >= 1e9)) return value.toExponential(significantDigits - 1);
  // 자릿수 제한은 소수에만 적용한다. 정수 자리를 반올림하면 원본과 다른 값으로 읽힌다.
  return value.toLocaleString("ko-KR", magnitude >= 10 ** significantDigits
    ? { maximumFractionDigits: 0 } : { maximumSignificantDigits: significantDigits });
}
export function formatFeatureValue(feature: string | undefined, value: number, significantDigits = 4): string {
  const unit = featureUnit(feature);
  if (unit === "B/s" || unit === "B") {
    const units = unit === "B/s" ? ["B/s", "kB/s", "MB/s", "GB/s", "TB/s"] : ["B", "kB", "MB", "GB", "TB"];
    const index = Math.min(units.length - 1, Math.max(0, Math.floor(Math.log10(Math.abs(value) || 1) / 3)));
    return readable(value / 1000 ** index, significantDigits) + "\u00a0" + units[index];
  }
  if (unit === "µs") {
    const divisor = Math.abs(value) >= 1e6 ? 1e6 : Math.abs(value) >= 1e3 ? 1e3 : 1;
    return readable(value / divisor, significantDigits) + "\u00a0" + (divisor === 1e6 ? "s" : divisor === 1e3 ? "ms" : unit);
  }
  return readable(value, significantDigits) + (unit ? "\u00a0" + unit : "");
}

/** 서로 다른 두 실제 값이 표시 반올림으로 같아질 때만 정밀도를 늘린다. */
export function formatFeaturePair(feature: string, a: number | null, b: number | null): [string, string] {
  const pair = (digits: number): [string, string] => [a === null ? "결측값" : formatFeatureValue(feature, a, digits),
    b === null ? "결측값" : formatFeatureValue(feature, b, digits)];
  const short = pair(4);
  return a !== b && short[0] === short[1] ? pair(17) : short;
}
