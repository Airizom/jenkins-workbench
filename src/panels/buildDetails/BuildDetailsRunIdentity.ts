import type { BuildRelationship } from "../../jenkins/BuildRelationships";
import type { JenkinsEnvironmentRef } from "../../jenkins/JenkinsEnvironmentRef";
import { resolvePermalinkBuildIdentity } from "../../jenkins/PermalinkBuildUrl";
import { isJenkinsBuildPermalink, type JenkinsBuildDetails } from "../../jenkins/types";
import {
  normalizeJenkinsUrlForComparison,
  resolveBuildIdentityForEnvironment,
  resolveLiteralBuildZeroUrl
} from "../../jenkins/urls";
import {
  type BuildRunExpectation,
  buildResultsCompatible,
  isBuildQueueId,
  matchesSelectedRun,
  selectedBuildRun
} from "../../shared/build/BuildCompletionEvidence";

export interface PanelRunSelection extends BuildRunExpectation {
  timestamp?: number;
}

export function relationshipSelection(target: BuildRelationship): PanelRunSelection {
  const run = selectedBuildRun({ ...target, result: target.result ?? undefined });
  const timestamp = target.timestamp;
  return typeof timestamp === "number" && Number.isSafeInteger(timestamp) && timestamp > 0
    ? { ...run, timestamp }
    : run;
}

export function matchesPanelSelection(selection: PanelRunSelection, details: JenkinsBuildDetails) {
  return (
    matchesSelectedRun(selection, details) &&
    (selection.timestamp === undefined ||
      details.timestamp === undefined ||
      selection.timestamp === details.timestamp)
  );
}

export { incompleteSummary, markIncompleteSummary } from "../../jenkins/BuildSummaryProvenance";
export const INCOMPLETE_SUMMARY_WARNING =
  "The latest build summary could not be verified. Some details may be incomplete. Refresh to retry.";

export const RUN_CONFLICT_WARNING =
  "Jenkins returned conflicting run information. Build details are incomplete. Refresh to retry.";
export class BuildRunConflictError extends Error {
  constructor() {
    super(RUN_CONFLICT_WARNING);
  }
}

/** Compare Jenkins-reported paths against the pinned endpoint, accounting
 * for configured public origins, controller prefixes and project children. */
export function corroboratesPanelUrl(
  environmentUrl: string,
  run: PanelRunTarget,
  reported?: string
) {
  if (reported === undefined || reported === "") return true;
  if (typeof reported !== "string") return false;
  if (run.buildNumber === 0)
    return resolveLiteralBuildZeroUrl(environmentUrl, reported, "reported") === run.buildUrl;
  const selected = resolveBuildIdentityForEnvironment(
    environmentUrl,
    run.buildUrl,
    "comparison",
    run,
    "configured"
  );
  const observed = resolveBuildIdentityForEnvironment(environmentUrl, reported, "comparison", run);
  return (
    !!selected &&
    !!observed &&
    observed.buildNumber === run.buildNumber &&
    selected.buildUrl === observed.buildUrl
  );
}

function consistentNumber(a?: number, b?: number) {
  return a === undefined || b === undefined || a === b;
}

function fillSummaryIdentity(full: JenkinsBuildDetails, live: JenkinsBuildDetails) {
  for (const key of ["queueId", "timestamp", "url", "result", "building"] as const) {
    if (key === "result" && live.building !== false && full.building === false) continue;
    if (full[key] == null && live[key] != null) Object.assign(full, { [key]: live[key] });
  }
}

/** Merge compatible evidence on the private summary snapshot, preserving its
 * request order. A running observation may finish during this second read. */
export function reconcilePanelSummary(
  environmentUrl: string,
  run: PanelRunTarget,
  live: JenkinsBuildDetails,
  full: JenkinsBuildDetails,
  retained?: PanelRunTarget & { timestamp?: number }
) {
  // An explicit replacement in the first read starts its own constraints.
  // A partial status, however, cannot erase the selected run's evidence.
  const sameSelection =
    retained?.buildUrl === run.buildUrl &&
    consistentNumber(live.queueId, retained.queueId) &&
    consistentNumber(live.timestamp, retained.timestamp);
  const queue = live.queueId ?? (sameSelection ? retained.queueId : undefined);
  const stamp = live.timestamp ?? (sameSelection ? retained.timestamp : undefined);
  if (
    full.number === live.number &&
    (live.building !== false || full.building !== true) &&
    consistentNumber(full.queueId, queue) &&
    corroboratesPanelUrl(environmentUrl, run, live.url) &&
    corroboratesPanelUrl(environmentUrl, run, full.url) &&
    (live.building !== false || buildResultsCompatible(live.result, full.result)) &&
    consistentNumber(stamp, full.timestamp)
  ) {
    fillSummaryIdentity(full, live);
    return true;
  }
  return false;
}

function hasTestCounts(action: unknown): boolean {
  return (
    !!action &&
    typeof action === "object" &&
    ("failCount" in action || "skipCount" in action || "totalCount" in action)
  );
}

/** Live actions include stubs for static data. Preserve corroborated causes
 * and revisions while replacing the test counts with the latest observation. */
export function mergeLiveTestCounts(
  previous: JenkinsBuildDetails["actions"],
  live: JenkinsBuildDetails["actions"]
) {
  if (!Array.isArray(live)) return previous;
  const tests = live.filter(hasTestCounts);
  const actions = Array.isArray(previous) ? previous : [];
  if (!tests.length && !actions.some(hasTestCounts)) return previous;
  return [...actions.filter((action) => !hasTestCounts(action)), ...tests];
}

function recoverStaticFields(full: JenkinsBuildDetails, prior: JenkinsBuildDetails) {
  let incomplete = false;
  // Artifact fallback is resolved at commit time. The browser may
  // refresh the list while the poll is still awaiting other responses.
  if (full.artifacts === undefined && prior.artifacts !== undefined) incomplete = true;
  const hasChanges = full.changeSet !== undefined || full.changeSets !== undefined;
  for (const key of [
    "_class",
    "estimatedDuration",
    "keepLog",
    "displayName",
    "fullDisplayName",
    "description",
    "culprits",
    "builtOn",
    "workspace",
    "assignedLabels",
    "timestamp",
    "startTimeMillis",
    "startTimeInMillis",
    "queueDurationMillis",
    "inQueueSince",
    "previousBuild",
    "nextBuild",
    "changeSet",
    "changeSets"
  ] as const) {
    if (hasChanges && (key === "changeSet" || key === "changeSets")) continue;
    if (full[key] !== undefined || prior[key] === undefined) continue;
    Object.assign(full, { [key]: prior[key] });
    incomplete = true;
  }
  return incomplete;
}

/** The full request can omit fields available on a smaller projection. Keep
 * explicit values (including empty collections) authoritative. Only reuse
 * static fields from a snapshot verified against the selected run. */
export function recoverPanelFields(
  full: JenkinsBuildDetails,
  live: JenkinsBuildDetails,
  prior?: JenkinsBuildDetails
) {
  let incomplete = false;
  for (const key of [
    "_class",
    "duration",
    "estimatedDuration",
    "keepLog",
    "displayName",
    "fullDisplayName"
  ] as const) {
    if (full[key] === undefined && live[key] !== undefined)
      Object.assign(full, { [key]: live[key] });
  }
  if (full.actions === undefined && (prior?.actions || live.actions)) {
    full.actions = mergeLiveTestCounts(prior?.actions, live.actions);
    incomplete = true;
  }
  if (prior) {
    incomplete = recoverStaticFields(full, prior) || incomplete;
  }
  return incomplete;
}

/** Identify a numbered panel endpoint that returned details for a different run. */
export function mismatchedPanelRunUrl(
  environment: JenkinsEnvironmentRef,
  panelUrl: string | undefined,
  observedNumber: number
): string | undefined {
  if (!panelUrl) return undefined;
  const requested = normalizeJenkinsUrlForComparison(panelUrl, environment.url);
  const match = requested.match(/\/(\d+)\/$/);
  if (!match) return undefined;
  const buildNumber = Number(match[1]);
  if (!Number.isSafeInteger(buildNumber) || buildNumber === observedNumber) return undefined;
  if (requested.startsWith(normalizeJenkinsUrlForComparison(environment.url))) return requested;
  return (
    resolveBuildIdentityForEnvironment(environment.url, requested, "request", { buildNumber })
      ?.buildUrl ?? requested
  );
}

/** Pin a known permalink using its configured job path and the returned run number. */
export function requestedPanelRun(
  environmentUrl: string,
  panelUrl: string | undefined,
  number: number,
  purpose: "request" | "comparison" | "share",
  reportedUrl?: string
) {
  if (!panelUrl || !Number.isSafeInteger(number) || number <= 0) return undefined;
  const requested = normalizeJenkinsUrlForComparison(panelUrl, environmentUrl);
  if (!requested.startsWith(normalizeJenkinsUrlForComparison(environmentUrl))) return undefined;
  const lastSegment = requested.split("/").at(-2);
  if (lastSegment && isJenkinsBuildPermalink(lastSegment)) {
    return resolvePermalinkBuildIdentity(
      environmentUrl,
      new URL("../", requested).href,
      number,
      reportedUrl,
      purpose
    );
  }
  // Only a directly supplied numbered URL can corroborate an opaque plugin route.
  return resolveBuildIdentityForEnvironment(
    environmentUrl,
    requested,
    purpose,
    { buildNumber: number },
    "configured"
  );
}

/** Resolve the displayed run for sharing and actions that also support legacy build zero. */
export function resolveDisplayedRun(
  environment: JenkinsEnvironmentRef | undefined,
  panelUrl: string | undefined,
  details: JenkinsBuildDetails | undefined,
  purpose: "request" | "comparison" | "share" = "request"
) {
  if (
    !environment ||
    !panelUrl ||
    !details ||
    mismatchedPanelRunUrl(environment, panelUrl, details.number)
  )
    return undefined;
  if (details.number === 0) {
    const buildUrl = resolveLiteralBuildZeroUrl(environment.url, panelUrl, "configured");
    return buildUrl ? { buildUrl, buildNumber: 0, label: "#0" } : undefined;
  }
  const identity =
    requestedPanelRun(environment.url, panelUrl, details.number, purpose, details.url) ??
    (details.url &&
      resolveBuildIdentityForEnvironment(environment.url, details.url, purpose, {
        buildNumber: details.number
      }));
  return identity && identity.buildNumber === details.number ? identity : undefined;
}

/** Bound to a numbered Jenkins Run, including any queue identity its response supplies. */
export interface PanelRunTarget {
  buildNumber: number;
  buildUrl: string;
  queueId?: number;
  result?: string;
}

export function resolvePanelRunTarget(
  environment: JenkinsEnvironmentRef | undefined,
  panelUrl: string | undefined,
  details: JenkinsBuildDetails | undefined
): PanelRunTarget | undefined {
  if (!details) return undefined;
  const identity = resolveDisplayedRun(environment, panelUrl, details);
  return (
    identity && {
      buildUrl: identity.buildUrl,
      buildNumber: identity.buildNumber,
      queueId: isBuildQueueId(details.queueId) ? details.queueId : undefined,
      result: details.result
    }
  );
}
