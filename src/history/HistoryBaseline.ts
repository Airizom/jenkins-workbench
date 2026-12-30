import type * as vscode from "vscode";
import { withoutBrowserSignIn } from "../jenkins/client/JenkinsAuthenticationScope";
import type { JenkinsDataService } from "../jenkins/JenkinsDataService";
import type { JenkinsEnvironmentRef } from "../jenkins/JenkinsEnvironmentRef";
import { decodeJenkinsJobName } from "../jenkins/JenkinsJobNames";
import type { JenkinsBuild } from "../jenkins/types";
import {
  buildJobUrl,
  comparisonJobIdentity,
  ensureTrailingSlash,
  normalizeJenkinsUrlForComparison,
  parseJobUrl,
  parseSavedComparisonUrl,
  rebaseEnvironmentUrl,
  resolveExactJobUrlForEnvironment
} from "../jenkins/urls";
import {
  type EnvironmentRecordsCopy,
  type EnvironmentRecordsRef,
  isSameEnvironmentRecordsRef,
  NO_RECORDS_COPIED
} from "../storage/EnvironmentRecordCopy";
import type { EnvironmentRecordStore } from "../storage/EnvironmentRecordParticipant";
import type { EnvironmentScope } from "../storage/JenkinsEnvironmentStore";
import { createSerialTaskQueue } from "../storage/SerialTaskQueue";
import { completionTime, type HistoryReport } from "./HistoryAnalysis";
import type { HistoryRequest, HistoryService } from "./HistoryService";

export interface BaselineEvidence {
  status: "available" | "unavailable" | "error" | "self";
  jobUrl?: string;
  label?: string;
  build?: JenkinsBuild;
  report?: HistoryReport;
  message?: string;
  truncated?: boolean;
  /** The baseline job was chosen by the user (reset can clear it). */
  custom?: boolean;
  /** The baseline job is the multibranch `main`/`master` default. */
  automatic?: boolean;
}
type BaselineOrigin = Pick<BaselineEvidence, "custom" | "automatic" | "jobUrl">;

const KEY = "jenkinsWorkbench.historyBaselines";

export class HistoryBaselineStore implements EnvironmentRecordStore {
  private readonly mutate = createSerialTaskQueue();
  constructor(private readonly context: vscode.ExtensionContext) {}
  private state(environment: Pick<JenkinsEnvironmentRef, "scope">) {
    return environment.scope === "workspace"
      ? this.context.workspaceState
      : this.context.globalState;
  }
  private key(environment: Pick<JenkinsEnvironmentRef, "environmentId">, project: string) {
    return JSON.stringify([environment.environmentId, ensureTrailingSlash(project)]);
  }
  get(environment: JenkinsEnvironmentRef, project: string): string | undefined {
    const value = this.state(environment).get<Record<string, string>>(KEY, {})[
      this.key(environment, project)
    ];
    return typeof value === "string" ? value : undefined;
  }
  /** Old panel snapshots carry only numbered URLs. Resolve a unique stored
   * alias of the verified project without relaxing ordinary store lookups. */
  getAliasForRestore(environment: JenkinsEnvironmentRef, project: string) {
    const owner = comparisonJobIdentity(environment.url, project, "configured");
    if (!owner) return;
    const records = this.state(environment).get<Record<string, string>>(KEY, {});
    const matches = new Map<string, string>();
    for (const [key, value] of Object.entries(records)) {
      const route = parseBaselineKey(key, environment.environmentId);
      if (!route || typeof value !== "string") continue;
      const saved = parseSavedComparisonUrl(route);
      // A stored advertised path may omit the proxy mount. Never obtain
      // this exception from pasted links or a webview-supplied path.
      if (!saved || saved.origin !== new URL(environment.url).origin) continue;
      if (comparisonJobIdentity(environment.url, route, "reported") === owner)
        matches.set(route, value);
    }
    if (matches.size !== 1) return;
    const [[ownerUrl, baselineUrl]] = matches;
    return { ownerUrl, baselineUrl };
  }
  async set(environment: JenkinsEnvironmentRef, project: string, url?: string): Promise<void> {
    await this.mutate(async () => {
      const state = this.state(environment);
      const values = { ...state.get<Record<string, string>>(KEY, {}) };
      const key = this.key(environment, project);
      if (url) values[key] = ensureTrailingSlash(url);
      else delete values[key];
      await state.update(KEY, values);
    });
  }
  /**
   * Moves an environment's baselines from any of `oldBases` onto `newBase` after its URL was
   * edited, rewriting both the project in the key and the baseline job URL. A baseline already
   * saved under the new project URL is kept.
   */
  rebaseBaselineUrls(
    scope: EnvironmentScope,
    environmentId: string,
    oldBases: readonly string[],
    newBase: string
  ): Promise<number> {
    return this.mutate(async () => {
      const state = this.state({ scope });
      const stored = state.get<Record<string, string>>(KEY, {}) ?? {};
      const values: Record<string, string> = {};
      const movedKeys: Array<[string, string]> = [];
      let moved = 0;
      for (const [key, url] of Object.entries(stored)) {
        const { nextProject, nextUrl } = rebaseBaselineEntry(
          key,
          url,
          environmentId,
          oldBases,
          newBase
        );
        if (nextProject || nextUrl) moved += 1;
        if (nextProject) movedKeys.push([this.key({ environmentId }, nextProject), nextUrl ?? url]);
        else values[key] = nextUrl ?? url;
      }
      if (moved === 0) return 0;
      for (const [key, url] of movedKeys) values[key] ??= url;
      await state.update(KEY, values);
      return moved;
    });
  }

  /**
   * Copies an environment's baselines to another environment id or scope. A project that already
   * has a baseline under the target keeps it. See EnvironmentRecordsCopy.
   */
  copyEnvironmentRecords(
    from: EnvironmentRecordsRef,
    to: EnvironmentRecordsRef
  ): Promise<EnvironmentRecordsCopy> {
    if (isSameEnvironmentRecordsRef(from, to)) {
      return Promise.resolve(NO_RECORDS_COPIED);
    }
    return this.mutate(async () => {
      const source = this.state(from).get<Record<string, string>>(KEY, {}) ?? {};
      const targetState = this.state(to);
      const values = { ...(targetState.get<Record<string, string>>(KEY, {}) ?? {}) };
      const added: Array<[string, string]> = [];
      for (const [key, url] of Object.entries(source)) {
        const project =
          typeof url === "string" ? parseBaselineKey(key, from.environmentId) : undefined;
        const targetKey =
          project === undefined
            ? undefined
            : this.key({ environmentId: to.environmentId }, project);
        if (targetKey && !(targetKey in values)) {
          values[targetKey] = url;
          added.push([targetKey, url]);
        }
      }
      if (added.length === 0) {
        return NO_RECORDS_COPIED;
      }
      await targetState.update(KEY, values);
      return {
        copied: added.length,
        undo: () =>
          this.mutate(async () => {
            const current = { ...(targetState.get<Record<string, string>>(KEY, {}) ?? {}) };
            let changed = false;
            for (const [key, url] of added) {
              if (current[key] === url) {
                delete current[key];
                changed = true;
              }
            }
            if (changed) await targetState.update(KEY, current);
          })
      };
    });
  }

  /** Removes an environment's baselines from its scope's memento. */
  removeEnvironmentRecords(ref: EnvironmentRecordsRef): Promise<void> {
    return this.mutate(async () => {
      const state = this.state(ref);
      const stored = state.get<Record<string, string>>(KEY, {}) ?? {};
      const values = { ...stored };
      let removed = 0;
      for (const key of Object.keys(stored)) {
        if (parseBaselineKey(key, ref.environmentId) !== undefined) {
          delete values[key];
          removed += 1;
        }
      }
      if (removed > 0) await state.update(KEY, values);
    });
  }
}

function parseBaselineKey(key: string, environmentId: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(key);
    return Array.isArray(parsed) &&
      parsed.length === 2 &&
      parsed[0] === environmentId &&
      typeof parsed[1] === "string"
      ? parsed[1]
      : undefined;
  } catch {
    return undefined;
  }
}

export class HistoryBaselineResolver {
  constructor(
    private readonly data: JenkinsDataService,
    private readonly history: HistoryService,
    readonly store: HistoryBaselineStore
  ) {}

  async project(
    environment: JenkinsEnvironmentRef,
    jobUrl: string,
    request: HistoryRequest = { environment, jobUrl, count: 20, active: () => true }
  ): Promise<{ url: string; multibranch: boolean }> {
    const parent = parseJobUrl(jobUrl, environment.url)?.parentUrl;
    if (parent && parseJobUrl(parent, environment.url)) {
      const info = await this.history.run(request, () =>
        this.data.getJobInfo(environment, parent, request.signal)
      );
      if (info.kind === "multibranch") return { url: parent, multibranch: true };
    }
    return { url: jobUrl, multibranch: false };
  }

  async resolve(input: HistoryRequest, target: JenkinsBuild): Promise<BaselineEvidence> {
    const request = this.history.guard(input);
    const origin: BaselineOrigin = {};
    try {
      if (!request.active()) return { status: "unavailable" };
      const jobUrl = await this.baselineJobUrl(request, origin);
      if (!jobUrl) return { status: "unavailable", message: "Select a baseline job." };
      origin.jobUrl = jobUrl;
      if (ensureTrailingSlash(jobUrl) === ensureTrailingSlash(request.jobUrl))
        return { status: "self", jobUrl, message: "This job is the baseline.", ...origin };
      if (!request.active()) return { status: "unavailable" };
      return await this.compare(request, jobUrl, target, origin);
    } catch (error) {
      // Cancellation mid-request is not a baseline failure.
      if (!request.active()) return { status: "unavailable" };
      return {
        status: "error",
        message: error instanceof Error ? error.message : "Baseline request failed",
        ...origin
      };
    }
  }

  /** For same-job plugin runs, corroborate the literal owner against the
   * tree's job collection. Never request a saved custom endpoint as a job. */
  verifyHistoryOwner(environment: JenkinsEnvironmentRef, owner: string, active: () => boolean) {
    const request = this.history.guard({ environment, active });
    return withoutBrowserSignIn(async () => {
      const parent = parseJobUrl(owner, environment.url)?.parentUrl;
      const folderUrl =
        parent &&
        resolveExactJobUrlForEnvironment(environment.url, parent, "request", "configured");
      const listed = async (viewUrl?: string) => {
        const jobs = await this.history.run(request, () =>
          this.data.getJobCollection(environment, {
            scope: viewUrl ? { kind: "view", viewUrl } : { kind: "root" },
            folderUrl
          })
        );
        return jobs.some(
          (job) =>
            (job.kind === "job" || job.kind === "pipeline") &&
            normalizeJenkinsUrlForComparison(job.url, environment.url) === owner
        );
      };
      if (await listed()) return true;
      if (!owner.includes("/view/")) return false;
      const views = await this.history.run(request, () =>
        this.data.getViewsForEnvironment(environment)
      );
      const view = views.find((item) =>
        owner.startsWith(normalizeJenkinsUrlForComparison(item.url, environment.url))
      );
      return view ? listed(view.url) : false;
    });
  }

  /** Re-authorize a restored comparison without loading history reports. */
  resolveJob(environment: JenkinsEnvironmentRef, jobUrl: string, expectedBaseline?: string) {
    const request = this.history.guard({
      environment,
      jobUrl,
      count: 20 as const,
      active: () => true
    });
    return withoutBrowserSignIn(async () => {
      // Plugin routes lacking a classic identity require an exact stored
      // owner. Do not probe arbitrary paths supplied in serialized state.
      if (!comparisonJobIdentity(environment.url, jobUrl, "configured")) {
        const baselineUrl = this.store.get(environment, jobUrl);
        return baselineUrl ? { ownerUrl: jobUrl, baselineUrl } : undefined;
      }
      const project = await this.project(environment, jobUrl, request);
      // Respect the literal project's settings before considering older
      // snapshots that lost a view or advertised proxy route.
      const direct = this.store.get(environment, project.url);
      if (direct) return { ownerUrl: jobUrl, baselineUrl: direct };
      const automatic = await this.automaticBaseline(request, project);
      if (
        automatic &&
        (!expectedBaseline ||
          comparisonJobIdentity(environment.url, automatic) === expectedBaseline)
      )
        return { ownerUrl: jobUrl, baselineUrl: automatic };
      const custom = this.store.getAliasForRestore(environment, project.url);
      if (!custom || !project.multibranch) return custom;
      // Baselines are stored on the project, navigation goes to the branch.
      const branch = parseJobUrl(jobUrl, environment.url);
      if (!branch) return;
      return { ...custom, ownerUrl: buildJobUrl(custom.ownerUrl, branch.jobName) };
    });
  }

  /** The user's chosen baseline job, else the multibranch `main`/`master` default. */
  private async baselineJobUrl(
    request: HistoryRequest,
    origin: BaselineOrigin
  ): Promise<string | undefined> {
    const project = await this.project(request.environment, request.jobUrl, request);
    const custom = this.store.get(request.environment, project.url);
    if (custom) {
      origin.custom = true;
      return custom;
    }
    const automatic = await this.automaticBaseline(request, project);
    if (automatic) origin.automatic = true;
    return automatic;
  }

  private async automaticBaseline(
    request: HistoryRequest,
    project: { url: string; multibranch: boolean }
  ) {
    if (!project.multibranch || !request.active()) return undefined;
    const jobs = await this.history.run(request, () =>
      this.data.getJobsForFolder(request.environment, project.url, { signal: request.signal })
    );
    return defaultBranchJobUrl(jobs);
  }

  private async compare(
    request: HistoryRequest,
    jobUrl: string,
    target: JenkinsBuild,
    origin: BaselineOrigin
  ): Promise<BaselineEvidence> {
    const job = await this.history.run(request, () =>
      this.data.getJob(request.environment, jobUrl, request.signal)
    );
    const label = decodeJenkinsJobName(job.name);
    const timestamp = target.timestamp;
    if (timestamp === undefined || !Number.isFinite(timestamp))
      return {
        status: "unavailable",
        jobUrl,
        label,
        message: "Build start time unavailable.",
        ...origin
      };
    const baselineRequest = { ...request, jobUrl, anchor: undefined };
    const window = await this.history.summaries(baselineRequest, true);
    const build = latestCompletedBefore(window.builds, timestamp);
    if (!build)
      return {
        status: "unavailable",
        jobUrl,
        label,
        truncated: window.truncated,
        message: window.truncated
          ? "Baseline outside lookup range."
          : "No baseline build completed before this build started.",
        ...origin
      };
    if (!request.active()) return { status: "unavailable" };
    const report = await this.history.report(baselineRequest, build);
    return {
      status: report.status,
      jobUrl,
      label,
      build,
      report,
      truncated: window.truncated,
      message: report.message,
      ...origin
    };
  }
}

function defaultBranchJobUrl(jobs: Array<{ name: string; url: string }>): string | undefined {
  return (
    jobs.find((job) => decodeJenkinsJobName(job.name) === "main")?.url ??
    jobs.find((job) => decodeJenkinsJobName(job.name) === "master")?.url
  );
}

/** Latest completion at or before `timestamp`; build number breaks ties. */
function latestCompletedBefore(
  builds: JenkinsBuild[],
  timestamp: number
): JenkinsBuild | undefined {
  let best: JenkinsBuild | undefined;
  let bestTime = -Infinity;
  for (const build of builds) {
    const completed = completionTime(build);
    if (completed === undefined || completed > timestamp) continue;
    if (!best || completed > bestTime || (completed === bestTime && build.number > best.number)) {
      best = build;
      bestTime = completed;
    }
  }
  return best;
}

function rebaseBaselineEntry(
  key: string,
  url: string,
  environmentId: string,
  oldBases: readonly string[],
  newBase: string
): { nextProject?: string; nextUrl?: string } {
  const project = typeof url === "string" ? parseBaselineKey(key, environmentId) : undefined;
  if (project === undefined) return {};
  return {
    nextProject: rebaseEnvironmentUrl(project, oldBases, newBase),
    nextUrl: rebaseEnvironmentUrl(url, oldBases, newBase)
  };
}
