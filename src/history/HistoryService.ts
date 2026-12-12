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

export const HISTORY_PAGE_SIZE = 100;
export const HISTORY_SEARCH_LIMIT = 500;

export interface HistoryRequest {
  environment: JenkinsEnvironmentRef;
  jobUrl: string;
  count: 10 | 20 | 50;
  anchor?: JenkinsBuild;
  refresh?: boolean;
  active: () => boolean;
}

export type HistoryTask = Pick<HistoryRequest, "environment" | "active">;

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

/** One shared scheduler/cache for all history consumers. */
export class HistoryService implements vscode.Disposable {
  private cache = new Map<string, CachedReport>();
  private pending = new Map<
    string,
    { promise: Promise<HistoryReport | undefined>; subscribers: (() => boolean)[] }
  >();
  private queues = new Map<string, { running: number; waiting: (() => void)[] }>();
  private generation = 0;
  constructor(private readonly data: JenkinsDataService) {}

  invalidate(): void {
    this.generation++;
    this.cache.clear();
    this.pending.clear();
  }
  dispose(): void {
    this.invalidate();
  }

  guard<T extends HistoryTask>(request: T): T {
    const generation = this.generation;
    return { ...request, active: () => generation === this.generation && request.active() };
  }
  async run<T>(input: HistoryTask, operation: () => Promise<T>): Promise<T> {
    const request = this.guard(input);
    return this.schedule(request.environment, async () => {
      if (!request.active()) throw new Error("History request cancelled");
      const result = await operation();
      if (!request.active()) throw new Error("History request cancelled");
      return result;
    });
  }

  private environmentKey(environment: JenkinsEnvironmentRef): string {
    return JSON.stringify([environment.scope, environment.environmentId, environment.url]);
  }

  private async schedule<T>(
    environment: JenkinsEnvironmentRef,
    operation: () => Promise<T>
  ): Promise<T> {
    const key = this.environmentKey(environment);
    let queue = this.queues.get(key);
    if (!queue) {
      queue = { running: 0, waiting: [] };
      this.queues.set(key, queue);
    }
    if (queue.running >= 3) await new Promise<void>((resolve) => queue.waiting.push(resolve));
    else queue.running++;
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
  ): Promise<{ builds: JenkinsBuild[]; truncated: boolean }> {
    const request = this.guard(input);
    const found = new Map<number, JenkinsBuild>();
    for (let offset = 0; offset < HISTORY_SEARCH_LIMIT; offset += HISTORY_PAGE_SIZE) {
      if (!request.active()) break;
      const page = await this.schedule(request.environment, async () => {
        if (!request.active()) return [];
        return this.data.getBuildsForJob(request.environment, request.jobUrl, HISTORY_PAGE_SIZE, {
          offset,
          bypassCache: request.refresh
        });
      });
      if (!request.active()) throw new Error("History request cancelled");
      for (const build of page) {
        if (build.building || !build.result) continue;
        if (request.anchor) {
          const completed = completionTime(build);
          const anchorTime = request.anchor.timestamp;
          if (
            build.number >= request.anchor.number ||
            completed === undefined ||
            anchorTime === undefined ||
            !Number.isFinite(anchorTime) ||
            completed > anchorTime
          )
            continue;
        }
        found.set(build.number, build);
      }
      if (page.length < HISTORY_PAGE_SIZE || (!all && found.size >= request.count))
        return {
          builds: [...found.values()].sort((a, b) => b.number - a.number),
          truncated: false
        };
    }
    return { builds: [...found.values()].sort((a, b) => b.number - a.number), truncated: true };
  }

  report(request: HistoryRequest, build: JenkinsBuild): Promise<HistoryReport> {
    return this.readReport(request, build);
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
    const pending = this.pending.get(key);
    if (pending) {
      pending.subscribers.push(request.active);
      return settle(await pending.promise);
    }
    const subscribers = [request.active];
    const operation = this.schedule<HistoryReport | undefined>(request.environment, async () => {
      // Once shared, a request belongs to every subscriber, not the first panel.
      // Cancellation is not a fetched unavailable report and must not be cached.
      if (generation !== this.generation || !subscribers.some((active) => active()))
        return undefined;
      try {
        return normalizeHistoryReport(
          await this.data.getTestReport(request.environment, build.url, { projection: "history" })
        );
      } catch (error) {
        return {
          status: "error",
          cases: [],
          message: error instanceof Error ? error.message : "Report request failed"
        };
      }
    });
    this.pending.set(key, { promise: operation, subscribers });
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
