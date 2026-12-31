import { randomUUID } from "node:crypto";
import type { JenkinsDataService } from "../../jenkins/JenkinsDataService";
import { corroboratesBuildUrl } from "../../jenkins/ReportedBuildUrl";
import type { JenkinsBuild, JenkinsBuildDetails } from "../../jenkins/types";
import {
  buildActionUrl,
  comparisonJobIdentity,
  formatJobUrlLabel,
  resolveBuildIdentityForEnvironment
} from "../../jenkins/urls";
import {
  isBuildQueueId,
  isBuildTimestamp,
  matchesBuildActionRun
} from "../../shared/build/BuildCompletionEvidence";
import type { JenkinsEnvironmentStore } from "../../storage/JenkinsEnvironmentStore";
import type { JenkinsFollowStore, SavedFollow } from "../../storage/JenkinsFollowStore";
import type { FollowEntry, FollowTarget } from "./BuildFollowEntry";
import type { FollowedBuild, FollowedQueueItem } from "./BuildFollowTypes";

export interface BuildFollowPersistence {
  store: JenkinsFollowStore;
  enabled(): boolean;
  environments: Pick<JenkinsEnvironmentStore, "listEnvironmentsWithScope" | "getSignInRequirement">;
}

/** Never serialize arbitrary labels, the live client reference, or request-local state. */
export function snapshotFollow(
  entry: FollowEntry,
  previous?: SavedFollow
): SavedFollow | undefined {
  const { target } = entry;
  const { environmentId, scope, url } = target.environment;
  const environment = { environmentId, scope, url };
  const id = previous?.id ?? randomUUID();
  if ("buildUrl" in target) {
    const runQueueId =
      entry.runQueueId ?? (entry.restored ? (previous?.queueId ?? target.queueId) : undefined);
    if (!isBuildQueueId(runQueueId) && !isBuildTimestamp(target.timestamp)) return;
    return {
      id,
      environment,
      buildUrl: target.buildUrl,
      buildNumber: target.buildNumber,
      queueId: runQueueId,
      inQueueSince: previous?.inQueueSince,
      timestamp: target.timestamp
    };
  }
  const jobUrl = target.taskUrl ? comparisonJobIdentity(url, target.taskUrl) : undefined;
  return {
    id,
    environment,
    queueId: target.queueId,
    jobUrl,
    ...(isBuildTimestamp(target.inQueueSince) && { inQueueSince: target.inQueueSince })
  };
}

export function restoredTarget(saved: SavedFollow): FollowTarget | undefined {
  const { environment, buildUrl, buildNumber, queueId, timestamp, jobUrl } = saved;
  if (buildUrl && buildNumber) {
    const run = resolveBuildIdentityForEnvironment(
      environment.url,
      buildUrl,
      "request",
      { buildNumber },
      "configured"
    );
    if (run?.buildNumber === buildNumber) return { ...run, environment, queueId, timestamp };
  } else if (isBuildQueueId(queueId)) {
    return {
      environment,
      queueId,
      taskUrl: jobUrl,
      inQueueSince: saved.inQueueSince,
      label: jobUrl ? formatJobUrlLabel(jobUrl, environment.url) : "Jenkins"
    };
  }
  return undefined;
}

/** A changed controller requires a matching start timestamp, even if it reuses the queue ID. */
export function matchesSavedRun(
  saved: SavedFollow,
  build: FollowedBuild,
  status: Pick<JenkinsBuildDetails, "number" | "url" | "timestamp" | "queueId">
): boolean {
  return (
    (!saved.inQueueSince || (status.timestamp ?? saved.timestamp ?? 0) >= saved.inQueueSince) &&
    matchesBuildActionRun(
      {
        buildNumber: build.buildNumber,
        timestamp: saved.timestamp,
        queueId: saved.queueId,
        requireQueueId: isBuildQueueId(saved.queueId),
        requireTimestamp: saved.controllerChanged || !isBuildQueueId(saved.queueId)
      },
      status
    ) &&
    corroboratesBuildUrl(build.environment.url, build, status.url)
  );
}

export function matchesSavedJob(
  queue: FollowedQueueItem,
  build: FollowedBuild,
  savedJobUrl?: string
): boolean {
  if (
    queue.inQueueSince &&
    isBuildTimestamp(build.timestamp) &&
    build.timestamp < queue.inQueueSince
  )
    return false;
  // Live task URLs can still point behind a reverse proxy. The snapshot
  // already resolved the reported path against the public controller.
  const taskUrl = savedJobUrl ?? queue.taskUrl;
  if (!taskUrl) return true;
  const base = queue.environment.url;
  const job = comparisonJobIdentity(base, taskUrl, "configured");
  return (
    !!job && job === comparisonJobIdentity(base, new URL("../", build.buildUrl).href, "configured")
  );
}

function recoveredBuild(
  queue: FollowedQueueItem,
  job: string,
  run: JenkinsBuild,
  candidate?: FollowedBuild
) {
  const { environment, queueId } = queue;
  if (!Number.isSafeInteger(run.number) || run.number <= 0) return;
  // Offset pages can repeat a boundary run after a new build starts.
  if (
    candidate &&
    (run.number !== candidate.buildNumber ||
      (run.timestamp !== undefined &&
        candidate.timestamp !== undefined &&
        run.timestamp !== candidate.timestamp))
  )
    return;
  const build: FollowedBuild = {
    environment,
    buildNumber: run.number,
    buildUrl: buildActionUrl(job, `${run.number}/`),
    label: `${queue.label} #${run.number}`,
    queueId,
    timestamp: run.timestamp ?? candidate?.timestamp
  };
  if (!corroboratesBuildUrl(environment.url, build, run.url)) return;
  return build;
}

function matchesQueueItem(queue: FollowedQueueItem, run: JenkinsBuild) {
  return (
    run?.queueId === queue.queueId &&
    (!queue.inQueueSince || !isBuildTimestamp(run.timestamp) || run.timestamp >= queue.inQueueSince)
  );
}

/** The queue endpoint may disappear minutes after dispatch. Search only its original job. */
export async function recoverExpiredQueue(
  getBuilds: JenkinsDataService["getBuildsForJob"],
  queue: FollowedQueueItem,
  active: () => boolean
): Promise<FollowedBuild | undefined> {
  const { environment, taskUrl } = queue;
  const job = taskUrl && comparisonJobIdentity(environment.url, taskUrl, "configured");
  if (!job) return;
  const pageSize = 100;
  let candidate: FollowedBuild | undefined;
  for (let offset = 0; offset < 500 && active(); offset += pageSize) {
    const page = await getBuilds(environment, job, pageSize, {
      offset,
      bypassCache: true,
      requireHistoryPage: true,
      detailLevel: "summary"
    });
    if (!active()) return;
    for (const run of page.filter((item) => matchesQueueItem(queue, item))) {
      candidate = recoveredBuild(queue, job, run, candidate);
      if (!candidate) return;
    }
    if (page.length < pageSize) break;
  }
  // Reused queue IDs must be unique across the whole bounded history.
  return active() ? candidate : undefined;
}
