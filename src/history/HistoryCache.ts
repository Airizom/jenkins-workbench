export function trimHistoryCache<T>(
  cache: Map<string, T>,
  maxEntries: number,
  maxItems: number,
  itemCount: (entry: T) => number
): void {
  let total = 0;
  for (const entry of cache.values()) total += itemCount(entry);
  for (const [key, entry] of cache) {
    if (cache.size <= maxEntries && total <= maxItems) break;
    total -= itemCount(entry);
    cache.delete(key);
  }
}
