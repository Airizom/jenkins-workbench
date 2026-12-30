import { expect, it } from "vitest";
import { trimHistoryCache } from "../src/history/HistoryCache";

it.each([
  { maxEntries: 3, maxItems: 10, retained: ["third", "first", "new"] },
  { maxEntries: 4, maxItems: 5, retained: ["first", "new"] }
])(
  "evicts oldest entries to meet limits of $maxEntries entries and $maxItems items",
  ({ maxEntries, maxItems, retained }) => {
    const cache = new Map(Object.entries({ first: 2, second: 1, third: 3 }));
    cache.delete("first");
    cache.set("first", 2);
    cache.set("new", 3);
    trimHistoryCache(cache, maxEntries, maxItems, (count) => count);
    expect([...cache.keys()]).toEqual(retained);
  }
);
