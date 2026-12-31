import type * as vscode from "vscode";
import { rebaseEnvironmentUrl } from "../jenkins/urls";
import {
  type EnvironmentRecordsCopy,
  type EnvironmentRecordsRef,
  isSameEnvironmentRecordsRef,
  NO_RECORDS_COPIED
} from "./EnvironmentRecordCopy";
import type { EnvironmentRecordStore } from "./EnvironmentRecordParticipant";
import type { EnvironmentScope } from "./JenkinsEnvironmentStore";
import { createSerialTaskQueue } from "./SerialTaskQueue";
import { getScopedMemento } from "./StorageScope";

export interface ScopedJobStoreEntry {
  environmentId: string;
  jobUrl: string;
  jobName?: string;
  jobKind?: "job" | "pipeline";
}

export function mergeScopedJobEntryMetadata<TEntry extends ScopedJobStoreEntry>(
  existing: TEntry,
  incoming: TEntry
): TEntry {
  return {
    ...existing,
    jobName: incoming.jobName ?? existing.jobName,
    jobKind: incoming.jobKind ?? existing.jobKind
  };
}

function collectJobUrls(
  entries: readonly ScopedJobStoreEntry[],
  environmentId: string
): Set<string> {
  const urls = new Set<string>();
  for (const entry of entries) {
    if (entry.environmentId === environmentId) urls.add(entry.jobUrl);
  }
  return urls;
}

export abstract class JenkinsScopedJobStore<TEntry extends ScopedJobStoreEntry>
  implements EnvironmentRecordStore
{
  private readonly mutationQueue = createSerialTaskQueue();

  protected constructor(
    protected readonly context: vscode.ExtensionContext,
    private readonly storageKey: string
  ) {}

  copyEnvironmentRecords(
    from: EnvironmentRecordsRef,
    to: EnvironmentRecordsRef
  ): Promise<EnvironmentRecordsCopy> {
    return this.copyForEnvironment(from, to);
  }

  removeEnvironmentRecords(ref: EnvironmentRecordsRef): Promise<void> {
    return this.removeForEnvironment(ref.scope, ref.environmentId);
  }

  protected async listWithScope<TPublic extends TEntry & { scope: EnvironmentScope }>(
    toScoped: (scope: EnvironmentScope, entry: TEntry) => TPublic
  ): Promise<TPublic[]> {
    const workspace = this.readEntries("workspace");
    const global = this.readEntries("global");
    return [
      ...workspace.map((entry) => toScoped("workspace", entry)),
      ...global.map((entry) => toScoped("global", entry))
    ];
  }

  protected async getJobUrls(scope: EnvironmentScope, environmentId: string): Promise<Set<string>> {
    return collectJobUrls(this.readEntries(scope), environmentId);
  }

  protected async isTracked(
    scope: EnvironmentScope,
    environmentId: string,
    jobUrl: string
  ): Promise<boolean> {
    const entries = this.readEntries(scope);
    return entries.some((entry) => this.isSameJob(entry, { environmentId, jobUrl }));
  }

  protected addOrUpdate(
    scope: EnvironmentScope,
    entry: TEntry,
    merge: (existing: TEntry, incoming: TEntry) => TEntry,
    assertCurrent?: () => void
  ): Promise<void> {
    return this.mutationQueue(async () => {
      assertCurrent?.();
      const entries = this.readEntries(scope);
      const index = entries.findIndex((item) => this.isSameJob(item, entry));

      if (index >= 0) {
        const existing = entries[index];
        entries[index] = merge(existing, entry);
      } else {
        entries.push(entry);
      }

      await this.writeEntries(scope, entries);
    });
  }

  protected updateJob(
    scope: EnvironmentScope,
    environmentId: string,
    jobUrl: string,
    update: (entry: TEntry) => TEntry | undefined
  ): Promise<boolean> {
    return this.mutationQueue(async () => {
      const entries = this.readEntries(scope);
      let changed = false;
      const next: TEntry[] = [];

      for (const entry of entries) {
        if (!this.isSameJob(entry, { environmentId, jobUrl })) {
          next.push(entry);
          continue;
        }

        const updated = update(entry);
        if (!updated) {
          next.push(entry);
          continue;
        }

        changed = true;
        next.push(updated);
      }

      if (!changed) {
        return false;
      }

      await this.writeEntries(scope, next);
      return true;
    });
  }

  protected remove(
    scope: EnvironmentScope,
    environmentId: string,
    jobUrl: string,
    assertCurrent?: () => void
  ): Promise<boolean> {
    return this.mutationQueue(async () => {
      assertCurrent?.();
      const removed = await this.removeMatchingEntries(scope, (entry) =>
        this.isSameJob(entry, { environmentId, jobUrl })
      );
      return removed > 0;
    });
  }

  protected async removeJobs(
    scope: EnvironmentScope,
    environmentId: string,
    jobUrls: ReadonlySet<string>
  ): Promise<number> {
    if (jobUrls.size === 0) {
      return 0;
    }

    return this.mutationQueue(() =>
      this.removeMatchingEntries(scope, (entry) => {
        if (this.usesExactJobUrls) {
          return entry.environmentId === environmentId && jobUrls.has(entry.jobUrl);
        }
        for (const jobUrl of jobUrls) {
          if (this.isSameJob(entry, { environmentId, jobUrl })) return true;
        }
        return false;
      })
    );
  }

  protected removeForEnvironment(scope: EnvironmentScope, environmentId: string): Promise<void> {
    return this.mutationQueue(async () => {
      await this.removeMatchingEntries(scope, (entry) => entry.environmentId === environmentId);
    });
  }

  protected updateUrl(
    scope: EnvironmentScope,
    environmentId: string,
    oldJobUrl: string,
    newJobUrl: string,
    newJobName: string | undefined,
    merge: (existing: TEntry, incoming: TEntry) => TEntry
  ): Promise<boolean> {
    return this.mutationQueue(async () => {
      const entries = this.readEntries(scope);
      const sourceEntries = entries.filter((entry) =>
        this.isSameJob(entry, { environmentId, jobUrl: oldJobUrl })
      );

      if (sourceEntries.length === 0) {
        return false;
      }

      const incomingEntries = sourceEntries.map((entry) => ({
        ...entry,
        jobUrl: newJobUrl,
        jobName: newJobName ?? entry.jobName
      }));
      const targetEntry =
        oldJobUrl === newJobUrl
          ? undefined
          : entries.find((entry) => this.isSameJob(entry, { environmentId, jobUrl: newJobUrl }));
      const mergedEntry = incomingEntries.reduce(
        (merged, incoming) => merge(merged, incoming),
        targetEntry ?? incomingEntries[0]
      );
      const shouldWriteAtTarget = Boolean(targetEntry);
      let wroteMergedEntry = false;
      const next: TEntry[] = [];

      for (const entry of entries) {
        if (this.isSameJob(entry, { environmentId, jobUrl: oldJobUrl })) {
          if (!shouldWriteAtTarget && !wroteMergedEntry) {
            next.push(mergedEntry);
            wroteMergedEntry = true;
          }
          continue;
        }

        if (this.isSameJob(entry, { environmentId, jobUrl: newJobUrl })) {
          if (shouldWriteAtTarget && !wroteMergedEntry) {
            next.push(mergedEntry);
            wroteMergedEntry = true;
          }
          continue;
        }

        next.push(entry);
      }

      await this.writeEntries(scope, next);
      return true;
    });
  }

  /**
   * Moves an environment's entries from any of `oldBases` onto `newBase` after its URL was
   * edited. Entries landing on an already-tracked URL merge into it, as in updateUrl.
   */
  protected rebaseForEnvironment(
    scope: EnvironmentScope,
    environmentId: string,
    oldBases: readonly string[],
    newBase: string,
    merge: (existing: TEntry, incoming: TEntry) => TEntry
  ): Promise<number> {
    return this.mutationQueue(async () => {
      const entries = this.readEntries(scope);
      const movedIndexes = new Set<number>();
      const rebased = entries.map((entry, index) => {
        const jobUrl =
          entry.environmentId === environmentId
            ? rebaseEnvironmentUrl(entry.jobUrl, oldBases, newBase)
            : undefined;
        if (!jobUrl) {
          return entry;
        }
        movedIndexes.add(index);
        return { ...entry, jobUrl };
      });
      if (movedIndexes.size === 0) {
        return 0;
      }

      // Entries already at the new URL merge first (as `existing`) and keep their position.
      const indexes = rebased.map((_entry, index) => index);
      const mergeOrder = [
        ...indexes.filter((index) => !movedIndexes.has(index)),
        ...indexes.filter((index) => movedIndexes.has(index))
      ];
      const groups = new Map<string, { index: number; entry: TEntry }>();
      for (const index of mergeOrder) {
        const entry = rebased[index];
        if (entry.environmentId !== environmentId) {
          continue;
        }
        const group = groups.get(entry.jobUrl);
        if (group) {
          group.entry = merge(group.entry, entry);
        } else {
          groups.set(entry.jobUrl, { index, entry });
        }
      }

      const next = rebased.flatMap((entry, index) => {
        if (entry.environmentId !== environmentId) {
          return [entry];
        }
        const group = groups.get(entry.jobUrl);
        return group?.index === index ? [group.entry] : [];
      });
      await this.writeEntries(scope, next);
      return movedIndexes.size;
    });
  }

  /** See `EnvironmentRecordsCopy` for the contract. */
  protected copyForEnvironment(
    from: EnvironmentRecordsRef,
    to: EnvironmentRecordsRef
  ): Promise<EnvironmentRecordsCopy> {
    if (isSameEnvironmentRecordsRef(from, to)) {
      return Promise.resolve(NO_RECORDS_COPIED);
    }
    return this.mutationQueue(async () => {
      const targetEntries = this.readEntries(to.scope);
      const targetUrls = this.usesExactJobUrls
        ? collectJobUrls(targetEntries, to.environmentId)
        : undefined;
      const copied: TEntry[] = [];
      for (const entry of this.readEntries(from.scope)) {
        if (entry.environmentId !== from.environmentId) continue;
        const copy = { ...entry, environmentId: to.environmentId };
        if (targetUrls) {
          if (targetUrls.has(entry.jobUrl)) continue;
          targetUrls.add(entry.jobUrl);
        } else if (
          targetEntries.some((existing) => this.isSameJob(existing, copy)) ||
          copied.some((existing) => this.isSameJob(existing, copy))
        ) {
          continue;
        }
        copied.push(copy);
      }
      if (copied.length === 0) {
        return NO_RECORDS_COPIED;
      }
      await this.writeEntries(to.scope, [...targetEntries, ...copied]);
      const jobUrls = new Set(copied.map((entry) => entry.jobUrl));
      return {
        copied: copied.length,
        undo: async () => {
          await this.removeJobs(to.scope, to.environmentId, jobUrls);
        }
      };
    });
  }

  // An overridden comparator may consider different URL strings equivalent.
  private get usesExactJobUrls(): boolean {
    return this.isSameJob === JenkinsScopedJobStore.prototype.isSameJob;
  }

  protected isSameJob(entry: TEntry, other: { environmentId: string; jobUrl: string }): boolean {
    return entry.environmentId === other.environmentId && entry.jobUrl === other.jobUrl;
  }

  private async removeMatchingEntries(
    scope: EnvironmentScope,
    shouldRemove: (entry: TEntry) => boolean
  ): Promise<number> {
    const entries = this.readEntries(scope);
    const next = entries.filter((entry) => !shouldRemove(entry));
    const removed = entries.length - next.length;
    if (removed > 0) {
      await this.writeEntries(scope, next);
    }
    return removed;
  }

  protected readEntries(scope: EnvironmentScope): TEntry[] {
    const memento = getScopedMemento(this.context, scope);
    const stored = memento.get<TEntry[]>(this.storageKey);
    // Copy so mutations never touch the memento's cached instance before update resolves.
    return Array.isArray(stored) ? [...stored] : [];
  }

  private async writeEntries(scope: EnvironmentScope, entries: TEntry[]): Promise<void> {
    const memento = getScopedMemento(this.context, scope);
    await memento.update(this.storageKey, entries);
  }
}
