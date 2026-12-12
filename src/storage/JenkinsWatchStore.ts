import type * as vscode from "vscode";
import type { EnvironmentRecordsCopy, EnvironmentRecordsRef } from "./EnvironmentRecordCopy";
import type { EnvironmentRecordStore } from "./EnvironmentRecordParticipant";
import type { EnvironmentScope } from "./JenkinsEnvironmentStore";
import {
  JenkinsScopedJobStore,
  mergeScopedJobEntryMetadata,
  type ScopedJobStoreEntry
} from "./ScopedJobStore";

export type WatchStatusKind = "success" | "failure" | "other" | "unknown";

export interface StoredWatchedJobEntry extends ScopedJobStoreEntry {
  lastStatus?: WatchStatusKind;
  lastCompletedBuildNumber?: number;
  lastIsBuilding?: boolean;
}

export interface WatchedJobEntry extends StoredWatchedJobEntry {
  scope: EnvironmentScope;
}

export const WATCHED_JOBS_KEY = "jenkinsWorkbench.watchedJobs";

export class JenkinsWatchStore
  extends JenkinsScopedJobStore<StoredWatchedJobEntry>
  implements EnvironmentRecordStore
{
  constructor(context: vscode.ExtensionContext) {
    super(context, WATCHED_JOBS_KEY);
  }

  async listWatchedJobs(): Promise<WatchedJobEntry[]> {
    return this.listWithScope((scope, entry) => ({ ...entry, scope }));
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
      lastIsBuilding?: boolean;
      jobName?: string;
    }
  ): Promise<void> {
    await this.updateJob(scope, environmentId, jobUrl, (entry) => {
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
        nextBuilding !== entry.lastIsBuilding ||
        nextJobName !== entry.jobName;

      if (!changed) {
        return undefined;
      }

      return {
        ...entry,
        lastStatus: nextStatus,
        lastCompletedBuildNumber: nextCompleted,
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

  /** Copies an environment's watched jobs to another environment id or scope; see EnvironmentRecordsCopy. */
  copyEnvironmentRecords(
    from: EnvironmentRecordsRef,
    to: EnvironmentRecordsRef
  ): Promise<EnvironmentRecordsCopy> {
    return this.copyForEnvironment(from, to);
  }

  removeEnvironmentRecords(ref: EnvironmentRecordsRef): Promise<void> {
    return this.removeWatchesForEnvironment(ref.scope, ref.environmentId);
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
    lastStatus: existing.lastStatus ?? incoming.lastStatus,
    lastCompletedBuildNumber:
      existing.lastCompletedBuildNumber ?? incoming.lastCompletedBuildNumber,
    lastIsBuilding: existing.lastIsBuilding ?? incoming.lastIsBuilding
  };
}
