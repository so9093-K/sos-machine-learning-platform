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
function readable(value: number): string {
  return value !== 0 && Math.abs(value) < 0.0001 ? value.toExponential(3) : value.toLocaleString("ko-KR", { maximumFractionDigits: 4 });
}
export function formatFeatureValue(feature: string | undefined, value: number): string {
  const unit = featureUnit(feature);
  if (unit === "B/s" || unit === "B") {
    const units = unit === "B/s" ? ["B/s", "kB/s", "MB/s", "GB/s", "TB/s"] : ["B", "kB", "MB", "GB", "TB"];
    const index = Math.min(units.length - 1, Math.max(0, Math.floor(Math.log10(Math.abs(value) || 1) / 3)));
    return readable(value / 1000 ** index) + " " + units[index];
  }
  if (unit === "µs") {
    const divisor = Math.abs(value) >= 1e6 ? 1e6 : Math.abs(value) >= 1e3 ? 1e3 : 1;
    return readable(value / divisor) + " " + (divisor === 1e6 ? "s" : divisor === 1e3 ? "ms" : unit);
  }
  return readable(value) + (unit ? " " + unit : "");
}
