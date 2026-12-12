import type { JenkinsDataService } from "../jenkins/JenkinsDataService";
import type { JenkinsBuild } from "../jenkins/types";
import { buildActionUrl, resolveBuildMutationTarget } from "../jenkins/urls";
import {
  type BuildActionGuard,
  buildResultsCompatible,
  isBuildQueueId,
  matchesBuildActionRun
} from "../shared/build/BuildCompletionEvidence";
import {
  HISTORY_PAGE_SIZE,
  HISTORY_SEARCH_LIMIT,
  type HistoryService,
  type HistoryTask
} from "./HistoryService";

export class ComparisonTargetChangedError extends Error {}

export type ComparisonMode = "previous" | "successful" | "pick";

interface ComparisonRequest extends HistoryTask {
  /** Use the request route for listing and the canonical job for matching proxy/view aliases. */
  jobUrl: string;
  canonicalJobUrl: string;
  targetNumber: number;
  targetQueueId?: number;
  targetResult?: string;
  mode: ComparisonMode;
  /** Interactive pickers request a single bounded page at a time. */
  pageOffset?: number;
  observeTarget: BuildActionGuard;
  signal?: AbortSignal;
}

const PICKER_LIMIT = 40;

/** Unlike time-anchored failure history, a concurrent run that finished later is
 * eligible if its number is earlier and Jenkins now reports it as completed. */
export async function findComparisonBaselines(
  data: Pick<JenkinsDataService, "getBuildsForJob">,
  history: HistoryService,
  request: ComparisonRequest
) {
  const { environment, jobUrl, targetNumber, mode, signal } = request;
  const limit =
    request.pageOffset !== undefined ? HISTORY_PAGE_SIZE : mode === "pick" ? PICKER_LIMIT : 1;
  let queueId = request.targetQueueId;
  let targetResult = request.targetResult;
  const found = new Map<number, JenkinsBuild>();
  let incomplete = false;
  let bounded = true;
  function considerBuild(build: JenkinsBuild) {
    if (!Number.isSafeInteger(build?.number) || build.number < 0) {
      incomplete = true;
      return;
    }
    if (build.number === targetNumber) {
      verifyComparisonTarget(request, build, queueId, targetResult);
      targetResult ??= build.result;
      if (isBuildQueueId(build.queueId)) queueId = build.queueId;
      return;
    }
    if (build.number > targetNumber || build.building === true || found.has(build.number)) return;
    const run = resolveBaseline(request, build);
    if (run === "skip") return;
    if (!run) {
      incomplete = true;
      return;
    }
    found.set(build.number, { ...build, url: run.url });
  }

  for (
    let offset = request.pageOffset ?? 0;
    offset < HISTORY_SEARCH_LIMIT;
    offset += HISTORY_PAGE_SIZE
  ) {
    const page = await history.run(request, () =>
      data.getBuildsForJob(environment, jobUrl, HISTORY_PAGE_SIZE, {
        detailLevel: "summary",
        offset,
        bypassCache: true,
        requireHistoryPage: true,
        signal
      })
    );
    if (!Array.isArray(page) || page.length > HISTORY_PAGE_SIZE) {
      incomplete = true;
      break;
    }
    for (const build of page) considerBuild(build);
    bounded = page.length === HISTORY_PAGE_SIZE;
    if (request.pageOffset !== undefined || !bounded || found.size >= limit) break;
  }
  const builds = [...found.values()].sort((a, b) => b.number - a.number).slice(0, limit);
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

function resolveBaseline(request: ComparisonRequest, build: JenkinsBuild) {
  if (build.building !== false || typeof build.result !== "string" || !build.result.trim())
    return undefined;
  if (request.mode === "successful" && build.result !== "SUCCESS") return "skip";
  return resolveComparisonRun(request, build);
}
