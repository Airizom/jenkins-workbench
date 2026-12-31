import { verifiedHistoryRun } from "../history/HistoryBuildRoute";
import { HISTORY_PAGE_SIZE, type HistoryService } from "../history/HistoryService";
import type { JenkinsDataService, JobSearchOptions } from "../jenkins/JenkinsDataService";
import type { JenkinsEnvironmentRef } from "../jenkins/JenkinsEnvironmentRef";
import { decodeJenkinsJobName } from "../jenkins/JenkinsJobNames";
import type { JenkinsBuild } from "../jenkins/types";
import { parseJobUrl, resolveExactJobUrlForEnvironment } from "../jenkins/urls";
import { isBuildQueueId, isBuildTimestamp } from "../shared/build/BuildCompletionEvidence";
import { runWithConcurrency } from "../shared/concurrency";
import { type CommitEvidence, matchCommit } from "./CommitEvidence";

export type { CommitEvidence } from "./CommitEvidence";

export interface CommitSearchLimits {
  maxJobs: number;
  maxBuildsPerJob: number;
  maxRequests: number;
  timeoutSeconds: number;
}
export interface CommitSearchRequest {
  environment: JenkinsEnvironmentRef;
  scope: {
    kind: "job" | "multibranch" | "environment";
    url?: string;
    preferredJobUrl?: string;
    branch?: string;
  };
  sha: string;
  limits: CommitSearchLimits;
  signal: AbortSignal;
  active?: () => boolean;
  repositories?: readonly string[];
  jobSearchOptions?: JobSearchOptions;
  discoveryRequests?: number;
}

interface Candidate {
  jobUrl: string;
  jobName: string;
  branch?: string;
}
export interface CommitMatch extends Candidate {
  build: JenkinsBuild;
  evidence: CommitEvidence[];
}
export interface CommitSearchResult {
  matches: CommitMatch[];
  jobs: number;
  builds: number;
  requests: number;
  issues: string[];
  ambiguousPrefixes: string[];
  ambiguousRepositories: string[];
  cancelled: boolean;
}

interface SearchDependencies {
  data: Pick<
    JenkinsDataService,
    "iterateJobsForEnvironment" | "getJobsForFolder" | "getBuildsForJob"
  >;
  history: Pick<HistoryService, "run" | "guard">;
}

export function normalizeCommitQuery(value: string) {
  const query = value.trim().toLowerCase();
  return /^[0-9a-f]{7,64}$/.test(query) ? query : undefined;
}

function collisions(matches: CommitMatch[]) {
  const owners = new Map<string, Set<string>>();
  const ambiguous = new Set<string>();
  for (const match of matches)
    for (const { sha, repository } of match.evidence) {
      const repos = owners.get(sha) ?? new Set<string>();
      if (repository) repos.add(repository);
      owners.set(sha, repos);
      if (repos.size > 1) for (const id of repos) ambiguous.add(id);
    }
  return {
    ambiguousPrefixes: owners.size > 1 ? [...owners.keys()] : [],
    ambiguousRepositories: [...ambiguous]
  };
}

interface SeenRun extends Pick<JenkinsBuild, "timestamp" | "queueId"> {
  match?: CommitMatch;
  conflict?: boolean;
}

function conflictingRun(prior: SeenRun, { queueId, timestamp }: SeenRun) {
  return (
    (queueId && prior.queueId && queueId !== prior.queueId) ||
    (timestamp && prior.timestamp && timestamp !== prior.timestamp)
  );
}

function runDetails(run: JenkinsBuild) {
  if (!Number.isSafeInteger(run.number) || run.number < 0 || typeof run.url !== "string")
    throw new Error("Invalid run.");
  const queueId = isBuildQueueId(run.queueId) ? run.queueId : undefined;
  const timestamp =
    isBuildTimestamp(run.timestamp) && run.timestamp <= 8640000000000000
      ? run.timestamp
      : undefined;
  const { number, building, result } = run;
  const malformed =
    (result != null && typeof result !== "string") ||
    (building != null && typeof building !== "boolean") ||
    (isBuildTimestamp(run.timestamp) && timestamp === undefined);
  return { number, building, result, queueId, timestamp, malformed };
}

export async function searchCommits(
  input: CommitSearchRequest,
  { data, history }: SearchDependencies,
  onProgress?: (result: CommitSearchResult) => void
): Promise<CommitSearchResult> {
  const { environment, scope, limits } = input;
  const prefix = normalizeCommitQuery(input.sha) ?? "";
  if (!prefix) throw new Error("Enter 7 to 64 hexadecimal Git commit characters.");
  const controller = new AbortController();
  const signal = controller.signal;
  const issues = new Set<string>();
  const abort = () => controller.abort();
  const timeout = setTimeout(() => {
    issues.add("Time limit reached.");
    abort();
  }, limits.timeoutSeconds * 1000);
  input.signal.addEventListener("abort", abort, { once: true });
  if (input.signal.aborted) abort();
  const task = history.guard({ environment, signal, active: () => input.active?.() ?? true });
  const jobs = new Map<string, Candidate>();
  const seen = new Map<string, SeenRun>();
  const matches: CommitMatch[] = [];
  let requests = input.discoveryRequests ?? 0;
  let incomplete = 0;
  let failed = 0;
  let searched = 0;
  const preferred = (match: CommitMatch) =>
    Number(
      match.evidence.some(
        (entry) => entry.repository && input.repositories?.includes(entry.repository)
      )
    );
  const result = (): CommitSearchResult => ({
    matches: [...matches].sort(
      (a, b) => preferred(b) - preferred(a) || (b.build.timestamp ?? 0) - (a.build.timestamp ?? 0)
    ),
    jobs: searched,
    builds: seen.size,
    requests,
    issues: [
      ...issues,
      ...(incomplete
        ? [`Missing or conflicting revision evidence in ${incomplete} build(s).`]
        : []),
      ...(failed ? [`History unavailable for ${failed} job(s).`] : [])
    ],
    ...collisions(matches),
    cancelled: input.signal.aborted
  });
  function reserveRequest() {
    if (!task.active()) return false;
    if (requests >= limits.maxRequests) {
      issues.add("Request limit reached.");
      return false;
    }
    requests++;
    return true;
  }
  const beforeRequest = () => {
    if (!reserveRequest()) throw new Error("Commit search stopped.");
  };
  const jobUrl = (url?: string) =>
    url && resolveExactJobUrlForEnvironment(environment.url, url, "comparison");
  const preferredJob = jobUrl(scope.preferredJobUrl);
  const target = jobUrl(scope.url);
  function addJob(url: string, branch?: string) {
    const canonical = jobUrl(url);
    const parsed = canonical && parseJobUrl(canonical, environment.url, "configured");
    if (!canonical || !parsed || (scope.kind === "multibranch" && parsed.parentUrl !== target)) {
      issues.add("Skipped an unidentified job.");
      return;
    }
    if (jobs.size >= limits.maxJobs && !jobs.has(canonical)) {
      issues.add("Job limit reached.");
      return;
    }
    jobs.set(canonical, {
      jobUrl: canonical,
      jobName: parsed.fullPath.map(decodeJenkinsJobName).join(" / "),
      branch: branch ?? jobs.get(canonical)?.branch
    });
  }

  async function discoverBranches(target: string) {
    const children = await data.getJobsForFolder(environment, target, { signal, beforeRequest });
    const priority = (child: { url: string; name: string }) =>
      jobUrl(child.url) === preferredJob
        ? 2
        : decodeJenkinsJobName(child.name) === scope.branch
          ? 1
          : 0;
    for (const child of [...children].sort((a, b) => priority(b) - priority(a))) {
      if (child.kind !== "folder" && child.kind !== "multibranch")
        addJob(child.url, decodeJenkinsJobName(child.name));
    }
  }

  async function discover() {
    if (scope.kind !== "environment" && !target) throw new Error("Unidentified search target");
    if (scope.kind === "job" && target) return addJob(target, scope.branch);
    if (scope.kind === "multibranch" && target) {
      return discoverBranches(target);
    }
    if (preferredJob) addJob(preferredJob, scope.branch);
    const batches = data.iterateJobsForEnvironment(environment, {
      ...input.jobSearchOptions,
      signal,
      reserveRequest,
      cancellation: () => !task.active(),
      maxResults: limits.maxJobs,
      maxFolderRequests: Math.floor(limits.maxRequests / 2),
      onLimitReached: () => issues.add("Job or folder search limit reached."),
      onFolderError: () => issues.add("Some folders could not be searched.")
    });
    for await (const batch of batches) {
      if (!task.active()) break;
      for (const item of batch) {
        addJob(
          item.url,
          item.path.at(-2)?.kind === "multibranch" ? decodeJenkinsJobName(item.name) : undefined
        );
      }
      onProgress?.(result());
    }
  }

  function reconcileEvidence(prior: SeenRun, original: CommitMatch, run: JenkinsBuild) {
    const later = matchCommit(run, prefix);
    const build = { ...original.build, queueId: prior.queueId, timestamp: prior.timestamp };
    if (JSON.stringify(original.evidence) === JSON.stringify(later.evidence)) {
      if (
        original.build.queueId !== build.queueId ||
        original.build.timestamp !== build.timestamp
      ) {
        prior.match = { ...original, build };
        matches[matches.indexOf(original)] = prior.match;
      }
      return;
    }
    issues.add("Revision evidence changed between history pages.");
    const disputed = new Map<string, CommitEvidence>();
    for (const item of [...original.evidence, ...later.evidence]) {
      const key = JSON.stringify([item.kind, item.repository, item.sha]);
      disputed.set(key, { ...item, verified: false, ambiguous: true });
    }
    prior.match = { ...original, build, evidence: [...disputed.values()] };
    matches[matches.indexOf(original)] = prior.match;
  }

  function observeRun(key: string, run: JenkinsBuild, { queueId, timestamp }: SeenRun) {
    // Even a row with an unusable result can contradict a previously
    // displayed Run. Account for its identity before skipping presentation.
    const prior = seen.get(key);
    if (prior?.conflict) return;
    if (prior && conflictingRun(prior, { queueId, timestamp })) {
      if (prior.match) matches.splice(matches.indexOf(prior.match), 1);
      prior.conflict = true;
      issues.add("Skipped conflicting build identities on overlapping history pages.");
      return;
    }
    const identity = prior ?? { queueId, timestamp };
    seen.set(key, identity);
    if (prior) {
      prior.queueId ??= queueId;
      prior.timestamp ??= timestamp;
      issues.add("Overlapping history pages may have omitted builds.");
      // A pipeline can acquire additional checkouts between pages. Keep prior
      // progress snapshots immutable and only retain verification on agreement.
      if (prior.match) {
        return reconcileEvidence(prior, prior.match, run);
      }
    }
    return { identity, prior };
  }

  function inspect(job: Candidate, run: JenkinsBuild) {
    const { number, building, result, queueId, timestamp, malformed } = runDetails(run);
    const route = verifiedHistoryRun(environment.url, run, job.jobUrl);
    if (malformed) issues.add("Skipped malformed or mismatched builds.");
    const observed = observeRun(route.identity, run, { queueId, timestamp });
    if (!observed) return;
    const { identity, prior } = observed;
    if (malformed) return;
    const found = matchCommit(run, prefix);
    if (found.incomplete) incomplete++;
    if (found.truncated) issues.add("Some changelogs were truncated or incomplete.");
    if (found.evidence.length === 0) return;
    // The previous observation did not match this query. Its contradictory evidence
    // is just as significant as a later non-match, regardless of page order.
    if (prior) issues.add("Revision evidence changed between history pages.");

    identity.match = {
      ...job,
      branch: job.branch ?? found.branch,
      build: {
        number,
        url: route.url,
        timestamp: identity.timestamp,
        building,
        result,
        queueId: identity.queueId
      },
      evidence: prior
        ? found.evidence.map((item) => ({ ...item, verified: false, ambiguous: true }))
        : found.evidence
    };
    matches.push(identity.match);
  }

  async function page(job: Candidate, offset: number) {
    const limit = Math.min(HISTORY_PAGE_SIZE, limits.maxBuildsPerJob - offset);
    try {
      const runs = await history.run(task, () => {
        if (!task.active()) return Promise.resolve([]);
        if (!offset) searched++;
        return data.getBuildsForJob(environment, job.jobUrl, limit, {
          beforeRequest,
          detailLevel: "commitSearch",
          offset,
          requireHistoryPage: true,
          signal
        });
      });
      if (!task.active()) return undefined;
      if (runs.length > limit) issues.add("Jenkins returned an unexpected history range.");
      for (const run of runs.slice(0, limit)) {
        try {
          inspect(job, run);
        } catch {
          issues.add("Skipped malformed or mismatched builds.");
        }
      }
      if (runs.length >= limit) {
        if (offset + limit >= limits.maxBuildsPerJob)
          issues.add("Build limit reached for one or more jobs.");
        else return job;
      }
    } catch {
      if (task.active()) failed++;
    } finally {
      if (task.active()) onProgress?.(result());
    }
    return undefined;
  }

  async function scanJobs() {
    // Scan in rounds so a large history cannot exhaust the budget ahead of other jobs.
    let remaining = [...jobs.values()];
    for (let offset = 0; remaining.length && task.active(); offset += HISTORY_PAGE_SIZE) {
      if (requests >= limits.maxRequests) {
        issues.add("Request limit reached.");
        break;
      }
      const round = remaining.slice(0, limits.maxRequests - requests);
      if (round.length < remaining.length) issues.add("Request limit reached.");
      const next = await runWithConcurrency(round, 3, (job) => page(job, offset));
      remaining = next.filter((job) => job !== undefined);
    }
  }
  try {
    if (task.active()) {
      try {
        await discover();
      } catch {
        if (task.active()) issues.add("Job discovery failed or access was denied.");
      }
    }
    await scanJobs();
    if (!task.active() && !signal.aborted) issues.add("The Jenkins environment changed.");
    return result();
  } finally {
    clearTimeout(timeout);
    input.signal.removeEventListener("abort", abort);
    abort();
  }
}
