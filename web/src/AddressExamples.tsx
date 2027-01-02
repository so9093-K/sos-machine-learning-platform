/** 고쳐 볼 수 있는 예시 주소. 서비스의 공식 주소와, 저장된 기록에서 그 서비스명이 들어간 피싱 주소를 제공한다. */
import { useEffect, useState, type ReactNode } from "react";
import { formatError } from "./api";
import { addressFamily, addressParts, disguiseOrder, namesService, type NamedService } from "./address-parts";
import { AddressText } from "./AddressText";
import { analysisReader, completedScores } from "./playground-analyses";
import type { ModelRevision, ScoringObservations, ScoringResult } from "./types";

/** 이름이 자주 도용되는 서비스와 그 서비스가 소유한 도메인. */
const SERVICES: readonly NamedService[] = [
  { title: "PayPal", word: "paypal", domain: "paypal.com" },
  { title: "Facebook", word: "facebook", domain: "facebook.com" },
  { title: "Instagram", word: "instagram", domain: "instagram.com" },
  { title: "Netflix", word: "netflix", domain: "netflix.com" },
  { title: "Apple", word: "apple", domain: "apple.com", wholeWord: true },
  { title: "WhatsApp", word: "whatsapp", domain: "whatsapp.com" },
  { title: "Booking.com", word: "booking", domain: "booking.com", wholeWord: true },
  { title: "DHL", word: "dhl", domain: "dhl.com" },
  { title: "Coinbase", word: "coinbase", domain: "coinbase.com" },
  { title: "Ledger", word: "ledger", domain: "ledger.com" },
  { title: "Roblox", word: "roblox", domain: "roblox.com" },
];
const PAGE_SIZE = 100, SHOWN = 6;
const officialAddress = (service: NamedService) => "https://www." + service.domain + "/";
export const START_ADDRESS = officialAddress(SERVICES[0]);

/** 정답 레이블이 있는 분석의 피싱 주소 중 서비스의 공식 주소처럼 보이는 짧은 주소. */
async function phishingAddresses(model: ModelRevision, service: NamedService, resultId: string, signal: AbortSignal) {
  const query = new URLSearchParams({ observed_label: "1", search: service.word, limit: String(PAGE_SIZE) });
  const page = await analysisReader(signal).read<ScoringObservations>("/api/ml/scoring/results/" + encodeURIComponent(resultId) + "/observations?" + query);
  const families = new Set<string>();
  return page.items.flatMap(row => {
    const url = row.features[model.features[0]], parts = typeof url === "string" ? addressParts(url) : null;
    return typeof url === "string" && parts && namesService(parts, service) ? [{ url, parts }] : [];
  }).sort((a, b) => disguiseOrder(a.parts, service) - disguiseOrder(b.parts, service) || a.url.length - b.url.length)
    .filter(({ parts }) => { const family = addressFamily(parts); return !families.has(family) && families.add(family); })
    .slice(0, SHOWN).map(item => item.url);
}

export function AddressExamples({ model, selected, disabled, onPick, children }: {
  model: ModelRevision; selected: string; disabled: boolean; onPick: (url: string) => void; children?: ReactNode;
}) {
  const [service, setService] = useState(SERVICES[0]);
  // undefined는 조회 중, null은 레이블이 있는 분석이 없는 상태다.
  const [resultId, setResultId] = useState<string | null>();
  const [found, setFound] = useState<Record<string, string[]>>({});
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const abort = new AbortController(), { read, readExisting } = analysisReader(abort.signal);
    setError("");
    void (async () => {
      for (const score of await completedScores(model, read)) {
        const result = await readExisting<ScoringResult>("/api/ml/scoring/results/" + encodeURIComponent(score.resultId));
        if (result?.model_revision_id === model.id && result.label_column) return result.id;
      }
      return null;
    })().then(id => { if (!abort.signal.aborted) setResultId(id); })
      .catch(cause => { if (!abort.signal.aborted) setError(formatError(cause)); });
    return () => abort.abort();
  }, [model.id, retry]);
  useEffect(() => {
    if (!resultId || found[service.domain]) return;
    const abort = new AbortController();
    setError("");
    void phishingAddresses(model, service, resultId, abort.signal)
      .then(urls => { if (!abort.signal.aborted) setFound(previous => ({ ...previous, [service.domain]: urls })); })
      .catch(cause => { if (!abort.signal.aborted) setError(formatError(cause)); });
    return () => abort.abort();
  }, [resultId, service, retry]);

  const option = (url: string, kind: "공식" | "피싱") => <button key={url} type="button" className="ghost address-option"
    aria-pressed={url === selected} disabled={disabled} onClick={() => onPick(url)}><small data-kind={kind}>{kind}</small><AddressText value={url} /></button>;
  return <section className="address-examples" aria-label="예시 주소">
    <div className="address-examples-heading"><h3>예시 주소</h3>{children}</div>
    <div className="address-services" role="group" aria-label="서비스">{SERVICES.map(item => <button key={item.domain} type="button"
      className="ghost" aria-pressed={item === service} onClick={() => setService(item)}>{item.title}</button>)}</div>
    <div className="address-options">{option(officialAddress(service), "공식")}{found[service.domain]?.map(url => option(url, "피싱"))}</div>
    {error && <p role="alert">예시 조회 실패 · {error}{" "}
      <button type="button" className="ghost" onClick={() => setRetry(value => value + 1)}>다시 조회</button></p>}
  </section>;
}
