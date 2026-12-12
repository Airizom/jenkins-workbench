import type * as vscode from "vscode";
import type { JobSearchEntry } from "../jenkins/JenkinsDataService";
import type { JenkinsEnvironmentRef } from "../jenkins/JenkinsEnvironmentRef";
import { resolveBuildMutationTarget, resolveExactJobUrlForEnvironment } from "../jenkins/urls";
import { sameController } from "../services/buildFollow/BuildFollowRegistry";
import { type BuildActionGuard, matchesSelectedRun } from "../shared/build/BuildCompletionEvidence";
import { BuildTreeItem } from "./items/TreeBuildItems";
import { JenkinsFolderTreeItem, JobTreeItem } from "./items/TreeJobItems";
import { PlaceholderTreeItem } from "./items/TreePlaceholderItem";
import { InstanceTreeItem, JobsFolderTreeItem } from "./items/TreeRootItems";
import type { WorkbenchTreeElement } from "./items/WorkbenchTreeElement";
import { type BuildPageRequest, MAX_TREE_BUILDS } from "./loader/TreeBuildChildrenLoader";
import { retryOnTreeChange } from "./TreeChangeRetry";
import { isLoadingPlaceholder } from "./TreeDataProviderUtils";
import type { TreeBuildResolution, TreeBuildRevealTarget } from "./TreeNavigator";

type GetChildrenInternal = (element?: WorkbenchTreeElement) => Promise<WorkbenchTreeElement[]>;

export class JenkinsTreeRevealResolver {
  constructor(
    private readonly getChildrenInternal: GetChildrenInternal,
    private readonly onDidChangeTreeData: vscode.Event<WorkbenchTreeElement | undefined>
  ) {}

  async resolveJobElement(
    environment: JenkinsEnvironmentRef,
    entry: JobSearchEntry,
    active: () => boolean = () => true
  ): Promise<JobTreeItem | undefined> {
    const instanceItems = await this.getLoadedChildren(undefined, active);
    const instance = instanceItems.find(
      (item): item is InstanceTreeItem =>
        item instanceof InstanceTreeItem && sameController(item, environment)
    );
    if (!instance) {
      return undefined;
    }

    const instanceChildren = await this.getLoadedChildren(instance, active);
    const jobsFolder = instanceChildren.find(
      (item): item is JobsFolderTreeItem => item instanceof JobsFolderTreeItem
    );
    if (!jobsFolder) {
      return undefined;
    }

    let currentParent: WorkbenchTreeElement = jobsFolder;
    const path = entry.path;
    if (path.length === 0) {
      return undefined;
    }

    for (let index = 0; index < path.length; index += 1) {
      const segment = path[index];
      const isLast = index === path.length - 1;
      const children = await this.getLoadedChildren(currentParent, active);
      // The cache key contains scope and id. A controller URL edit can leave old
      // rows with the same key until invalidation finishes. Never treat such URLs
      // as proxy aliases of the newly configured controller.
      const matches = (owner: JenkinsEnvironmentRef, url: string) =>
        (url === segment.url ||
          resolveExactJobUrlForEnvironment(environment.url, url, "comparison") === segment.url) &&
        sameController(owner, environment);
      if (isLast) {
        // Children come from the regular (cached, filtered) loading path, so a job hidden
        // by an active job/branch filter resolves to undefined and callers fall back.
        return children.find(
          (item): item is JobTreeItem =>
            item instanceof JobTreeItem && matches(item.environment, item.jobUrl)
        );
      }

      const folderItem = children.find(
        (item): item is JenkinsFolderTreeItem =>
          item instanceof JenkinsFolderTreeItem && matches(item.environment, item.folderUrl)
      );
      if (!folderItem) {
        return undefined;
      }
      currentParent = folderItem;
    }
    return undefined;
  }

  async resolveBuildElement(
    job: JobTreeItem,
    target: TreeBuildRevealTarget,
    active: BuildActionGuard,
    loadMore: (page: BuildPageRequest) => boolean,
    refresh?: () => Promise<void>
  ): Promise<TreeBuildResolution> {
    const base = job.environment.url;
    const expected = runIdentity(base, target, "configured");
    if (!expected) return "missing-build";
    let lastCount = 0;
    let refreshed = false;
    while (active()) {
      const children = await this.getLoadedChildren(job, active);
      const rows = children.filter((item): item is BuildTreeItem => item instanceof BuildTreeItem);
      // Even cold Jobs children can come from a list cached by Pinned or
      // Activity. Bypass that cache once for a demonstrably stale page.
      const stale = isStaleBuildPage(children, rows, target, active.evidence?.isBuilding);
      if (refresh && !refreshed && active() && stale) {
        refreshed = true;
        await refresh();
        continue;
      }
      const match = rows.find(
        (row) =>
          row.buildNumber === target.buildNumber &&
          sameController(row.environment, job.environment) &&
          matchesSelectedRun(target, {
            number: row.buildNumber,
            queueId: row.queueId,
            building: row.isBuilding,
            result: row.result
          }) &&
          runIdentity(base, row, "reported") === expected
      );
      if (match) return match;
      if (!active() || rows.length <= lastCount) break;
      const page = nextBuildPage(rows, target.buildNumber);
      if (page === "history-limit") return page;
      if (!page || !loadMore(page)) break;
      lastCount = rows.length;
    }
    return "missing-build";
  }

  // Loads children through the provider's normal caching path so that the subsequent
  // treeView.reveal resolves the same cached instances. Cold caches return a loading
  // placeholder immediately; wait for the tree change fired when the load lands and
  // re-read. Retry slow Jenkins folders, but stop after a bounded number of waits
  // so a stale loading placeholder cannot leave reveal pending forever.
  private async getLoadedChildren(
    element: WorkbenchTreeElement | undefined,
    active: () => boolean
  ): Promise<WorkbenchTreeElement[]> {
    const children = await retryOnTreeChange({
      operation: async () => (active() ? this.getChildrenInternal(element) : []),
      onDidChangeTreeData: this.onDidChangeTreeData,
      shouldRetry: (result) => active() && result.some(isLoadingPlaceholder),
      getPendingElement: () => element,
      retryAfterTimeout: true
    });
    return !active() || children.some(isLoadingPlaceholder) ? [] : children;
  }
}

function runIdentity(base: string, run: TreeBuildRevealTarget, source: "configured" | "reported") {
  return resolveBuildMutationTarget(base, run.buildUrl, run.buildNumber, source)?.identity;
}

function isStaleBuildPage(
  children: WorkbenchTreeElement[],
  rows: BuildTreeItem[],
  target: TreeBuildRevealTarget,
  isBuilding: boolean | undefined
) {
  const { buildNumber, completion } = target;
  const completed = !!completion || isBuilding === false;
  return rows.length === 0
    ? children.some((child) => child instanceof PlaceholderTreeItem && child.kind === "empty")
    : rows.every((row) => row.buildNumber < buildNumber) ||
        (completed && rows.some((row) => row.buildNumber === buildNumber && row.isBuilding));
}

function nextBuildPage(
  rows: BuildTreeItem[],
  buildNumber: number
): BuildPageRequest | "history-limit" | undefined {
  const numbers = rows.map((row) => row.buildNumber);
  if (Math.min(...numbers) <= buildNumber) return undefined;
  if (rows.length >= MAX_TREE_BUILDS) return "history-limit";
  // Jenkins lists newest first. Gaps can only reduce the number of rows needed.
  // Jump directly to the containing page, retrying only if newer runs arrived.
  const through = Math.max(...numbers) - buildNumber + 1;
  return Number.isSafeInteger(through) ? { shown: rows.length, through } : undefined;
}
