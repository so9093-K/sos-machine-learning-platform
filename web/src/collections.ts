/** 최신 페이지의 같은 항목이 우선하며, 과거에 로드한 항목은 보존한다. */
export function mergeByKey<T>(
  preferred: readonly T[], fallback: readonly T[], keyOf: (item: T) => string,
): T[] {
  const existing = new Set(preferred.map(keyOf));
  return [...preferred, ...fallback.filter(item => !existing.has(keyOf(item)))];
}

export function mergeById<T extends { id: string }>(preferred: readonly T[], fallback: readonly T[]): T[] {
  return mergeByKey(preferred, fallback, item => item.id);
}
