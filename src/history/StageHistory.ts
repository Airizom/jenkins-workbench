import { withoutBrowserSignIn } from "../jenkins/client/JenkinsAuthenticationScope";
import { JenkinsActionError } from "../jenkins/errors";
import type { JenkinsDataService } from "../jenkins/JenkinsDataService";
import { matchesWorkflowNumber } from "../jenkins/pipeline/JenkinsPipelineAdapter";
import type { JenkinsBuild } from "../jenkins/types";
import { isBuildQueueId, isBuildTimestamp } from "../shared/build/BuildCompletionEvidence";
import { verifiedHistoryRun } from "./HistoryBuildRoute";
import type { HistoryRequest, HistoryService } from "./HistoryService";
import { normalizeStageWorkflow, type StageWorkflow } from "./StageAnalysis";

export interface StageWindow {
  builds: { build: JenkinsBuild; workflow: StageWorkflow }[];
  truncated: boolean;
  omitted?: boolean;
}
export type StageHistoryRequest = HistoryRequest & {
  signal: AbortSignal;
  /** Only observations from this interrupted manual refresh may be reused. */
  refreshed?: WeakSet<StageWorkflow>;
};

interface PendingWorkflow {
  refresh: boolean;
  subscribers: Set<StageHistoryRequest>;
  controller: AbortController;
  promise: Promise<StageWorkflow>;
}

const MAX_STAGES = 50_000;
const MAX_RUNS = 200;

function workflowIdentity({ environment }: StageHistoryRequest, build: JenkinsBuild, url: string) {
  // Timestamp evidence can coalesce simultaneous readers, but only queue
  // evidence permits retaining a completed workflow for a later load.
  const cacheable = isBuildQueueId(build.queueId);
  const key =
    cacheable || isBuildTimestamp(build.timestamp)
      ? JSON.stringify([
          environment.scope,
          environment.environmentId,
          environment.url,
          url,
          cacheable ? build.queueId : null,
          isBuildTimestamp(build.timestamp) ? build.timestamp : null,
          build.result
        ])
      : undefined;
  return { key, cacheable };
}

function workflowError(error: unknown): StageWorkflow {
  const denied =
    error instanceof JenkinsActionError &&
    (error.code === "auth" || error.statusCode === 401 || error.statusCode === 403);
  return {
    status: "error",
    stages: [],
    message: denied
      ? "Stage access denied. Check Jenkins credentials and build permissions."
      : "Could not load pipeline stages. Refresh to retry."
  };
}

/** Only a compact, completed observation with queue evidence can outlive its load. */
export class StageHistory {
  private readonly cache = new Map<string, { workflow: StageWorkflow; expires: number }>();
  private readonly pending = new Map<string, PendingWorkflow>();
  private readonly loads = new Set<AbortController>();

  constructor(private readonly data: JenkinsDataService) {}

  invalidate(): void {
    this.cache.clear();
    for (const load of this.loads) load.abort();
    this.loads.clear();
    this.pending.clear();
  }

  private remember(key: string, workflow: StageWorkflow): void {
    if (workflow.status !== "available" || workflow.stages.length > MAX_STAGES) return;
    this.cache.set(key, { workflow, expires: Date.now() + 300_000 });
    let total = 0;
    for (const entry of this.cache.values()) total += entry.workflow.stages.length;
    for (const [oldest, entry] of this.cache) {
      if (this.cache.size <= MAX_RUNS && total <= MAX_STAGES) break;
      this.cache.delete(oldest);
      total -= entry.workflow.stages.length;
    }
  }

  private takeCachedWorkflow(key: string, request: StageHistoryRequest): StageWorkflow | undefined {
    const cached = this.cache.get(key);
    if (!cached) return undefined;
    this.cache.delete(key);
    if (
      cached.expires <= Date.now() ||
      (request.refresh && !request.refreshed?.has(cached.workflow))
    )
      return undefined;
    this.cache.set(key, cached);
    return cached.workflow;
  }

  private async read(
    history: HistoryService,
    request: StageHistoryRequest,
    build: JenkinsBuild
  ): Promise<StageWorkflow> {
    const { environment, signal, refresh } = request;
    let url: string;
    try {
      url = verifiedHistoryRun(environment.url, build, request.jobUrl).url;
    } catch {
      return { status: "unavailable", stages: [], message: "Could not verify the build URL." };
    }
    const { key, cacheable } = workflowIdentity(request, build, url);
    const cached = cacheable && key ? this.takeCachedWorkflow(key, request) : undefined;
    if (cached) return cached;

    let pending = key ? this.pending.get(key) : undefined;
    if (!pending || pending.controller.signal.aborted || (refresh && !pending.refresh)) {
      const controller = new AbortController();
      const subscribers = new Set([request]);
      const active = () =>
        !controller.signal.aborted && [...subscribers].some((item) => item.active());
      const promise = history
        .run({ environment, active, signal: controller.signal }, async () => {
          const run = await withoutBrowserSignIn(() =>
            this.data.getWorkflowRun(environment, url, build, {
              signal: controller.signal,
              bypassCache: refresh
            })
          );
          if (!matchesWorkflowNumber(run, build.number)) {
            return {
              status: "unavailable" as const,
              stages: [],
              message: "Jenkins returned a different run."
            };
          }
          const workflow = normalizeStageWorkflow(run);
          if (cacheable && key && active() && this.pending.get(key)?.controller === controller)
            this.remember(key, workflow);
          return workflow;
        })
        .catch(workflowError)
        .finally(() => {
          if (key && this.pending.get(key)?.controller === controller) this.pending.delete(key);
        });
      pending = { refresh: !!refresh, controller, subscribers, promise };
      if (key) this.pending.set(key, pending);
    }
    const { subscribers, controller, promise } = pending;
    subscribers.add(request);
    const leave = () => {
      subscribers.delete(request);
      if (!subscribers.size) controller.abort();
    };
    signal.addEventListener("abort", leave, { once: true });
    try {
      return await promise;
    } finally {
      signal.removeEventListener("abort", leave);
      subscribers.delete(request);
    }
  }

  async load(
    history: HistoryService,
    input: StageHistoryRequest,
    progress: (window: StageWindow) => void
  ): Promise<StageWindow> {
    const load = new AbortController();
    const cancel = () => load.abort();
    input.signal.throwIfAborted();
    input.signal.addEventListener("abort", cancel, { once: true });
    this.loads.add(load);
    const request = history.guard({
      ...input,
      signal: load.signal,
      active: () => !load.signal.aborted && input.active()
    });
    try {
      const { builds, ...summary } = await history.summaries(request);
      const rows: StageWindow["builds"] = builds.slice(0, request.count).map((build) => ({
        build,
        workflow: { status: "loading", stages: [] }
      }));
      // Snapshot the array so later completions cannot mutate posted results.
      const post = () => progress({ builds: rows.slice(), ...summary });
      if (request.active() && rows.length) post();
      let cursor = 0;
      let completed = 0;
      await Promise.all(
        Array.from({ length: 3 }, async () => {
          while (request.active() && cursor < rows.length) {
            const index = cursor++;
            const build = rows[index].build;
            const workflow = await this.read(history, request, build);
            if (!request.active()) return;
            request.refreshed?.add(workflow);
            rows[index] = { build, workflow };
            completed++;
            if (completed < rows.length && (completed === 1 || completed % 5 === 0)) post();
          }
        })
      );
      return { builds: rows, ...summary };
    } finally {
      input.signal.removeEventListener("abort", cancel);
      this.loads.delete(load);
      load.abort();
    }
  }
}
