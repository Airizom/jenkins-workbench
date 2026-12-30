import type { JenkinsEnvironmentRef } from "../../jenkins/JenkinsEnvironmentRef";
import type {
  ActivityDisplaySummary,
  ActivityGroupKind,
  ActivityJobViewModel,
  ActivityViewModel,
  TreeActivityOptions
} from "../ActivityTypes";
import type { ActivityCollector, ActivitySnapshot } from "../activity/ActivityCollector";
import { JobTreeItem } from "../items/TreeJobItems";
import { type ActivityFolderTreeItem, ActivityGroupTreeItem } from "../items/TreeRootItems";
import type { WorkbenchTreeElement } from "../items/WorkbenchTreeElement";
import { ROOT_TREE_JOB_SCOPE } from "../TreeJobScope";
import { TreeActivityCache } from "./TreeActivityCache";
import { buildScopedEnvironmentKey, type TreeChildrenKeyBuilder } from "./TreeCacheKeys";
import type { TreeChildrenCacheManager } from "./TreeChildrenCacheManager";
import type { JobUrlState, TreeJobUrlStateLoader } from "./TreeJobUrlStateLoader";
import type { TreePlaceholderFactory } from "./TreePlaceholderFactory";

interface ActivityLoad {
  current: () => boolean;
  changes: Map<string, boolean>;
  promise: Promise<WorkbenchTreeElement[]>;
}

export class TreeActivityChildrenLoader {
  private readonly loads = new Map<string, ActivityLoad>();
  private readonly activityCache: TreeActivityCache;
  private readonly refreshEnvironmentKeys = new Set<string>();

  constructor(
    private readonly collector: ActivityCollector,
    cacheManager: TreeChildrenCacheManager,
    private readonly jobUrlState: TreeJobUrlStateLoader,
    buildChildrenKey: TreeChildrenKeyBuilder,
    private activityOptions: TreeActivityOptions,
    private readonly placeholders: TreePlaceholderFactory,
    private readonly notifyActivity: (
      environment: JenkinsEnvironmentRef,
      summary: ActivityDisplaySummary
    ) => void
  ) {
    this.activityCache = new TreeActivityCache(cacheManager, buildChildrenKey);
  }

  getSummary(environment: JenkinsEnvironmentRef): ActivityDisplaySummary | undefined {
    return this.activityCache.getSummary(environment);
  }

  updateOptions(options: TreeActivityOptions): void {
    this.activityOptions = options;
  }

  async loadActivityGroups(
    folder: ActivityFolderTreeItem,
    isCurrentLoad: () => boolean = () => true
  ): Promise<WorkbenchTreeElement[]> {
    try {
      return await this.loadActivity(folder.environment, isCurrentLoad);
    } catch (error) {
      return this.activityErrorRows(error);
    }
  }

  async loadActivityGroup(
    groupItem: ActivityGroupTreeItem,
    isCurrentLoad: () => boolean = () => true
  ): Promise<WorkbenchTreeElement[]> {
    const cached = this.activityCache.getGroupChildren(groupItem.environment, groupItem.group);
    if (cached) {
      return cached;
    }

    try {
      await this.loadActivity(groupItem.environment, isCurrentLoad);
    } catch (error) {
      return isCurrentLoad() ? this.activityErrorRows(error) : [];
    }
    if (!isCurrentLoad()) {
      return [];
    }
    return (
      this.activityCache.getGroupChildren(groupItem.environment, groupItem.group) ?? [
        this.placeholders.createEmptyPlaceholder(
          "No matching jobs.",
          "This activity group is currently empty."
        )
      ]
    );
  }

  buildActivityRootChildrenKey(environment: JenkinsEnvironmentRef): string {
    return this.activityCache.buildActivityRootChildrenKey(environment);
  }

  buildActivityGroupChildrenKey(
    environment: JenkinsEnvironmentRef,
    group: ActivityGroupKind
  ): string {
    return this.activityCache.buildActivityGroupChildrenKey(environment, group);
  }

  clearActivityData(environment?: JenkinsEnvironmentRef): void {
    this.activityCache.clear(environment);
  }

  refreshActivityData(environment: JenkinsEnvironmentRef): void {
    this.refreshEnvironmentKeys.add(buildScopedEnvironmentKey(environment));
    this.clearActivityData(environment);
  }

  clearActivityDataForEnvironmentIdAcrossScopes(environmentId: string): void {
    this.activityCache.clearForEnvironmentIdAcrossScopes(environmentId);
  }

  isLoading(environment: JenkinsEnvironmentRef): boolean {
    return this.loads.get(buildScopedEnvironmentKey(environment))?.current() ?? false;
  }

  updateInputs(environment: JenkinsEnvironmentRef, changes: ReadonlyMap<string, boolean>): void {
    const pending = this.loads.get(buildScopedEnvironmentKey(environment));
    if (pending?.current()) {
      for (const [url, value] of changes) pending.changes.set(url, value);
      return;
    }
    const state = this.activityCache.getState(environment);
    if (!state || state.controllerUrl !== environment.url) return;
    const next = state.snapshot.updateInputs(changes);
    if (!next) return;
    this.activityCache.clear(environment);
    const updated = this.present(environment, state.snapshot, next, state.jobUrls);
    this.activityCache.setRootChildren(environment, updated);
    this.notifyActivity(environment, next.summary);
  }

  private activityErrorRows(error: unknown): WorkbenchTreeElement[] {
    return [this.placeholders.createErrorPlaceholder("Unable to load activity.", error)];
  }

  private async loadActivity(
    environment: JenkinsEnvironmentRef,
    isCurrentLoad: () => boolean
  ): Promise<WorkbenchTreeElement[]> {
    const key = buildScopedEnvironmentKey(environment);
    const pending = this.loads.get(key);
    if (pending?.current()) return pending.promise;
    const changes = new Map<string, boolean>();
    const promise = this.collectActivity(environment, isCurrentLoad, changes);
    this.loads.set(key, { current: isCurrentLoad, changes, promise });
    try {
      return await promise;
    } finally {
      if (this.loads.get(key)?.promise === promise) this.loads.delete(key);
    }
  }

  private async collectActivity(
    environment: JenkinsEnvironmentRef,
    isCurrent: () => boolean,
    changes: Map<string, boolean>
  ): Promise<WorkbenchTreeElement[]> {
    const snapshot = await this.collector.collect(environment, {
      activityOptions: this.activityOptions,
      bypassCache: this.refreshEnvironmentKeys.delete(buildScopedEnvironmentKey(environment)),
      isCurrent
    });
    if (!isCurrent()) return [];
    const state: JobUrlState = snapshot.groups.length
      ? await this.jobUrlState.getJobUrlState(environment)
      : [new Set(), new Set()];
    if (!isCurrent()) return [];
    const model = changes.size ? (snapshot.updateInputs(changes) ?? snapshot) : snapshot;
    const rows = this.present(environment, snapshot, model, state);
    this.notifyActivity(environment, model.summary);
    return rows;
  }

  private present(
    environment: JenkinsEnvironmentRef,
    snapshot: ActivitySnapshot,
    model: ActivityViewModel,
    state: JobUrlState
  ): WorkbenchTreeElement[] {
    const rows: WorkbenchTreeElement[] = [];
    for (const group of model.groups) {
      this.activityCache.setGroupChildren(
        environment,
        group.kind,
        this.mapEntriesToTreeItems(environment, group.items, state)
      );
      rows.push(
        new ActivityGroupTreeItem(environment, group.kind, group.displayedCount, group.isTruncated)
      );
    }
    if (model.summary.scanLimited) {
      rows.push(
        this.placeholders.createEmptyPlaceholder(
          "Partial activity scan",
          "The job or folder limit was reached. More activity may exist."
        )
      );
    } else if (!rows.length) {
      rows.push(
        this.placeholders.createEmptyPlaceholder(
          "No current activity.",
          "No running, failing, unstable, or input-blocked jobs were found."
        )
      );
    }
    this.activityCache.setSummary(environment, model.summary, {
      snapshot,
      jobUrls: state,
      controllerUrl: environment.url
    });
    return rows;
  }

  private mapEntriesToTreeItems(
    environment: JenkinsEnvironmentRef,
    entries: ActivityJobViewModel[],
    [watchedJobs, pinnedJobs]: JobUrlState
  ): WorkbenchTreeElement[] {
    return entries.map((entry) => {
      const isWatched = watchedJobs.has(entry.url);
      const isPinned = pinnedJobs.has(entry.url);
      return new JobTreeItem({
        presentation: entry.kind === "pipeline" ? "pipeline" : "job",
        variant: "activity",
        environment,
        label: entry.name,
        jobUrl: entry.url,
        jobScope: ROOT_TREE_JOB_SCOPE,
        color: entry.color,
        buildable: entry.buildable,
        isWatched,
        isPinned,
        group: entry.group,
        pathContext: entry.pathContext
      });
    });
  }
}
