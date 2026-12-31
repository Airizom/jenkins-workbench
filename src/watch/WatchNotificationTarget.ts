import { resolveBuildResultClass } from "../formatters/BuildStatusFormatters";
import { completionResultFromColor } from "../formatters/CompletionFormatters";
import type { JenkinsEnvironmentRef } from "../jenkins/JenkinsEnvironmentRef";
import {
  resolvePermalinkBuildIdentity,
  resolvePermalinkBuildZeroUrl
} from "../jenkins/PermalinkBuildUrl";
import { corroboratesBuildUrl } from "../jenkins/ReportedBuildUrl";
import type { JenkinsBuildSummary, JenkinsJob } from "../jenkins/types";
import {
  comparisonJobIdentity,
  ensureTrailingSlash,
  parseSavedComparisonUrl
} from "../jenkins/urls";
import {
  buildResultsCompatible,
  isBuildQueueId,
  isBuildTimestamp
} from "../shared/build/BuildCompletionEvidence";
import type { WatchedJobEntry } from "../storage/JenkinsWatchStore";
import type { WatchBuildContext, WatchBuildNotification, WatchContext } from "./StatusNotifier";
import { formatWatchJobLabel } from "./WatchJobLabelFormatter";

export function watchContext(
  { scope, environmentId, url, name }: JenkinsEnvironmentRef,
  entry: WatchedJobEntry,
  jobName?: string
): WatchContext {
  const base = parseSavedComparisonUrl(url) ? url : "";
  const jobUrl = parseSavedComparisonUrl(entry.jobUrl, ensureTrailingSlash(base))?.href ?? "";
  return {
    environment: { scope, environmentId, url: base, name },
    storedJobUrl: entry.jobUrl,
    jobLabel: formatWatchJobLabel(entry, jobName || entry.jobName || jobUrl || "(unknown)"),
    jobUrl
  };
}

type EventKind = WatchBuildNotification["kind"];

function supportsEvent(kind: EventKind, job: JenkinsJob, build: JenkinsBuildSummary) {
  if (kind === "pendingInput") return build.building === true;
  if (build.building === true) return false;
  const result = resolveBuildResultClass(build.result);
  if (kind === "unstable") return result === "unstable";
  if (kind === "failure") return result === "failure";
  if (kind === "recovery") return result === "success";
  const terminal = completionResultFromColor(job.color);
  return !terminal || !build.result || resolveBuildResultClass(terminal) === result;
}

function conflictsWithOtherBuild(
  kind: EventKind,
  job: Pick<JenkinsJob, "lastBuild" | "lastCompletedBuild">,
  build: JenkinsBuildSummary
) {
  const other = kind === "pendingInput" ? job.lastCompletedBuild : job.lastBuild;
  if (!other) return false;
  if (other.number !== build.number) {
    if (isBuildQueueId(build.queueId) && other.queueId === build.queueId) return true;
    // A newer running build can coexist with an earlier terminal observation.
    return kind === "pendingInput"
      ? other.number > build.number
      : other.number < build.number || other.building === false;
  }
  return (
    kind === "pendingInput" ||
    other.building === true ||
    !buildResultsCompatible(build.result, other.result) ||
    (isBuildQueueId(other.queueId) &&
      isBuildQueueId(build.queueId) &&
      other.queueId !== build.queueId) ||
    (other.timestamp != null && build.timestamp != null && other.timestamp !== build.timestamp)
  );
}

function numberedUrl(context: WatchContext, job: JenkinsJob, build: JenkinsBuildSummary) {
  const {
    environment: { url: base },
    jobUrl
  } = context;
  if (!base || !jobUrl) return;
  const owner = comparisonJobIdentity(base, jobUrl, "configured");
  if (!owner) return;
  const root = ensureTrailingSlash(base);
  const reportedJob = job.url ? parseSavedComparisonUrl(job.url, root) : undefined;
  if (job.url && (!reportedJob || comparisonJobIdentity(base, job.url) !== owner)) return;
  const reportedJobUrl = ensureTrailingSlash(reportedJob?.href ?? jobUrl);
  // Pin each summary independently to the watched job. Overlapping builds
  // must not both claim the same endpoint, even when their numbers differ.
  function pin(summary: JenkinsBuildSummary) {
    const buildNumber = summary.number;
    const buildUrl =
      buildNumber === 0
        ? resolvePermalinkBuildZeroUrl(base, jobUrl, summary.url)
        : resolvePermalinkBuildIdentity(base, jobUrl, buildNumber, undefined)?.buildUrl;
    if (
      !buildUrl ||
      comparisonJobIdentity(base, new URL("../", buildUrl).href, "configured") !== owner
    )
      return;
    const run = { buildNumber, buildUrl, reportedJobUrl };
    return corroboratesBuildUrl(base, run, summary.url) ? run : undefined;
  }
  const other =
    build === job.lastBuild || build.number !== job.lastCompletedBuild?.number
      ? job.lastCompletedBuild
      : job.lastBuild;
  if (other?.url && !pin(other)) return;
  return pin(build);
}

/** A finished lastBuild may precede lastCompletedBuild or fill gaps in that same run. */
export function completedWatchBuild(
  job: Pick<JenkinsJob, "color" | "lastBuild" | "lastCompletedBuild">
) {
  const observed = selectCompletedBuild(job);
  if (
    !observed ||
    observed.result ||
    observed.building ||
    job.lastBuild?.building ||
    (job.lastBuild && job.lastBuild.number !== observed.number)
  )
    return observed;
  return { ...observed, result: completionResultFromColor(job.color) };
}

function selectCompletedBuild(job: Pick<JenkinsJob, "lastBuild" | "lastCompletedBuild">) {
  const { lastBuild: latest, lastCompletedBuild: completed } = job;
  if (
    latest?.building === false &&
    (!completed ||
      (latest.number > completed.number &&
        (!isBuildQueueId(latest.queueId) || latest.queueId !== completed.queueId)))
  )
    return latest;
  if (!completed) return;
  if (
    !latest ||
    latest.number !== completed.number ||
    conflictsWithOtherBuild("completion", job, completed)
  )
    return completed;
  return {
    ...completed,
    result: completed.result ?? latest.result,
    queueId: [completed.queueId, latest.queueId].find(isBuildQueueId),
    timestamp: [completed.timestamp, latest.timestamp].find(isBuildTimestamp)
  };
}

function eventBuild(job: JenkinsJob, kind: EventKind) {
  const pending = kind === "pendingInput";
  const observed = pending ? job.lastBuild : completedWatchBuild(job);
  if (!observed || conflictsWithOtherBuild(kind, job, observed)) return;
  const same = !pending && job.lastBuild?.number === observed.number ? job.lastBuild : undefined;
  const build = { ...observed, result: observed.result ?? same?.result };
  if (
    !Number.isSafeInteger(build.number) ||
    build.number < 0 ||
    (build.result != null && typeof build.result !== "string") ||
    !supportsEvent(kind, job, build)
  )
    return;
  // Only corroborating summaries of this same run may supply missing evidence.
  return {
    observed,
    result: build.result,
    queueId: [build.queueId, same?.queueId].find(isBuildQueueId),
    timestamp: [build.timestamp, same?.timestamp].find(isBuildTimestamp)
  };
}

export function watchBuildContext(
  environment: JenkinsEnvironmentRef,
  entry: WatchedJobEntry,
  job: JenkinsJob,
  kind: EventKind
): WatchBuildContext {
  const context = watchContext(environment, entry, job.name);
  const build = eventBuild(job, kind);
  if (!build) return context;
  const { observed, queueId, timestamp } = build;
  let run: ReturnType<typeof numberedUrl>;
  try {
    run = numberedUrl(context, job, observed);
  } catch {
    // Malformed plugin paths must not turn a successful job read into a polling error.
    return context;
  }
  if (!run) return context;
  const { buildNumber } = run;
  const numbered = { ...context, buildNumber };
  if (!queueId && !timestamp) return numbered;
  const pending = kind === "pendingInput";
  const other =
    pending || observed.number !== job.lastCompletedBuild?.number
      ? job.lastCompletedBuild
      : job.lastBuild;
  return {
    ...numbered,
    target: {
      ...run,
      ...(queueId ? { queueId, requireQueueId: true } : { requireTimestamp: true }),
      ...(!queueId &&
        other &&
        other.number !== buildNumber &&
        isBuildQueueId(other.queueId) && {
          excludedQueueId: other.queueId
        }),
      ...(timestamp && { timestamp }),
      ...(!pending && {
        completion: { result: build.result || completionResultFromColor(job.color) }
      })
    }
  };
}

export function watchStatusNotification(
  environment: JenkinsEnvironmentRef,
  entry: WatchedJobEntry,
  job: JenkinsJob,
  kind: Exclude<EventKind, "pendingInput"> | undefined
): WatchBuildNotification | undefined {
  if (!kind) return;
  const context = watchBuildContext(environment, entry, job, kind);
  return kind === "completion"
    ? { ...context, kind, result: completedWatchBuild(job)?.result, color: job.color }
    : { ...context, kind };
}
