/** Playground에서 실제 기록으로 실험하는 화면들이 함께 쓰는 조회와 이동. */
import { useEffect, useRef, useState, type RefObject } from "react";
import { formatError, request } from "./api";
import type { ScoringTimeline } from "./types";

/** 조회를 하나씩 순서대로 실행한다. 저장 결과 조회는 동시 실행 수가 제한되어 한꺼번에 요청하면 거절될 수 있다.
 *  이미 읽은 구간은 다시 읽지 않으며, 더 이상 표시하지 않는 구간의 대기는 중단한다. */
export function useTimelines(paths: readonly string[], retry: number, delay = 0) {
  const cache = useRef(new Map<string, ScoringTimeline>());
  const [, setVersion] = useState(0);
  const [error, setError] = useState("");
  const key = paths.join("\n");
  useEffect(() => {
    const abort = new AbortController();
    setError("");
    const timer = window.setTimeout(() => void (async () => {
      try {
        for (const path of paths) {
          if (cache.current.has(path)) continue;
          cache.current.set(path, await request<ScoringTimeline>(path, { signal: abort.signal }));
          setVersion(value => value + 1);
        }
      } catch (cause) { if (!abort.signal.aborted) setError(formatError(cause)); }
    })(), delay);
    return () => { window.clearTimeout(timer); abort.abort(); };
  }, [key, retry]);
  return { pages: paths.map(path => cache.current.get(path)), error };
}

/** 고른 기록을 적용한 실험 입력이 보이도록 비교 영역의 끝으로 이동한다. */
export function scrollToInput(end: RefObject<HTMLElement | null>) {
  requestAnimationFrame(() => end.current?.scrollIntoView({ block: "start",
    behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }));
}
