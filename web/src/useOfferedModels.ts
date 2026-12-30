import { useCallback, useEffect, useRef, useState } from "react";
import { formatError, request } from "./api";
import type { ModelOffering, ModelOfferingPage } from "./types";

/** 현재 제공 목록은 조회 응답이 정본이다. 다시 조회할 때 철회된 이전 판본을 보존하지 않는다. */
export function useOfferedModels({topicId, search}: {topicId?: string; search?: string} = {}) {
  const params = new URLSearchParams({limit: "50"});
  if (topicId) params.set("topic_id", topicId);
  if (search?.trim()) params.set("search", search.trim());
  const path = "/api/ml/offered-models?" + params.toString();
  const [loadedPath, setLoadedPath] = useState("");
  const [items, setItems] = useState<ModelOffering[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const generation = useRef(0);
  const busyCursor = useRef<string | null>(null);
  const refresh = useCallback(async () => {
    const id = ++generation.current;
    busyCursor.current = null;
    setLoadedPath(path); setItems(null); setNextCursor(null); setLoading(true); setLoadingMore(false); setError("");
    try {
      const page = await request<ModelOfferingPage>(path);
      if (id === generation.current) { setItems(page.items); setNextCursor(page.next_cursor ?? null); }
    } catch (cause) {
      if (id === generation.current) setError(formatError(cause));
    } finally { if (id === generation.current) setLoading(false); }
  }, [path]);
  useEffect(() => {
    void refresh();
    return () => { ++generation.current; };
  }, [refresh]);
  async function loadMore() {
    const cursor = nextCursor;
    if (loadedPath !== path || !cursor || busyCursor.current || loading) return;
    const id = generation.current;
    busyCursor.current = cursor;
    setLoadingMore(true); setError("");
    try {
      const page = await request<ModelOfferingPage>(
        path + "&cursor=" + encodeURIComponent(cursor));
      if (id !== generation.current) return;
      setItems(previous => [...new Map([...(previous ?? []), ...page.items].map(item => [item.model.id, item])).values()]);
      setNextCursor(page.next_cursor ?? null);
    } catch (cause) {
      if (id === generation.current) setError(formatError(cause));
    } finally {
      if (id === generation.current) { busyCursor.current = null; setLoadingMore(false); }
    }
  }
  const current = loadedPath === path;
  return { items: current ? items : null, nextCursor: current ? nextCursor : null,
    loading: !current || loading, loadingMore: current && loadingMore,
    error: current ? error : "", refresh, loadMore };
}
