import type { JenkinsEnvironmentRef } from "../../jenkins/JenkinsEnvironmentRef";
import {
  ACTIVITY_GROUP_ORDER,
  type ActivityDisplaySummary,
  type ActivityGroupKind
} from "../ActivityTypes";
import type { ActivitySnapshot } from "../activity/ActivityCollector";
import type { WorkbenchTreeElement } from "../items/WorkbenchTreeElement";
import { deleteTreeEnvironmentKeys } from "../TreeEnvironmentKeys";
import {
  buildScopedEnvironmentKey,
  isEnvironmentScopedChildKey,
  type TreeChildrenKeyBuilder
} from "./TreeCacheKeys";
import type { TreeChildrenCacheManager } from "./TreeChildrenCacheManager";
import type { JobUrlState } from "./TreeJobUrlStateLoader";

interface ActivityState {
  snapshot: ActivitySnapshot;
  jobUrls: JobUrlState;
  controllerUrl: string;
}

export class TreeActivityCache {
  private readonly summaries = new Map<
    string,
    { summary: ActivityDisplaySummary; state?: ActivityState }
  >();
  private readonly childKeys = new Set<string>();

  constructor(
    private readonly cacheManager: TreeChildrenCacheManager,
    private readonly buildChildrenKey: TreeChildrenKeyBuilder
  ) {}

  getSummary(environment: JenkinsEnvironmentRef): ActivityDisplaySummary | undefined {
    return this.summaries.get(buildScopedEnvironmentKey(environment))?.summary;
  }

  setSummary(
    environment: JenkinsEnvironmentRef,
    summary: ActivityDisplaySummary,
    state?: ActivityState
  ): void {
    this.summaries.set(buildScopedEnvironmentKey(environment), { summary, state });
  }

  getState(environment: JenkinsEnvironmentRef): ActivityState | undefined {
    return this.summaries.get(buildScopedEnvironmentKey(environment))?.state;
  }

  setRootChildren(environment: JenkinsEnvironmentRef, children: WorkbenchTreeElement[]): void {
    this.cacheManager.setChildren(this.buildActivityRootChildrenKey(environment), children);
  }

  getGroupChildren(
    environment: JenkinsEnvironmentRef,
    group: ActivityGroupKind
  ): WorkbenchTreeElement[] | undefined {
    return this.cacheManager.getCachedChildren<WorkbenchTreeElement[]>(
      this.buildActivityGroupChildrenKey(environment, group)
    );
  }

  setGroupChildren(
    environment: JenkinsEnvironmentRef,
    group: ActivityGroupKind,
    children: WorkbenchTreeElement[]
  ): void {
    this.cacheManager.setChildren(this.buildActivityGroupChildrenKey(environment, group), children);
  }

  buildActivityRootChildrenKey(environment: JenkinsEnvironmentRef): string {
    return this.trackChildKey(this.buildChildrenKey("activity-root", environment));
  }

  buildActivityGroupChildrenKey(
    environment: JenkinsEnvironmentRef,
    group: ActivityGroupKind
  ): string {
    return this.trackChildKey(this.buildChildrenKey("activity-group", environment, group));
  }

  clear(environment?: JenkinsEnvironmentRef): void {
    if (!environment) {
      this.summaries.clear();
      for (const key of this.childKeys) {
        this.cacheManager.clearChildrenCache(key);
      }
      this.childKeys.clear();
      return;
    }

    this.summaries.delete(buildScopedEnvironmentKey(environment));
    this.clearChildKey(this.buildActivityRootChildrenKey(environment));
    for (const group of ACTIVITY_GROUP_ORDER) {
      this.clearChildKey(this.buildActivityGroupChildrenKey(environment, group));
    }
  }

  // Used by legacy refresh paths that only carry an environment id, not a scope.
  clearForEnvironmentIdAcrossScopes(environmentId: string): void {
    deleteTreeEnvironmentKeys(this.summaries, environmentId);
    for (const key of this.childKeys) {
      if (isEnvironmentScopedChildKey(key, environmentId)) {
        this.clearChildKey(key);
      }
    }
  }

  private trackChildKey(key: string): string {
    this.childKeys.add(key);
    return key;
  }

  private clearChildKey(key: string): void {
    this.cacheManager.clearChildrenCache(key);
    this.childKeys.delete(key);
  }
}
