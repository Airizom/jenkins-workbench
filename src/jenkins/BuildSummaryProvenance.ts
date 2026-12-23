import type { JenkinsBuildDetails } from "./types";

// A lightweight poll can carry an incomplete summary forward. Keep this
// panel-only marker out of Jenkins DTOs and persisted webview state.
const incompleteSummaries = new WeakSet<JenkinsBuildDetails>();
export function markIncompleteSummary(details: JenkinsBuildDetails) {
  incompleteSummaries.add(details);
}
export function incompleteSummary(details: JenkinsBuildDetails) {
  return incompleteSummaries.has(details);
}

export function copyBuildSummary(details: JenkinsBuildDetails) {
  const copy = { ...details };
  if (incompleteSummary(details)) markIncompleteSummary(copy);
  return copy;
}
