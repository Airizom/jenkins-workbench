import type * as vscode from "vscode";
import type { JenkinsDataService } from "../jenkins/JenkinsDataService";
import type { JenkinsEnvironmentRef } from "../jenkins/JenkinsEnvironmentRef";
import type { JenkinsBuild } from "../jenkins/types";
import { ensureTrailingSlash } from "../jenkins/urls";
import {
  completionTime,
  type HistoryBuild,
  type HistoryReport,
  limitHistoryReport,
  normalizeHistoryReport
} from "./HistoryAnalysis";
import { StageHistory, type StageHistoryRequest, type StageWindow } from "./StageHistory";

export type { StageWindow } from "./StageHistory";

export const HISTORY_PAGE_SIZE = 100;
export const HISTORY_SEARCH_LIMIT = 500;

export interface HistoryRequest {
  environment: JenkinsEnvironmentRef;
  jobUrl: string;
  count: 10 | 20 | 50;
  anchor?: JenkinsBuild;
  refresh?: boolean;
  signal?: AbortSignal;
  active: () => boolean;
}

export type HistoryTask = Pick<HistoryRequest, "environment" | "active" | "signal">;

export interface HistoryWindow {
  builds: HistoryBuild[];
  truncated: boolean;
}
interface CachedReport {
  report: HistoryReport;
  expires: number;
  // A window projection cannot satisfy a baseline or a larger window per-build allowance.
  caseLimit?: number;
}

function isCompletedBeforeAnchor(build: JenkinsBuild, anchor?: JenkinsBuild): boolean {
  if (build.building || !build.result) return false;
  if (!anchor) return true;
  const completed = completionTime(build);
  return (
    build.number < anchor.number &&
    completed !== undefined &&
    anchor.timestamp !== undefined &&
    Number.isFinite(anchor.timestamp) &&
    completed <= anchor.timestamp
  );
}

/** One shared scheduler/cache for all history consumers. */
export class HistoryService implements vscode.Disposable {
  private cache = new Map<string, CachedReport>();
  private pending = new Map<
    string,
    {
      promise: Promise<HistoryReport | undefined>;
      controller: AbortController;
      subscribers: (() => boolean)[];
    }
  >();
  private queues = new Map<string, { running: number; waiting: (() => void)[] }>();
  private generation = 0;
  private readonly stages: StageHistory;
  constructor(private readonly data: JenkinsDataService) {
    this.stages = new StageHistory(data);
  }

  loadStages(
    request: StageHistoryRequest,
    progress: (window: StageWindow) => void
  ): Promise<StageWindow> {
    return this.stages.load(this, request, progress);
  }

  invalidate(): void {
    this.generation++;
    this.cache.clear();
    for (const entry of this.pending.values()) entry.controller.abort();
    this.pending.clear();
    this.stages.invalidate();
  }
  dispose(): void {
    this.invalidate();
  }

  guard<T extends HistoryTask>(request: T): T {
    const generation = this.generation;
    return {
      ...request,
      active: () => generation === this.generation && !request.signal?.aborted && request.active()
    };
  }
  async run<T>(input: HistoryTask, operation: () => Promise<T>): Promise<T> {
    const request = this.guard(input);
    return this.schedule(
      request.environment,
      async () => {
        if (!request.active()) throw new Error("History request cancelled");
        const result = await operation();
        if (!request.active()) throw new Error("History request cancelled");
        return result;
      },
      request.signal
    );
  }

  private environmentKey(environment: JenkinsEnvironmentRef): string {
    return JSON.stringify([environment.scope, environment.environmentId, environment.url]);
  }

  private async schedule<T>(
    environment: JenkinsEnvironmentRef,
    operation: () => Promise<T>,
    signal?: AbortSignal
  ): Promise<T> {
    signal?.throwIfAborted();
    const key = this.environmentKey(environment);
    let queue = this.queues.get(key);
    if (!queue) {
      queue = { running: 0, waiting: [] };
      this.queues.set(key, queue);
    }
    if (queue.running >= 3) {
      const waiting = queue.waiting;
      await new Promise<void>((resolve, reject) => {
        const start = () => {
          signal?.removeEventListener("abort", cancel);
          resolve();
        };
        const cancel = () => {
          waiting.splice(waiting.indexOf(start), 1);
          reject(new Error("History request cancelled"));
        };
        waiting.push(start);
        signal?.addEventListener("abort", cancel, { once: true });
      });
    } else queue.running++;
    try {
      return await operation();
    } finally {
      const next = queue.waiting.shift();
      if (next) next();
      else {
        queue.running--;
        if (!queue.running) this.queues.delete(key);
      }
    }
  }

  async summaries(
    input: HistoryRequest,
    all = false
  ): Promise<{ builds: JenkinsBuild[]; truncated: boolean; omitted?: boolean }> {
    const request = this.guard(input);
    const found = new Map<number, JenkinsBuild>();
    let omitted = false;
    const result = (truncated: boolean) => ({
      builds: [...found.values()].sort((a, b) => b.number - a.number),
      truncated,
      ...(omitted && { omitted })
    });
    for (let offset = 0; offset < HISTORY_SEARCH_LIMIT; offset += HISTORY_PAGE_SIZE) {
      if (!request.active()) break;
      const page = await this.schedule(
        request.environment,
        async () => {
          if (!request.active()) return [];
          return this.data.getBuildsForJob(request.environment, request.jobUrl, HISTORY_PAGE_SIZE, {
            offset,
            bypassCache: request.refresh,
            cacheHistoryPage: true,
            ...(request.signal && { signal: request.signal })
          });
        },
        request.signal
      );
      if (!request.active()) throw new Error("History request cancelled");
      for (const build of page) {
        if (!build || !Number.isSafeInteger(build.number) || build.number < 0) {
          omitted = true;
          continue;
        }
        if (!isCompletedBeforeAnchor(build, request.anchor)) continue;
        found.set(build.number, build);
      }
      if (page.length < HISTORY_PAGE_SIZE || (!all && found.size >= request.count))
        return result(false);
    }
    return result(true);
  }

  report(request: HistoryRequest, build: JenkinsBuild): Promise<HistoryReport> {
    return this.readReport(this.guard(request), build);
  }

  private getCachedReport(key: string, caseLimit?: number): HistoryReport | undefined {
    const cached = this.cache.get(key);
    if (
      !cached ||
      cached.expires <= Date.now() ||
      (cached.caseLimit !== undefined && (caseLimit === undefined || caseLimit > cached.caseLimit))
    ) {
      return undefined;
    }
    this.cache.delete(key);
    this.cache.set(key, cached);
    return caseLimit === undefined ? cached.report : limitHistoryReport(cached.report, caseLimit);
  }

  private cacheReport(key: string, report: HistoryReport, caseLimit?: number): void {
    this.cache.delete(key);
    if (report.cases.length > 250_000) return;
    this.cache.set(key, {
      report,
      caseLimit: report.truncated ? caseLimit : undefined,
      expires: Date.now() + (report.status === "available" ? 300_000 : 15_000)
    });
    let total = [...this.cache.values()].reduce((sum, value) => sum + value.report.cases.length, 0);
    for (const [oldKey, old] of this.cache) {
      if (this.cache.size <= 200 && total <= 250_000) break;
      total -= old.report.cases.length;
      this.cache.delete(oldKey);
    }
  }

  private async readReport(
    request: HistoryRequest,
    build: JenkinsBuild,
    caseLimit?: number
  ): Promise<HistoryReport> {
    const key = `${this.environmentKey(request.environment)}:${ensureTrailingSlash(build.url)}:history`;
    const cached = request.refresh ? undefined : this.getCachedReport(key, caseLimit);
    if (cached) return cached;
    const generation = this.generation;
    // A cancelled share yields no report; retry only while this request is still current.
    const settle = (report: HistoryReport | undefined): HistoryReport | Promise<HistoryReport> =>
      report
        ? caseLimit === undefined
          ? report
          : limitHistoryReport(report, caseLimit)
        : generation === this.generation && request.active()
          ? this.readReport(request, build, caseLimit)
          : { status: "unavailable", cases: [] };
    const subscribe = (controller: AbortController, subscribers: (() => boolean)[]) => {
      const cancel = () => {
        if (!subscribers.some((active) => active())) controller.abort();
      };
      request.signal?.addEventListener("abort", cancel, { once: true });
      return () => request.signal?.removeEventListener("abort", cancel);
    };
    const pending = this.pending.get(key);
    if (pending && !pending.controller.signal.aborted) {
      pending.subscribers.push(request.active);
      const unsubscribe = subscribe(pending.controller, pending.subscribers);
      try {
        return settle(await pending.promise);
      } finally {
        unsubscribe();
      }
    }
    const subscribers = [request.active];
    const controller = new AbortController();
    const unsubscribe = subscribe(controller, subscribers);
    const operation = this.schedule<HistoryReport | undefined>(
      request.environment,
      async () => {
        // Once shared, a request belongs to every subscriber, not the first panel.
        // Cancellation is not a fetched unavailable report and must not be cached.
        if (generation !== this.generation || !subscribers.some((active) => active()))
          return undefined;
        try {
          return normalizeHistoryReport(
            await this.data.getTestReport(request.environment, build.url, {
              projection: "history",
              signal: controller.signal
            })
          );
        } catch (error) {
          return {
            status: "error",
            cases: [],
            message: error instanceof Error ? error.message : "Report request failed"
          };
        }
      },
      controller.signal
    ).catch((error) => {
      if (controller.signal.aborted) return undefined;
      throw error;
    });
    this.pending.set(key, { promise: operation, subscribers, controller });
    let report: HistoryReport | undefined;
    try {
      report = await operation;
      if (
        report &&
        generation === this.generation &&
        subscribers.some((active) => active()) &&
        report.status !== "error"
      ) {
        // Share the complete in-flight response. Retain only what this window needs.
        if (caseLimit !== undefined) report = limitHistoryReport(report, caseLimit);
        this.cacheReport(key, report, caseLimit);
        return report;
      }
    } finally {
      unsubscribe();
      if (this.pending.get(key)?.promise === operation) this.pending.delete(key);
    }
    return settle(report);
  }

  async load(input: HistoryRequest): Promise<HistoryWindow> {
    const request = this.guard(input);
    const window = await this.summaries(request);
    const selected = (request.anchor ? [request.anchor, ...window.builds] : window.builds).slice(
      0,
      request.count
    );
    const builds: HistoryBuild[] = [];
    const caseLimit = Math.floor(50_000 / request.count);
    // Three workers schedule only while the consumer remains active.
    let cursor = 0;
    await Promise.all(
      Array.from({ length: 3 }, async () => {
        while (cursor < selected.length && request.active()) {
          const index = cursor++;
          const build = selected[index];
          // eslint-disable-next-line react-doctor/async-await-in-loop -- Each of the three workers has one report request in flight.
          const report = await this.readReport(request, build, caseLimit);
          builds[index] = { build, report };
        }
      })
    );
    return { builds: builds.filter(Boolean), truncated: window.truncated };
  }
}
