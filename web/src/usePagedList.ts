import { useRef, useState } from "react";
import { request } from "./api";
import { mergeByKey } from "./collections";

/** 키셋 페이지 목록의 병합·경합·기존 페이지 보존을 공통화한다.
 *
 *  @param url 페이지 크기까지 포함한 조회 주소. 이전 페이지는 cursor를 덧붙여 조회한다.
 *  @param keyOf 같은 항목을 구별하는 식별자.
 */
export function usePagedList<T>(url: string, keyOf: (item: T) => string) {
  const [items, setItems] = useState<T[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const generation = useRef(0);
  const retainedOldPages = useRef(false);
  const inFlightCursor = useRef<string | null>(null);

  async function refresh(): Promise<void> {
    const current = ++generation.current;
    const page = await request<{ items: T[]; next_cursor?: string | null }>(url);
    // 수동 갱신과 폴링이 겹치면 이미 시작된 더 최근 요청이 우선이다.
    if (generation.current !== current) return;
    setItems(previous => retainedOldPages.current ? mergeByKey(page.items, previous, keyOf) : page.items);
    if (!retainedOldPages.current) setNextCursor(page.next_cursor ?? null);
  }

  async function loadMore(): Promise<void> {
    const cursor = nextCursor;
    if (!cursor || inFlightCursor.current === cursor) return;
    inFlightCursor.current = cursor;
    try {
      const page = await request<{ items: T[]; next_cursor?: string | null }>(
        `${url}&cursor=${encodeURIComponent(cursor)}`);
      // 백그라운드 refresh는 같은 목록의 첫 페이지만 바꾼다.
      // 안정적인 키셋 cursor로 조회한 과거 페이지는 버리지 않고 최신 상태 뒤에 합친다.
      setItems(previous => mergeByKey(previous, page.items, keyOf));
      setNextCursor(page.next_cursor ?? null);
      retainedOldPages.current = true;
    } finally {
      if (inFlightCursor.current === cursor) inFlightCursor.current = null;
    }
  }

  return { items, nextCursor, refresh, loadMore };
}
