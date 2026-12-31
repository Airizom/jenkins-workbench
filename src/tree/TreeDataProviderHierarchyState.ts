import type { JenkinsEnvironmentRef } from "../jenkins/JenkinsEnvironmentRef";
import {
  ActivityFolderTreeItem,
  BuildQueueFolderTreeItem,
  InstanceTreeItem,
  WatchedJobsFolderTreeItem
} from "./items/TreeRootItems";
import type { WorkbenchTreeElement } from "./items/WorkbenchTreeElement";
import { buildTreeEnvironmentKey, deleteTreeEnvironmentKeys } from "./TreeEnvironmentKeys";

export class TreeDataProviderHierarchyState {
  private readonly parentMap = new WeakMap<
    WorkbenchTreeElement,
    WorkbenchTreeElement | undefined
  >();
  private readonly instanceItems = new Map<string, InstanceTreeItem>();
  private readonly queueFolderItems = new Map<string, BuildQueueFolderTreeItem>();
  private readonly watchedFolderItems = new Map<string, WatchedJobsFolderTreeItem>();
  private readonly activityFolderItems = new Map<string, ActivityFolderTreeItem>();

  getParent(element: WorkbenchTreeElement): WorkbenchTreeElement | undefined {
    return this.parentMap.get(element);
  }

  withParent(
    parent: WorkbenchTreeElement | undefined,
    children: WorkbenchTreeElement[],
    trackRenderedItems = true
  ): WorkbenchTreeElement[] {
    if (trackRenderedItems) {
      this.prepareRenderedItems(parent);
    }

    for (const child of children) {
      this.parentMap.set(child, parent);
      if (trackRenderedItems) {
        this.trackRenderedItem(child);
      }
    }

    return children;
  }

  private prepareRenderedItems(parent: WorkbenchTreeElement | undefined): void {
    if (parent !== undefined) {
      return;
    }
    this.clearEnvironment();
  }

  private trackRenderedItem(child: WorkbenchTreeElement): void {
    if (child instanceof InstanceTreeItem) {
      this.instanceItems.set(this.buildEnvironmentKey(child), child);
    }
    if (child instanceof BuildQueueFolderTreeItem) {
      this.queueFolderItems.set(this.buildEnvironmentKey(child.environment), child);
    }
    if (child instanceof WatchedJobsFolderTreeItem)
      this.watchedFolderItems.set(this.buildEnvironmentKey(child.environment), child);
    if (child instanceof ActivityFolderTreeItem) {
      this.activityFolderItems.set(this.buildEnvironmentKey(child.environment), child);
    }
  }

  notifyEnvironmentInstance(environment: JenkinsEnvironmentRef): InstanceTreeItem | undefined {
    const key = this.buildEnvironmentKey(environment);
    return this.instanceItems.get(key);
  }

  notifyQueueFolderInstance(
    environment: JenkinsEnvironmentRef
  ): BuildQueueFolderTreeItem | undefined {
    return this.queueFolderItems.get(this.buildEnvironmentKey(environment));
  }

  notifyActivityFolderInstance(
    environment: JenkinsEnvironmentRef
  ): ActivityFolderTreeItem | undefined {
    return this.activityFolderItems.get(this.buildEnvironmentKey(environment));
  }

  watchedFolders() {
    return this.watchedFolderItems.values();
  }

  clearEnvironment(environmentId?: string): void {
    if (environmentId) {
      for (const map of [
        this.instanceItems,
        this.queueFolderItems,
        this.activityFolderItems,
        this.watchedFolderItems
      ]) {
        deleteTreeEnvironmentKeys(map, environmentId);
      }
      return;
    }

    this.instanceItems.clear();
    this.queueFolderItems.clear();
    this.activityFolderItems.clear();
    this.watchedFolderItems.clear();
  }

  private buildEnvironmentKey(environment: JenkinsEnvironmentRef): string {
    return buildTreeEnvironmentKey(environment.scope, environment.environmentId);
  }
}
