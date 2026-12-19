import {
  isFailingJobColor,
  isJobColorDisabled,
  isRunningJobColor
} from "../formatters/JobColorFormatters";
import type {
  JenkinsJobInfo,
  JenkinsNodeInfo,
  JenkinsQueueItemInfo
} from "../jenkins/JenkinsDataService";
import type { JenkinsEnvironmentRef } from "../jenkins/JenkinsEnvironmentRef";
import type { ScopedCache } from "../services/ScopedCache";
import type {
  JobsFolderSummary,
  NodesFolderSummary,
  QueueFolderSummary
} from "./items/TreeItemSummaries";

export type EnvironmentSummary = {
  jobs?: JobsFolderSummary;
  nodes?: NodesFolderSummary;
  queue?: QueueFolderSummary;
};

export type EnvironmentSummaryTotals = {
  running: number;
  queue: number;
  hasData: boolean;
};

export class EnvironmentSummaryStore {
  constructor(
    private readonly cache: ScopedCache,
    private readonly notify: (environment: JenkinsEnvironmentRef) => void
  ) {}

  get(environment: JenkinsEnvironmentRef): EnvironmentSummary | undefined {
    return this.cache.get<EnvironmentSummary>(this.buildKey(environment));
  }

  updateFromJobs(environment: JenkinsEnvironmentRef, jobs: JenkinsJobInfo[]): void {
    this.updateSummary(environment, "jobs", buildJobsSummary(jobs), areFlatSummariesEqual);
  }

  updateFromNodes(environment: JenkinsEnvironmentRef, nodes: JenkinsNodeInfo[]): void {
    this.updateSummary(environment, "nodes", buildNodesSummary(nodes), areFlatSummariesEqual);
  }

  updateFromQueue(environment: JenkinsEnvironmentRef, items: JenkinsQueueItemInfo[]): void {
    this.updateSummary(environment, "queue", { total: items.length }, areFlatSummariesEqual);
  }

  clearAll(): void {
    this.cache.clear();
  }

  clearForEnvironment(environmentId?: string): void {
    if (!environmentId) {
      this.clearAll();
      return;
    }
    this.cache.clearForEnvironment(environmentId);
  }

  getTotals(): EnvironmentSummaryTotals {
    let running = 0;
    let queue = 0;
    let hasData = false;

    for (const summary of this.cache.values<EnvironmentSummary>()) {
      if (summary.jobs) {
        running += summary.jobs.running;
        hasData = true;
      }
      if (summary.queue) {
        queue += summary.queue.total;
        hasData = true;
      }
    }

    return { running, queue, hasData };
  }

  private updateSummary<SummaryKey extends keyof EnvironmentSummary>(
    environment: JenkinsEnvironmentRef,
    key: SummaryKey,
    value: EnvironmentSummary[SummaryKey],
    areEqual: (
      left: EnvironmentSummary[SummaryKey],
      right: EnvironmentSummary[SummaryKey]
    ) => boolean
  ): void {
    const cacheKey = this.buildKey(environment);
    const current = this.cache.get<EnvironmentSummary>(cacheKey);
    if (current && areEqual(current[key], value)) {
      this.cache.set(cacheKey, current);
      return;
    }

    const next = current ? { ...current, [key]: value } : { [key]: value };
    this.cache.set<EnvironmentSummary>(cacheKey, next);
    this.notify(environment);
  }

  private buildKey(environment: JenkinsEnvironmentRef): string {
    return this.cache.buildEnvironmentKey(environment);
  }
}

function buildJobsSummary(jobs: JenkinsJobInfo[]): JobsFolderSummary {
  let failing = 0;
  let freestyleJobs = 0;
  let pipelines = 0;
  let folders = 0;
  let disabled = 0;
  let running = 0;

  for (const job of jobs) {
    let isFolder = false;
    switch (job.kind) {
      case "folder":
      case "multibranch":
        folders += 1;
        isFolder = true;
        break;
      case "pipeline":
        pipelines += 1;
        break;
      default:
        freestyleJobs += 1;
        break;
    }
    if (!isFolder && isRunningJobColor(job.color)) {
      running += 1;
    }
    if (!isFolder && isFailingJobColor(job.color)) {
      failing += 1;
    }
    if (isJobColorDisabled(job.color)) {
      disabled += 1;
    }
  }

  return {
    total: jobs.length,
    jobs: freestyleJobs,
    pipelines,
    folders,
    disabled,
    failing,
    running
  };
}

function buildNodesSummary(nodes: JenkinsNodeInfo[]): NodesFolderSummary {
  let offline = 0;
  for (const node of nodes) {
    if (node.offline) {
      offline += 1;
    }
  }
  return { total: nodes.length, online: nodes.length - offline, offline };
}

// Summaries are flat records of counts, so comparing every own key keeps new fields covered.
function areFlatSummariesEqual<Summary extends object>(left?: Summary, right?: Summary): boolean {
  if (!left || !right) {
    return left === right;
  }
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftRecord);
  if (leftKeys.length !== Object.keys(rightRecord).length) {
    return false;
  }
  return leftKeys.every(
    (key) => Object.hasOwn(rightRecord, key) && leftRecord[key] === rightRecord[key]
  );
}
