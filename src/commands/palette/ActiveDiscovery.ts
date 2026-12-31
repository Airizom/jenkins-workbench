import { formatQueueDuration } from "../../formatters/DurationFormatters";
import { displayEnvironment } from "../../jenkins/EnvironmentLabels";
import type { JobSearchEntry, PendingInputSummary } from "../../jenkins/JenkinsDataService";
import type { JenkinsEnvironmentRef } from "../../jenkins/JenkinsEnvironmentRef";
import { decodeJenkinsJobName } from "../../jenkins/JenkinsJobNames";
import { isPipelineRun, type JenkinsNodeExecutable } from "../../jenkins/types";
import {
  parseBuildUrl,
  resolveBuildIdentityForEnvironment,
  resolveBuildMutationTarget,
  resolveExactJobUrlForEnvironment
} from "../../jenkins/urls";
import { buildKey } from "../../services/buildFollow/BuildFollowRegistry";
import { isBuildQueueId, matchesStopRun } from "../../shared/build/BuildCompletionEvidence";
import { runWithConcurrency } from "../../shared/concurrency";
import { classifyActivityGroup } from "../../tree/activity/ActivityClassifier";
import { BuildTreeItem } from "../../tree/TreeItems";
import { type Choice, selectionError } from "../../ui/PickerFlow";
import { type BuildActionTarget, treeBuildActionTarget } from "../build/BuildCommandTargets";
import type { PaletteTargets } from "./PaletteTargets";

export type RunningAction = "stop" | "terminate" | "kill" | "follow" | "input";
export interface RunningTarget extends BuildActionTarget {
  pending?: PendingInputSummary;
  timestamp?: number;
  suggested?: boolean;
}

export function sameEnvironment(a: JenkinsEnvironmentRef, b: JenkinsEnvironmentRef) {
  return a.scope === b.scope && a.environmentId === b.environmentId && a.url === b.url;
}

// Jenkins can include credential-bearing URLs or parameter assignments in free-form reasons.
export function workMessage(message?: string) {
  if (
    !message ||
    /https?:\/\/|password|token|secret|cookie|authorization|\b\w+\s*[:=]/i.test(message)
  )
    return;
  return message.replace(/\s+/g, " ").slice(0, 180);
}

function candidate(
  environment: JenkinsEnvironmentRef,
  run: JenkinsNodeExecutable,
  source: "reported" | "configured" = "reported"
): RunningTarget | undefined {
  if (!run.url || run.building === false || (run.result && !run.building)) return;
  const identity = resolveBuildIdentityForEnvironment(
    environment.url,
    run.url,
    "request",
    undefined,
    source
  );
  if (!identity || (run.number !== undefined && identity.buildNumber !== run.number)) return;
  const { buildNumber } = identity;
  const resolved = resolveBuildMutationTarget(environment.url, run.url, buildNumber, source);
  if (!resolved) return;
  return {
    environment,
    buildNumber,
    buildUrl: resolved.url,
    sourceUrlKind: "configured",
    label: decodeJenkinsJobName(identity.label),
    jobUrl: parseBuildUrl(resolved.identity, environment.url)?.jobUrl,
    queueId: isBuildQueueId(run.queueId) ? run.queueId : undefined,
    isBuilding: run.building,
    timestamp: run.timestamp,
    pipeline: run._class ? isPipelineRun(run._class) : undefined
  };
}

function suggestedBuilds(palette: PaletteTargets, environment: JenkinsEnvironmentRef) {
  const panel = palette.activeBuild();
  const tree = palette
    .selection()
    .flatMap((item) => (item instanceof BuildTreeItem ? (treeBuildActionTarget(item) ?? []) : []));
  return [...(panel ? [panel] : []), ...tree].flatMap((target) => {
    if (!target.isBuilding || !sameEnvironment(target.environment, environment)) return [];
    const hit = candidate(
      environment,
      {
        url: target.buildUrl,
        number: target.buildNumber,
        queueId: target.queueId,
        timestamp: target.timestamp
      },
      target.sourceUrlKind
    );
    return hit ? [{ ...hit, suggested: true }] : [];
  });
}

function runningJobs(
  batch: JobSearchEntry[],
  requested: Set<string>,
  cap: number,
  pipelineOnly: boolean
) {
  const entries: JobSearchEntry[] = [];
  for (const entry of batch) {
    if (
      classifyActivityGroup(entry) !== "running" ||
      (pipelineOnly && entry.kind === "job") ||
      requested.has(entry.url)
    )
      continue;
    requested.add(entry.url);
    entries.push(entry);
    if (requested.size >= cap) break;
  }
  return entries;
}

async function inspectActivity(
  palette: PaletteTargets,
  environment: JenkinsEnvironmentRef,
  pipelineOnly: boolean,
  active: () => boolean,
  inspect: (job: JobSearchEntry) => Promise<void>,
  warn: (message: string) => void
) {
  const limits = palette.activityOptions.collection;
  const cap = limits.pendingInputCandidateLimit;
  if (cap <= 0 || limits.pendingInputBuildLookupLimit <= 0) {
    warn("Activity discovery is limited. Find running builds by job to check other runs.");
    return;
  }
  let count = 0;
  const requested = new Set<string>();
  for await (const batch of palette.data.iterateJobsForEnvironment(environment, {
    maxResults: limits.maxScanResults,
    batchSize: limits.jobSearchBatchSize,
    cancellation: () => !active()
  })) {
    if (!active()) return;
    count += batch.length;
    const entries = runningJobs(batch, requested, cap, pipelineOnly);
    await runWithConcurrency(entries, limits.pendingInputLookupConcurrency, async (entry) => {
      try {
        await inspect(entry);
      } catch (error) {
        if (active()) warn(selectionError(error));
      }
    });
    if (!active()) return;
    if (count >= limits.maxScanResults || requested.size >= cap) {
      warn("Activity search limit reached. Find a specific job for more runs.");
      return;
    }
  }
}

async function verifyCandidate(
  palette: PaletteTargets,
  build: RunningTarget,
  action: RunningAction
) {
  const escalation = action === "kill" || action === "terminate";
  if (build.isBuilding === true && (!escalation || build.pipeline === true)) return build;
  const status = await palette.data.getBuildStopState(build.environment, build.buildUrl);
  if (!status.building || !matchesStopRun(build, status)) return undefined;
  const pipeline = isPipelineRun(status.className);
  if (!pipeline && (escalation || (action === "input" && status.className))) return undefined;
  return {
    ...build,
    queueId: isBuildQueueId(status.queueId) ? status.queueId : build.queueId,
    isBuilding: true,
    pipeline
  };
}

function createObserver(
  palette: PaletteTargets,
  environment: JenkinsEnvironmentRef,
  action: RunningAction,
  queueIds: Map<string, number | null>,
  warn: (message: string) => void
) {
  // Keep the same choice object while later observations strengthen its identity.
  type Observation = {
    queueId?: number;
    conflict?: boolean;
    checking?: boolean;
    row?: Choice<RunningTarget>;
  };
  const observed = new Map<string, Observation>();
  return (run: RunningTarget) => {
    const key = buildKey(environment, run.buildUrl);
    const previous = queueIds.get(key);
    const state: Observation = observed.get(key) ?? {
      queueId: previous ?? undefined,
      conflict: previous === null
    };
    observed.set(key, state);
    if (state.conflict) {
      warn("A running build changed. Select the current run again.");
      return state;
    }
    if (!isBuildQueueId(run.queueId)) return state;
    if (state.queueId !== undefined && state.queueId !== run.queueId) {
      queueIds.set(key, null);
      state.conflict = true;
      if (state.row) state.row.value = undefined;
      warn("A running build changed. Refresh and select the current run.");
      return state;
    }
    queueIds.set(key, run.queueId);
    state.queueId = run.queueId;
    if (state.row?.value) {
      const merged = { ...state.row.value, queueId: state.queueId };
      state.row.value =
        action === "follow" && palette.tracker.getObservedBuildState(merged) !== "available"
          ? undefined
          : merged;
    }
    return state;
  };
}

async function executorBuilds(
  palette: PaletteTargets,
  environment: JenkinsEnvironmentRef,
  active: () => boolean,
  warn: (message: string) => void
) {
  const candidates: RunningTarget[] = [];
  try {
    const nodes = await palette.data.getNodes(environment, { mode: "refresh" });
    const slots = nodes.flatMap((node) => [
      ...(node.executors ?? []),
      ...(node.oneOffExecutors ?? [])
    ]);
    for (const slot of slots) {
      if (slot.idle === true) continue;
      const run = slot.currentExecutable ?? slot.currentWorkUnit;
      const build = run && candidate(environment, run);
      if (build) candidates.push(build);
    }
  } catch {
    if (active()) warn("Unable to load executors. Checking recent running jobs.");
  }
  return candidates;
}

/** Discover active runs without loading details, actions or parameters for each job.
 * A suspended Pipeline may have no executor, so also inspect bounded Activity candidates
 * even on controllers where other runs are using executors. */
export async function discoverRunning(
  palette: PaletteTargets,
  environment: JenkinsEnvironmentRef,
  action: RunningAction,
  signal: AbortSignal,
  emit: (item: Choice<RunningTarget>) => void,
  warn: (message: string) => void,
  job?: JobSearchEntry,
  exact?: BuildActionTarget,
  // Canonical queue evidence survives Back and drill-down. Rows and requests do not.
  queueIds = new Map<string, number | null>()
) {
  const { data } = palette;
  const limits = palette.activityOptions.collection;
  const concurrency = limits.pendingInputLookupConcurrency;
  const observe = createObserver(palette, environment, action, queueIds, warn);
  const selected = suggestedBuilds(palette, environment);
  const preferred = new Set(selected.map((build) => buildKey(environment, build.buildUrl)));
  for (const build of selected) observe(build);
  const pipelineOnly = action === "terminate" || action === "kill" || action === "input";
  let unavailable = false;
  let pendingChecks = 0;
  const active = () => !signal.aborted && palette.current(environment);
  const eligibleBuild = async (target: RunningTarget) => {
    let build = await verifyCandidate(palette, target, action);
    if (!build || !active()) return;
    const state = observe(build);
    if (state.conflict) return;
    build = { ...build, queueId: state.queueId };
    if (action === "follow" && palette.tracker.getObservedBuildState(build) !== "available") return;
    if (action === "input") {
      if (!job && pendingChecks >= limits.pendingInputCandidateLimit) {
        warn("Pending input lookup limit reached. Find a specific job to check its inputs.");
        return;
      }
      pendingChecks++;
      const pending = await palette.pending.getSummary(environment, build.buildUrl, {
        maxAgeMs: 5000
      });
      if (pending.availability === "unsupported") unavailable = true;
      if (!active() || !pending.awaitingInput) return;
      build = { ...build, pending };
    }
    return build;
  };
  const present = async (target: RunningTarget) => {
    if (!active() || (pipelineOnly && target.pipeline === false)) return;
    const state = observe(target);
    if (state.conflict || state.row || state.checking) return;
    state.checking = true;
    try {
      const build = await eligibleBuild(target);
      if (!build || !active() || state.conflict) return;
      const suggested = preferred.has(buildKey(environment, build.buildUrl));
      const elapsed = formatQueueDuration(build.timestamp);
      state.row = {
        label: build.label,
        description: [displayEnvironment(environment), elapsed, suggested ? "Suggested" : undefined]
          .filter(Boolean)
          .join(" · "),
        detail: workMessage(build.pending?.message),
        value: { ...build, suggested, queueId: state.queueId }
      };
      emit(state.row);
    } catch (error) {
      if (active()) warn(selectionError(error));
    } finally {
      state.checking = false;
    }
  };
  const warnIfTruncated = (count: number) => {
    if (!job && count >= limits.pendingInputBuildLookupLimit)
      warn(
        `Only the latest ${limits.pendingInputBuildLookupLimit} builds per running job were checked. Find running builds by job for older runs.`
      );
    if (job && count === 100)
      warn("Only the latest 100 runs are shown. Enter a build number for an older run.");
  };
  const inspect = async (entry: JobSearchEntry) => {
    if (!active()) return;
    const jobUrl = resolveExactJobUrlForEnvironment(
      environment.url,
      entry.url,
      "comparison",
      job ? "configured" : "reported"
    );
    if (!jobUrl) {
      warn("A running job did not identify a valid URL on this controller.");
      return;
    }
    const builds = await data.getBuildsForJob(
      environment,
      jobUrl,
      job ? 100 : limits.pendingInputBuildLookupLimit,
      { detailLevel: "summary", bypassCache: true, signal }
    );
    warnIfTruncated(builds.length);
    for (const run of builds) {
      if (!active()) return;
      if (run.building !== true) continue;
      const build = candidate(environment, run);
      if (!build || build.jobUrl !== jobUrl) {
        warn("A running build did not identify its source job.");
        continue;
      }
      await present(build);
    }
  };
  const discoverAcrossJobs = async () => {
    const candidates = await executorBuilds(palette, environment, active, warn);
    if (!active()) return;
    for (const build of candidates) observe(build);
    await runWithConcurrency([...candidates, ...selected], concurrency, present);
    if (!active()) return;
    if (action !== "input" || pendingChecks < limits.pendingInputCandidateLimit) {
      await inspectActivity(palette, environment, pipelineOnly, active, inspect, warn);
    } else
      warn("Pending input lookup limit reached. Find running builds by job to check other runs.");
  };
  if (!active()) return;
  if (exact) {
    if (exact.isBuilding === true) await present({ ...exact, isBuilding: undefined });
  } else if (job) {
    await inspect(job);
  } else {
    await discoverAcrossJobs();
    if (!active()) return;
  }
  if (unavailable) warn("Pending inputs are unsupported on some runs.");
}
