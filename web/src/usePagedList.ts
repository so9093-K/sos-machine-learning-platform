import { useRef, useState } from "react";
import { request } from "./api";
import { mergeByKey } from "./collections";

type Page<T> = {items:T[]; next_cursor?:string|null};
type List<T> = {url:string;items:T[];nextCursor:string|null;pages:number};

/** 페이지 목록의 범위·경합·갱신을 하나의 조회 상태로 관리한다. */
export function usePagedList<T>(url: string, keyOf: (item: T) => string) {
  const [state, setState] = useState<List<T>>({url,items:[],nextCursor:null,pages:0});
  const scope = useRef(url);
  const generation = useRef(0);
  const busyCursor = useRef<string|null>(null);
  const refreshing = useRef<number|null>(null);
  if (scope.current !== url) {
    scope.current = url;
    ++generation.current;
    busyCursor.current = null;
    refreshing.current = null;
  }
  const current:List<T> = state.url === url ? state : {url,items:[],nextCursor:null,pages:0};
  const read = (cursor?:string|null) => request<Page<T>>(url+(cursor ? "&cursor="+encodeURIComponent(cursor) : ""));

  async function refresh(): Promise<void> {
    const id = ++generation.current;
    refreshing.current = id;
    busyCursor.current = null;
    // 첫 페이지만 섞으면 이전 페이지의 작업 상태·평가가 영구적으로 남는다.
    // 사용자가 조회한 범위를 최신 cursor로 다시 읽어 정확한 목록을 교체한다.
    let items:T[] = [], pages = 0, cursor:string|null = null;
    try {
      do {
        const page = await read(cursor);
        if (scope.current !== url || generation.current !== id) return;
        items = mergeByKey(items,page.items,keyOf);
        cursor = page.next_cursor ?? null;
        pages++;
      } while (cursor && pages < Math.max(1,current.pages));
      setState({url,items,nextCursor:cursor,pages});
    } catch(cause) {
      if(scope.current===url&&generation.current===id)throw cause;
    } finally {
      if (refreshing.current === id) refreshing.current = null;
    }
  }

  async function loadMore(): Promise<void> {
    const cursor = current.nextCursor;
    if (!cursor || busyCursor.current || refreshing.current !== null) return;
    const id = generation.current;
    busyCursor.current = cursor;
    try {
      const page = await read(cursor);
      if (scope.current !== url || generation.current !== id) return;
      setState(previous => previous.url === url && previous.nextCursor === cursor ?
        {url,items:mergeByKey(previous.items,page.items,keyOf),nextCursor:page.next_cursor??null,pages:previous.pages+1}
        : previous);
    } catch(cause) {
      if(scope.current===url&&generation.current===id)throw cause;
    } finally {
      if (generation.current === id && busyCursor.current === cursor) busyCursor.current = null;
    }
  }
  return {items:current.items,nextCursor:current.nextCursor,refresh,loadMore};
}
