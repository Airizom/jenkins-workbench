import type * as vscode from "vscode";
import type { EnvironmentScope } from "./JenkinsEnvironmentStore";
import {
  JenkinsScopedJobStore,
  mergeScopedJobEntryMetadata,
  type ScopedJobStoreEntry
} from "./ScopedJobStore";
import { readWatchPreferences, type WatchPreferences } from "./WatchPreferences";

export type WatchStatusKind = "success" | "failure" | "unstable" | "other" | "unknown";

export interface StoredWatchedJobEntry extends ScopedJobStoreEntry {
  notifications?: WatchPreferences;
  lastStatus?: WatchStatusKind;
  lastCompletedBuildNumber?: number;
  lastCompletedQueueId?: number;
  lastCompletedTimestamp?: number;
  completedResultRecorded?: boolean;
  lastIsBuilding?: boolean;
}

export interface WatchedJobEntry extends StoredWatchedJobEntry {
  scope: EnvironmentScope;
}

export const WATCHED_JOBS_KEY = "jenkinsWorkbench.watchedJobs";

export class JenkinsWatchStore extends JenkinsScopedJobStore<StoredWatchedJobEntry> {
  constructor(context: vscode.ExtensionContext) {
    super(context, WATCHED_JOBS_KEY);
  }

  async listWatchedJobs(): Promise<WatchedJobEntry[]> {
    return this.listWithScope((scope, entry) => ({
      ...entry,
      scope,
      ...(entry.notifications && { notifications: readWatchPreferences(entry.notifications) })
    }));
  }

  currentWatch(scope: EnvironmentScope, environmentId: string, jobUrl: string) {
    return this.readEntries(scope).find(
      (entry) => entry.environmentId === environmentId && entry.jobUrl === jobUrl
    );
  }

  updatePreferences(
    { scope, environmentId, jobUrl }: WatchedJobEntry,
    change: (current: WatchPreferences) => WatchPreferences
  ) {
    return this.updateJob(scope, environmentId, jobUrl, (entry) => {
      const notifications = readWatchPreferences(change(readWatchPreferences(entry.notifications)));
      if (!Object.keys(notifications).length) {
        const { notifications: removed, ...rest } = entry;
        return removed ? rest : undefined;
      }
      return { ...entry, notifications };
    });
  }

  async getWatchedJobUrls(scope: EnvironmentScope, environmentId: string): Promise<Set<string>> {
    return this.getJobUrls(scope, environmentId);
  }

  async isWatched(
    scope: EnvironmentScope,
    environmentId: string,
    jobUrl: string
  ): Promise<boolean> {
    return this.isTracked(scope, environmentId, jobUrl);
  }

  async addWatch(
    scope: EnvironmentScope,
    entry: StoredWatchedJobEntry,
    assertCurrent?: () => void
  ): Promise<void> {
    await this.addOrUpdate(scope, entry, mergeScopedJobEntryMetadata, assertCurrent);
  }

  async removeWatch(
    scope: EnvironmentScope,
    environmentId: string,
    jobUrl: string,
    assertCurrent?: () => void
  ): Promise<boolean> {
    return this.remove(scope, environmentId, jobUrl, assertCurrent);
  }

  async removeWatchesForEnvironment(scope: EnvironmentScope, environmentId: string): Promise<void> {
    await this.removeForEnvironment(scope, environmentId);
  }

  async updateWatchStatus(
    scope: EnvironmentScope,
    environmentId: string,
    jobUrl: string,
    update: {
      lastStatus?: WatchStatusKind;
      lastCompletedBuildNumber?: number;
      lastCompletedQueueId?: number;
      lastCompletedTimestamp?: number;
      lastIsBuilding?: boolean;
      jobName?: string;
    },
    expected?: WatchedJobEntry
  ): Promise<boolean> {
    return this.updateJob(scope, environmentId, jobUrl, (entry) => {
      // A sync or another window may have advanced the watch during the request.
      if (
        expected &&
        (expected.lastCompletedBuildNumber !== entry.lastCompletedBuildNumber ||
          expected.lastCompletedQueueId !== entry.lastCompletedQueueId ||
          expected.lastCompletedTimestamp !== entry.lastCompletedTimestamp ||
          expected.lastStatus !== entry.lastStatus)
      )
        return undefined;
      const shouldUpdateCompleted = typeof update.lastCompletedBuildNumber === "number";
      const shouldUpdateBuilding = typeof update.lastIsBuilding === "boolean";

      const nextStatus = update.lastStatus ?? entry.lastStatus;
      const nextCompleted = shouldUpdateCompleted
        ? update.lastCompletedBuildNumber
        : entry.lastCompletedBuildNumber;
      const nextBuilding = shouldUpdateBuilding ? update.lastIsBuilding : entry.lastIsBuilding;
      const nextJobName = update.jobName ?? entry.jobName;

      const changed =
        nextStatus !== entry.lastStatus ||
        nextCompleted !== entry.lastCompletedBuildNumber ||
        (shouldUpdateCompleted &&
          (update.lastCompletedQueueId !== entry.lastCompletedQueueId ||
            update.lastCompletedTimestamp !== entry.lastCompletedTimestamp)) ||
        nextBuilding !== entry.lastIsBuilding ||
        nextJobName !== entry.jobName;

      if (!changed) {
        return undefined;
      }

      return {
        ...entry,
        lastStatus: nextStatus,
        lastCompletedBuildNumber: nextCompleted,
        completedResultRecorded: shouldUpdateCompleted || entry.completedResultRecorded,
        lastCompletedTimestamp: shouldUpdateCompleted
          ? update.lastCompletedTimestamp
          : entry.lastCompletedTimestamp,
        lastCompletedQueueId: shouldUpdateCompleted
          ? update.lastCompletedQueueId
          : entry.lastCompletedQueueId,
        lastIsBuilding: nextBuilding,
        jobName: nextJobName
      };
    });
  }

  async updateWatchUrl(
    scope: EnvironmentScope,
    environmentId: string,
    oldJobUrl: string,
    newJobUrl: string,
    newJobName?: string
  ): Promise<boolean> {
    return this.updateUrl(scope, environmentId, oldJobUrl, newJobUrl, newJobName, mergeWatchEntry);
  }

  async rebaseWatchUrls(
    scope: EnvironmentScope,
    environmentId: string,
    oldBases: readonly string[],
    newBase: string
  ): Promise<number> {
    return this.rebaseForEnvironment(scope, environmentId, oldBases, newBase, mergeWatchEntry);
  }
}

function mergeWatchEntry(
  existing: StoredWatchedJobEntry,
  incoming: StoredWatchedJobEntry
): StoredWatchedJobEntry {
  return {
    ...mergeScopedJobEntryMetadata(existing, incoming),
    notifications: existing.notifications ?? incoming.notifications,
    lastStatus: existing.lastStatus ?? incoming.lastStatus,
    lastCompletedBuildNumber:
      existing.lastCompletedBuildNumber ?? incoming.lastCompletedBuildNumber,
    lastCompletedTimestamp:
      existing.lastCompletedBuildNumber !== undefined
        ? existing.lastCompletedTimestamp
        : incoming.lastCompletedTimestamp,
    completedResultRecorded:
      existing.lastCompletedBuildNumber !== undefined
        ? existing.completedResultRecorded
        : incoming.completedResultRecorded,
    lastCompletedQueueId:
      existing.lastCompletedBuildNumber !== undefined
        ? existing.lastCompletedQueueId
        : incoming.lastCompletedQueueId,
    lastIsBuilding: existing.lastIsBuilding ?? incoming.lastIsBuilding
  };
}
