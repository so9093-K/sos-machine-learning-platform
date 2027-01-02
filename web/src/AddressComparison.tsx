/** 서비스의 공식 주소와 서비스명이 들어간 피싱 주소의 실제 기록을 비교하고, 고른 주소를 실험 입력으로 넘긴다. */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRight } from "lucide-react";
import { formatError } from "./api";
import { addressFamily, addressParts, belongsToService, disguiseOrder, namesService, type AddressParts, type NamedService } from "./address-parts";
import { AddressText } from "./AddressText";
import { ComparisonLoader, scrollToInput } from "./ComparisonParts";
import { analysisReader, completedScores } from "./playground-analyses";
import { scoredObservationInput, scoringReferenceFor, type ObservationExperiment } from "./playground-input-contract";
import { scoreText } from "./ScoreDistribution";
import type { Dataset, ModelRevision, ScoringObservations, ScoringResult } from "./types";

/** 이름이 자주 도용되는 서비스와 그 서비스가 소유한 도메인. 분석에 두 쪽 기록이 모두 있는 서비스만 표시한다. */
const SERVICES: readonly NamedService[] = [
  { title: "Facebook", word: "facebook", domain: "facebook.com" },
  { title: "Instagram", word: "instagram", domain: "instagram.com" },
  { title: "WhatsApp", word: "whatsapp", domain: "whatsapp.com" },
  { title: "Netflix", word: "netflix", domain: "netflix.com" },
  { title: "Apple", word: "apple", domain: "apple.com", wholeWord: true },
  { title: "PayPal", word: "paypal", domain: "paypal.com" },
  { title: "Booking.com", word: "booking", domain: "booking.com", wholeWord: true },
  { title: "DHL", word: "dhl", domain: "dhl.com" },
  { title: "Coinbase", word: "coinbase", domain: "coinbase.com" },
  { title: "Ledger", word: "ledger", domain: "ledger.com" },
  { title: "Roblox", word: "roblox", domain: "roblox.com" },
];
const PAGE_SIZE = 100, PAGE_LIMIT = 20;

type Row = ScoringObservations["items"][number];
type Address = { record: Row; url: string; parts: AddressParts; score: number };
type Comparison = { result: ScoringResult; sourceName: string; services: NamedService[] };
type Records = { official: Address[]; phishing: Address[] };

function addressPath(result: ScoringResult, label: 0 | 1, search: string, limit: number, cursor?: string) {
  const query = new URLSearchParams({ observed_label: String(label), search, limit: String(limit) });
  if (cursor) query.set("cursor", cursor);
  return "/api/ml/scoring/results/" + encodeURIComponent(result.id) + "/observations?" + query;
}

/** 정상·피싱 레이블이 있는 분석에서 비교할 수 있는 서비스를 찾는다. 없으면 null. */
async function loadComparison(model: ModelRevision, signal: AbortSignal, onFound: () => void): Promise<Comparison | null> {
  const { read, readExisting } = analysisReader(signal);
  for (const { resultId, datasetId } of await completedScores(model, read)) {
    const result = await readExisting<ScoringResult>("/api/ml/scoring/results/" + encodeURIComponent(resultId));
    if (!result || result.model_revision_id !== model.id || !result.label_column) continue;
    const recorded = async (label: 0 | 1, search: string) =>
      (await read<ScoringObservations>(addressPath(result, label, search, 1))).items.length > 0;
    const services: NamedService[] = [];
    for (const service of SERVICES) {
      if (!await recorded(0, "//" + service.domain) && !await recorded(0, "." + service.domain)) continue;
      if (!await recorded(1, service.word)) continue;
      if (!services.length) onFound();
      services.push(service);
    }
    if (!services.length) continue;
    const dataset = await readExisting<Dataset>("/api/datasets/" + encodeURIComponent(datasetId));
    return { result, sourceName: dataset?.name ?? "", services };
  }
  return null;
}

/** 서비스의 공식 주소와 이름을 넣은 피싱 주소를 읽는다. 공식 주소처럼 보이는 짧은 주소가 앞에 온다. 읽은 서비스는 다시 조회하지 않는다. */
function useRecords(model: ModelRevision, result: ScoringResult, service: NamedService, retry: number) {
  const cache = useRef(new Map<string, Records>());
  const [, setVersion] = useState(0);
  const [error, setError] = useState("");
  const feature = model.features[0];
  useEffect(() => {
    if (cache.current.has(service.domain)) { setError(""); return; }
    const abort = new AbortController(), { read } = analysisReader(abort.signal);
    setError("");
    const pages = async (label: 0 | 1, search: string) => {
      const rows: Row[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < PAGE_LIMIT; page += 1) {
        const loaded = await read<ScoringObservations>(addressPath(result, label, search, PAGE_SIZE, cursor));
        rows.push(...loaded.items);
        cursor = loaded.next_cursor ?? undefined;
        if (!cursor) break;
      }
      return rows;
    };
    const addresses = (rows: Row[], accepts: (parts: AddressParts, service: NamedService) => boolean) => {
      const families = new Set<string>();
      return rows.flatMap(record => {
        const url = record.features[feature], parts = typeof url === "string" ? addressParts(url) : null;
        return typeof url === "string" && parts && accepts(parts, service) && typeof record.positive_score === "number"
          ? [{ record, url, parts, score: record.positive_score }] : [];
      }).sort((a, b) => disguiseOrder(a.parts, service) - disguiseOrder(b.parts, service) || a.url.length - b.url.length)
        .filter(({ parts }) => { const family = addressFamily(parts); return !families.has(family) && families.add(family); });
    };
    void (async () => {
      const official = await pages(0, service.domain), phishing = await pages(1, service.word);
      cache.current.set(service.domain, { official: addresses(official, belongsToService), phishing: addresses(phishing, namesService) });
      setVersion(value => value + 1);
    })().catch(cause => { if (!abort.signal.aborted) setError(formatError(cause)); });
    return () => abort.abort();
  }, [result.id, service, retry]);
  return { records: cache.current.get(service.domain), error };
}

export function AddressComparison({ model, disabled, onSelectInput }: {
  model: ModelRevision; disabled: boolean; onSelectInput: (input: ObservationExperiment) => void;
}) {
  return <ComparisonLoader model={model} label="주소 비교" height={600} load={loadComparison}>{comparison =>
    <ServiceComparison key={comparison.result.id} model={model} comparison={comparison} disabled={disabled} onSelectInput={onSelectInput} />}
  </ComparisonLoader>;
}

function ServiceComparison({ model, comparison, disabled, onSelectInput }: {
  model: ModelRevision; comparison: Comparison; disabled: boolean; onSelectInput: (input: ObservationExperiment) => void;
}) {
  const { result, services, sourceName } = comparison;
  const [service, setService] = useState(services[0]);
  const [retry, setRetry] = useState(0);
  const endRef = useRef<HTMLDivElement>(null);
  const { records, error } = useRecords(model, result, service, retry);

  function apply(address: Address) {
    const input = scoredObservationInput(model, scoringReferenceFor(result), address.record, sourceName);
    if (!input) return;
    onSelectInput(input);
    scrollToInput(endRef);
  }

  return <section className="day-comparison" aria-label="주소 비교">
    <div className="day-comparison-heading"><div><h3>주소 비교</h3>
      <p><strong>{service.title}</strong> 공식 주소 · 서비스명 포함 피싱 주소</p></div></div>
    <div className="day-events" role="group" aria-label="서비스">{services.map(item => <button key={item.domain} type="button"
      className="secondary" aria-pressed={item === service} onClick={() => setService(item)}>{item.title}</button>)}</div>
    {error && <p role="alert">기록 조회 실패 · {error}{" "}
      <button type="button" className="ghost" onClick={() => setRetry(value => value + 1)}>다시 조회</button></p>}
    {!error && (!records ? <div className="address-comparison" />
      : records.official.length > 0 && records.phishing.length > 0
        ? <Addresses key={service.domain} model={model} records={records} disabled={disabled} onApply={apply} />
        : <p className="muted">비교 기록 없음</p>)}
    <div ref={endRef} className="day-comparison-end" />
  </section>;
}

function Addresses({ model, records, disabled, onApply }: {
  model: ModelRevision; records: Records; disabled: boolean; onApply: (address: Address) => void;
}) {
  const classification = model.runtime.classification;
  const threshold = classification?.threshold ?? NaN, labels = classification?.labels ?? ["정상", "피싱"];
  const predicted = (address: Address) => address.record.predicted_class ?? (address.score >= threshold ? 1 : 0);
  // 모델이 찾아낸 주소를 먼저, 놓친 주소를 그다음 묶음으로 나눈다.
  const groups = [1, 0].map(label => ({ label, addresses: records.phishing.filter(item => predicted(item) === label) }))
    .filter(group => group.addresses.length > 0);
  const [selected, setSelected] = useState(groups[0].addresses[0]);
  const shown = predicted(selected), official = records.official[0];

  const columns = [{ tone: "usual", title: "공식 주소", address: official }, { tone: "event", title: "피싱 주소", address: selected }];
  const rows: [string, (address: Address) => ReactNode][] = [
    ["주소", address => <AddressText value={address.url} />],
    ["실제 도메인", address => <b>{address.parts.domain}</b>],
    ["도메인 앞", address => address.parts.before || "없음"],
    ["경로", address => address.parts.path === "/" ? "없음" : address.parts.path],
  ];
  return <div className="address-comparison">
    <div className="address-list">
      <span>피싱 주소 {records.phishing.length.toLocaleString("ko-KR")}개</span>
      <div className="address-groups" role="group" aria-label="모델 탐지 여부">{groups.map(({ label, addresses }) =>
        <button key={label} type="button" className="secondary" aria-pressed={label === shown}
          onClick={() => setSelected(addresses[0])}>{label ? "탐지" : "미탐지"} {addresses.length.toLocaleString("ko-KR")}개</button>)}</div>
      <div className="address-options" role="group" aria-label="피싱 주소">{groups.find(group => group.label === shown)?.addresses.map(address =>
        <button key={address.record.row_index} type="button" className="ghost" aria-pressed={address === selected} onClick={() => setSelected(address)}>
          <AddressText value={address.url} hostOnly /></button>)}</div>
    </div>
    <div className="day-counts address-pair">
      <div className="day-counts-head"><span />
        {columns.map(({ tone, title, address }) => <div key={tone} className={"day-panel-" + tone}><h4>{title}</h4>
          <dl><div><dt>{labels[1]} 점수</dt><dd>{scoreText(address.score)}</dd></div>
            <div><dt>모델 분류</dt><dd>{labels[predicted(address)]}</dd></div></dl></div>)}
      </div>
      {rows.map(([label, content]) => <div className="day-count-row address-row" key={label}><span>{label}</span>
        {columns.map(({ tone, address }) => <div key={tone} className={"address-cell address-" + tone}>{content(address)}</div>)}</div>)}
      <div className="day-counts-actions"><small>공식 여부 기준 · 실제 도메인</small>
        {columns.map(({ tone, title, address }) => <button key={tone} type="button" className="secondary" disabled={disabled}
          onClick={() => onApply(address)}>{title} 적용 <ArrowRight size={14} aria-hidden="true" /></button>)}</div>
    </div>
  </div>;
}
