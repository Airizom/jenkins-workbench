import type * as vscode from "vscode";
import type { EnvironmentScope } from "./JenkinsEnvironmentStore";
import {
  JenkinsScopedJobStore,
  mergeScopedJobEntryMetadata,
  type ScopedJobStoreEntry
} from "./ScopedJobStore";

export interface PinnedJobEntry extends ScopedJobStoreEntry {
  scope: EnvironmentScope;
}

export const PINNED_JOBS_KEY = "jenkinsWorkbench.pinnedJobs";

export class JenkinsPinStore extends JenkinsScopedJobStore<ScopedJobStoreEntry> {
  constructor(context: vscode.ExtensionContext) {
    super(context, PINNED_JOBS_KEY);
  }

  async listPinnedJobs(): Promise<PinnedJobEntry[]> {
    return this.listWithScope((scope, entry) => ({ ...entry, scope }));
  }

  async listPinnedJobsForEnvironment(
    scope: EnvironmentScope,
    environmentId: string
  ): Promise<ScopedJobStoreEntry[]> {
    const entries = await this.listPinnedJobs();
    return entries.filter(
      (entry) => entry.scope === scope && entry.environmentId === environmentId
    );
  }

  async isPinned(scope: EnvironmentScope, environmentId: string, jobUrl: string): Promise<boolean> {
    return this.isTracked(scope, environmentId, jobUrl);
  }

  async addPin(
    scope: EnvironmentScope,
    entry: ScopedJobStoreEntry,
    assertCurrent?: () => void
  ): Promise<void> {
    await this.addOrUpdate(scope, entry, mergeScopedJobEntryMetadata, assertCurrent);
  }

  async removePin(
    scope: EnvironmentScope,
    environmentId: string,
    jobUrl: string,
    assertCurrent?: () => void
  ): Promise<boolean> {
    return this.remove(scope, environmentId, jobUrl, assertCurrent);
  }

  async updatePinUrl(
    scope: EnvironmentScope,
    environmentId: string,
    oldJobUrl: string,
    newJobUrl: string,
    newJobName?: string
  ): Promise<boolean> {
    return this.updateUrl(
      scope,
      environmentId,
      oldJobUrl,
      newJobUrl,
      newJobName,
      mergeScopedJobEntryMetadata
    );
  }

  async rebasePinUrls(
    scope: EnvironmentScope,
    environmentId: string,
    oldBases: readonly string[],
    newBase: string
  ): Promise<number> {
    return this.rebaseForEnvironment(
      scope,
      environmentId,
      oldBases,
      newBase,
      mergeScopedJobEntryMetadata
    );
  }
}
