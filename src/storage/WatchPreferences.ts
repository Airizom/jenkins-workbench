export const WATCH_CATEGORIES = [
  "failure",
  "unstable",
  "recovery",
  "success",
  "other",
  "pendingInput",
  "watchError"
] as const;
export type WatchCategory = (typeof WATCH_CATEGORIES)[number];

export interface WatchPreferences {
  categories?: WatchCategory[];
  mutedUntil?: number | "indefinite";
}

export function readWatchPreferences(value: WatchPreferences | undefined): WatchPreferences {
  const categories = value?.categories;
  const expiry = value?.mutedUntil;
  return {
    ...(Array.isArray(categories) &&
    categories.every((category) => WATCH_CATEGORIES.includes(category))
      ? { categories: [...new Set(categories)] }
      : {}),
    ...(expiry === "indefinite" ||
    (typeof expiry === "number" &&
      Number.isSafeInteger(expiry) &&
      expiry > 0 &&
      expiry <= 8640000000000000)
      ? { mutedUntil: expiry }
      : {})
  };
}

export function isWatchMuted(preferences?: WatchPreferences, now = Date.now()) {
  const expiry = preferences?.mutedUntil;
  return expiry === "indefinite" || (typeof expiry === "number" && expiry > now);
}
