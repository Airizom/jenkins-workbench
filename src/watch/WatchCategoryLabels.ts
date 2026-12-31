import type { WatchCategory } from "../storage/WatchPreferences";

export const WATCH_CATEGORY_LABELS: Record<WatchCategory, string> = {
  failure: "Failures",
  unstable: "Unstable builds",
  recovery: "Recoveries",
  success: "Successful completions",
  other: "Other completions",
  pendingInput: "Pending input requests",
  watchError: "Watch errors"
};
