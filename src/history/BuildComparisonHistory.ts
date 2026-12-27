import { withoutBrowserSignIn } from "../jenkins/client/JenkinsAuthenticationScope";
import type { JenkinsDataService } from "../jenkins/JenkinsDataService";
import type { JenkinsBuild } from "../jenkins/types";
import { buildActionUrl, resolveBuildMutationTarget } from "../jenkins/urls";
import {
  type BuildActionGuard,
  buildResultsCompatible,
  isBuildQueueId,
  isBuildTimestamp,
  matchesBuildActionRun,
  observeBuildSource
} from "../shared/build/BuildCompletionEvidence";
import {
  HISTORY_PAGE_SIZE,
  HISTORY_SEARCH_LIMIT,
  type HistoryService,
  type HistoryTask
} from "./HistoryService";

export class ComparisonTargetChangedError extends Error {}
export class ComparisonBuildChangedError extends Error {
  constructor(readonly buildNumber: number) {
    super("A build changed while loading history. Refresh and select again.");
  }
}

export type ComparisonMode = "previous" | "successful" | "failed" | "pick";

type Predecessor = Awaited<ReturnType<JenkinsDataService["getComparisonPredecessor"]>>;

/** Valid for one job in one guarded selection session. */
export interface ComparisonHistoryCache {
  pages: Map<number, JenkinsBuild[]>;
  predecessor?: Predecessor;
  observations: Map<number, JenkinsBuild>;
  excluded?: Set<number>;
  /** An identity contradiction needs positive evidence before reinstatement. */
  conflicts?: Set<number>;
}

interface ComparisonRequest extends HistoryTask {
  /** Use the request route for listing and the canonical job for matching proxy/view aliases. */
  jobUrl: string;
  canonicalJobUrl: string;
  /** Omitted when picking a completed target rather than an earlier baseline. */
  targetNumber?: number;
  targetBuildUrl?: string;
  targetQueueId?: number;
  targetResult?: string;
  mode: ComparisonMode;
  /** Interactive pickers request a single bounded page at a time. */
  pageOffset?: number;
  /** Only the target and baseline selectors in the same picker flow share pages. */
  cache?: ComparisonHistoryCache;
  observeTarget: BuildActionGuard;
  signal?: AbortSignal;
}

export function mergeBuildObservation(previous: JenkinsBuild | undefined, build: JenkinsBuild) {
  if (!previous) return build;
  const evidence = observeBuildSource(
    {
      buildNumber: previous.number,
      isBuilding: previous.building,
      result: previous.result,
      queueId: previous.queueId
    },
    build
  );
  if (!evidence) throw new ComparisonBuildChangedError(build.number);
  return {
    ...build,
    ...(isBuildTimestamp(previous.timestamp) && { timestamp: previous.timestamp }),
    queueId: evidence.queueId,
    building: evidence.isBuilding,
    result: evidence.result
  };
}

export function excludeComparisonRun(
  cache: ComparisonHistoryCache | undefined,
  number: number,
  conflict = false
) {
  if (!cache) return;
  cache.excluded ??= new Set();
  cache.excluded.add(number);
  if (conflict) {
    cache.conflicts ??= new Set();
    cache.conflicts.add(number);
  }
}

/** Preserve each independent observation before proceeding to another read.
 * Only a successful, corroborated numbered request can clear an exclusion. */
export function rememberComparisonRun(cache: ComparisonHistoryCache, build: JenkinsBuild) {
  try {
    const observed = mergeBuildObservation(cache.observations.get(build.number), build);
    cache.observations.set(build.number, observed);
    return observed;
  } catch (error) {
    if (error instanceof ComparisonBuildChangedError)
      excludeComparisonRun(cache, build.number, true);
    throw error;
  }
}

const baselineResults = { successful: "SUCCESS", failed: "FAILURE" } as const;

/** One reason list per run, even when the previous build satisfies several shortcuts. */
export function baselineHints(builds: JenkinsBuild[], pickingTarget = false) {
  const hints = new Map<number, string>();
  if (builds[0])
    hints.set(builds[0].number, pickingTarget ? "Latest completed" : "Previous completed");
  for (const mode of ["successful", "failed"] as const) {
    const build = builds.find((item) => item.result === baselineResults[mode]);
    if (build) {
      const reason = mode === "successful" ? "Last successful (stable)" : "Last failed";
      hints.set(build.number, [hints.get(build.number), reason].filter(Boolean).join(" · "));
    }
  }
  return hints;
}

type ComparisonData = Pick<JenkinsDataService, "getBuildsForJob"> &
  Partial<Pick<JenkinsDataService, "getComparisonPredecessor">>;

function readHistoryPage(
  data: ComparisonData,
  history: HistoryService,
  request: ComparisonRequest,
  offset: number
) {
  const { environment, jobUrl, signal } = request;
  return history.run(request, () =>
    withoutBrowserSignIn(() =>
      data.getBuildsForJob(environment, jobUrl, HISTORY_PAGE_SIZE, {
        detailLevel: "summary",
        offset,
        bypassCache: true,
        requireHistoryPage: true,
        signal
      })
    )
  );
}

// Jenkins can expose the immediately preceding run even when both runs
// are outside the latest 500 summaries. Never follow a chain of runs.
async function readPredecessor(
  data: ComparisonData,
  history: HistoryService,
  request: ComparisonRequest,
  page: JenkinsBuild[],
  targetNumber: number,
  cached: Predecessor | undefined
) {
  const { targetBuildUrl, environment, signal } = request;
  if (
    !targetBuildUrl ||
    !page.every((build) => build?.number > targetNumber) ||
    !data.getComparisonPredecessor
  )
    return;
  if (cached?.number === targetNumber) return cached;
  const read = data.getComparisonPredecessor.bind(data);
  return history
    .run(request, () => withoutBrowserSignIn(() => read(environment, targetBuildUrl, signal)))
    .catch((error) => {
      if (signal?.aborted || !request.active()) throw error;
      // Older Jenkins controllers may not expose previousBuild.
      return undefined;
    });
}

/** Unlike time-anchored failure history, a concurrent run that finished later is
 * eligible if its number is earlier and Jenkins now reports it as completed. */
export async function findComparisonBaselines(
  data: ComparisonData,
  history: HistoryService,
  request: ComparisonRequest
) {
  const { targetNumber, mode } = request;
  const limit = mode === "pick" ? HISTORY_SEARCH_LIMIT : 1;
  let queueId = request.targetQueueId;
  let targetResult = request.targetResult;
  const found = new Map<number, JenkinsBuild>();
  const observations = request.cache?.observations ?? new Map<number, JenkinsBuild>();
  let incomplete = false;
  let bounded = true;

  function observeTarget(build: JenkinsBuild) {
    verifyComparisonTarget(request, build, queueId, targetResult);
    targetResult ??= build.result;
    if (isBuildQueueId(build.queueId)) queueId = build.queueId;
  }

  async function considerPredecessor(page: JenkinsBuild[]) {
    if (targetNumber === undefined || page.length !== HISTORY_PAGE_SIZE) return;
    const cached = request.cache?.predecessor;
    const target = await readPredecessor(data, history, request, page, targetNumber, cached);
    if (!target) return;
    observeTarget(target);
    if (request.cache) request.cache.predecessor = target;
    const previous = target.previousBuild;
    if (!previous) return;
    if (previous.number < targetNumber) considerBuild(previous, target === cached);
    else incomplete = true;
  }

  function considerBuild(entry: JenkinsBuild, replay = false) {
    if (!Number.isSafeInteger(entry?.number) || entry.number < 0) {
      incomplete = true;
      return;
    }
    // Cached summaries predate any observations acquired on overlapping pages
    // or by direct input. Never replay an old running state as a restart.
    const build = replay ? (observations.get(entry.number) ?? entry) : entry;
    if (build.number === targetNumber) {
      observeTarget(build);
      return;
    }
    if (targetNumber !== undefined && build.number > targetNumber) return;
    if (request.cache?.excluded?.has(build.number)) {
      incomplete = true;
      return;
    }
    const run = resolveComparisonRun(request, build);
    if (!run) {
      incomplete = true;
      return;
    }
    const observed = mergeBuildObservation(observations.get(build.number), {
      ...build,
      url: run.url
    });
    observations.set(build.number, observed);
    if (observed.building === true) return;
    if (
      observed.building !== false ||
      typeof observed.result !== "string" ||
      !observed.result.trim()
    ) {
      incomplete = true;
      return;
    }
    found.set(build.number, observed);
  }

  for (
    let offset = request.pageOffset ?? 0;
    offset < HISTORY_SEARCH_LIMIT;
    offset += HISTORY_PAGE_SIZE
  ) {
    const cachedPage = request.cache?.pages.get(offset);
    const page = cachedPage ?? (await readHistoryPage(data, history, request, offset));
    if (!Array.isArray(page) || page.length > HISTORY_PAGE_SIZE) {
      incomplete = true;
      bounded = false;
      break;
    }
    for (const build of page) considerBuild(build, !!cachedPage);
    request.cache?.pages.set(offset, page);
    bounded = page.length === HISTORY_PAGE_SIZE;
    if (offset === 0) await considerPredecessor(page);
    if (request.pageOffset !== undefined || !bounded || [...found.values()].some(matchesMode))
      break;
  }
  function matchesMode(build: JenkinsBuild) {
    return mode === "previous" || mode === "pick" || build.result === baselineResults[mode];
  }
  const builds = [...found.values()]
    .filter(matchesMode)
    .sort((a, b) => b.number - a.number)
    .slice(0, limit);
  return { builds, incomplete, bounded, targetQueueId: queueId, targetResult };
}

function resolveComparisonRun(request: ComparisonRequest, build: JenkinsBuild) {
  const run =
    typeof build.url === "string" &&
    resolveBuildMutationTarget(request.environment.url, build.url, build.number);
  return run && run.identity === buildActionUrl(request.canonicalJobUrl, `${build.number}/`)
    ? run
    : undefined;
}

function verifyComparisonTarget(
  request: ComparisonRequest,
  build: JenkinsBuild,
  queueId?: number,
  targetResult?: string
) {
  if (
    request.targetNumber === undefined ||
    !resolveComparisonRun(request, build) ||
    !matchesBuildActionRun({ buildNumber: request.targetNumber, queueId }, build) ||
    !buildResultsCompatible(targetResult, build.result) ||
    build.building === true ||
    !request.observeTarget(build)
  )
    throw new ComparisonTargetChangedError(
      "Jenkins reported a different or running target build. Reopen the build to compare."
    );
}
