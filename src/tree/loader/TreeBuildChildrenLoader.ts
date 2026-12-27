import * as vscode from "vscode";
import type { JenkinsArtifact, JenkinsBuild } from "../../jenkins/JenkinsClient";
import type { BuildListFetchOptions, JenkinsDataService } from "../../jenkins/JenkinsDataService";
import type { JenkinsEnvironmentRef } from "../../jenkins/JenkinsEnvironmentRef";
import type { PendingInputRefreshCoordinator } from "../../services/PendingInputRefreshCoordinator";
import { isBuildQueueId } from "../../shared/build/BuildCompletionEvidence";
import type { BuildTooltipOptions } from "../BuildTooltips";
import { ArtifactTreeItem, BuildTreeItem } from "../items/TreeBuildItems";
import type { JobTreeItem, PipelineTreeItem } from "../items/TreeJobItems";
import { WorkspaceRootTreeItem } from "../items/TreeWorkspaceItems";
import type { WorkbenchTreeElement } from "../items/WorkbenchTreeElement";
import { resolveTreeItemLabel } from "../TreeItemLabels";
import type { TreeJobScope } from "../TreeJobScope";
import type { TreeChildrenKeyBuilder } from "./TreeCacheKeys";
import type { TreeChildrenCacheManager } from "./TreeChildrenCacheManager";
import {
  buildArtifactChildrenKey,
  buildBuildArtifactsKey,
  buildBuildsChildrenKey,
  treeJobRequestUrl
} from "./TreeChildrenMapping";
import type { TreePlaceholderFactory } from "./TreePlaceholderFactory";

const HISTORY_ICON = new vscode.ThemeIcon("history");
/** The most builds a job lists in the tree; deeper builds open by number. */
export const MAX_TREE_BUILDS = 500;
/** Jobs whose extra build pages are remembered; the job paged least recently is dropped first. */
export const REQUESTED_BUILD_COUNTS_MAX_ENTRIES = 200;

/** Reveal can skip intermediate prefixes of the same list, up to the normal tree limit. */
export interface BuildPageRequest {
  shown: number;
  through: number;
}

export class TreeBuildChildrenLoader {
  // Keyed by builds-children key (per tree section). Refreshes keep these counts so an expanded
  // list does not shrink while it is being read.
  private readonly requestedBuildCounts = new Map<string, number>();

  // Only extend the actual cached rows, so any intervening invalidation or expiry
  // automatically discards the prefix. Never hold old rows alive for a future click.
  private readonly extending = new WeakSet<WorkbenchTreeElement[]>();

  /** `buildLimit` is both the first page of builds and the size of each further page. */
  constructor(
    private readonly dataService: JenkinsDataService,
    private readonly pendingInputCoordinator: PendingInputRefreshCoordinator,
    private readonly cacheManager: TreeChildrenCacheManager,
    private readonly buildChildrenKey: TreeChildrenKeyBuilder,
    private readonly buildLimit: number,
    private readonly getBuildTooltipOptions: () => BuildTooltipOptions,
    private readonly getBuildListFetchOptions: () => BuildListFetchOptions,
    private readonly placeholders: TreePlaceholderFactory
  ) {}

  async loadJobChildrenWithWorkspace(element: JobTreeItem): Promise<WorkbenchTreeElement[]> {
    const workspaceRoot = new WorkspaceRootTreeItem(
      element.environment,
      element.jobUrl,
      element.jobScope
    );
    const builds = await this.loadBuildChildren(element);
    // Builds are why people expand a job; the workspace browser is secondary.
    return [...builds, workspaceRoot];
  }

  /** Notification and deep-link builds can be newer than the cached list. Refresh only
   * that job, through the usual load token and tree-change notification path. */
  async refreshBuildList(job: JobTreeItem): Promise<void> {
    const key = this.buildBuildsChildrenKey(job.environment, job.jobUrl, job.jobScope);
    this.cacheManager.clearChildrenCache(key);
    await this.loadBuildChildren(job, true);
  }

  async loadBuildChildren(
    element: JobTreeItem | PipelineTreeItem,
    bypassCache = false
  ): Promise<WorkbenchTreeElement[]> {
    const key = this.buildBuildsChildrenKey(element.environment, element.jobUrl, element.jobScope);
    const cached = this.cacheManager.getCachedChildren<WorkbenchTreeElement[]>(key);
    const prefix = cached && this.extending.delete(cached) ? cached : undefined;
    if (prefix) this.cacheManager.clearChildrenCache(key);
    const items = await this.cacheManager.getOrLoadChildren(
      key,
      element,
      (isCurrent) =>
        this.loadBuildsForJob(
          element,
          resolveTreeItemLabel(element),
          bypassCache,
          prefix,
          isCurrent
        ),
      "Loading builds..."
    );
    // Section reloads (Activity refreshes, Pinned, folders) replace job items while the cached
    // list survives, so the "more builds" row is added per read for the element being expanded:
    // VS Code only refreshes a fired element it rendered. Loading and error placeholders hold
    // no builds and get no row; fewer builds than requested means the history is exhausted.
    const shown = items.filter((item) => item instanceof BuildTreeItem).length;
    if (shown === 0 || shown < this.getRequestedBuildCount(key)) {
      return items;
    }
    return [...items, this.createMoreBuildsItem(element, shown)];
  }

  /**
   * Lists the next page of builds for a job. Counts are per builds-children key, which
   * includes the presentation scope, so the Jobs folder, Pinned and Activity sections page
   * independently. Clears only that key's cached children, so the caller must notify the
   * rendered job element. Returns false once the cap is reached.
   */
  loadMoreBuilds(job: JobTreeItem | PipelineTreeItem, page?: BuildPageRequest): boolean {
    const key = this.buildBuildsChildrenKey(job.environment, job.jobUrl, job.jobScope);
    const current = this.getRequestedBuildCount(key);
    if (current >= MAX_TREE_BUILDS || (page && page.shown !== current)) {
      return false;
    }
    const next = page
      ? Math.ceil(page.through / this.buildLimit) * this.buildLimit
      : current + this.buildLimit;
    if (next <= current) return false;
    this.setRequestedBuildCount(key, Math.min(next, MAX_TREE_BUILDS));
    const cached = this.cacheManager.getCachedChildren<WorkbenchTreeElement[]>(key);
    if (cached?.length && cached.every((item) => item instanceof BuildTreeItem)) {
      this.extending.add(cached);
    } else {
      this.cacheManager.clearChildrenCache(key);
    }
    return true;
  }

  async loadArtifactsForBuild(
    build: BuildTreeItem,
    isCurrentLoad: () => boolean = () => true
  ): Promise<WorkbenchTreeElement[]> {
    try {
      const artifacts = await this.getArtifactsForBuild(
        build.environment,
        build.buildUrl,
        build.jobScope,
        isCurrentLoad
      );
      const items: ArtifactTreeItem[] = [];
      for (const artifact of artifacts) {
        const relativePath = artifact.relativePath ?? "";
        if (!relativePath) {
          continue;
        }
        const fileName = artifact.fileName?.trim();
        items.push(
          new ArtifactTreeItem(
            build.environment,
            build.buildUrl,
            build.buildNumber,
            relativePath,
            fileName || undefined,
            build.jobNameHint
          )
        );
      }

      if (items.length === 0) {
        return [
          this.placeholders.createEmptyPlaceholder(
            "No artifacts",
            "This build did not archive any artifacts."
          )
        ];
      }

      return items;
    } catch (error) {
      return [this.placeholders.createErrorPlaceholder("Unable to load artifacts.", error)];
    }
  }

  buildBuildsChildrenKey(
    environment: JenkinsEnvironmentRef,
    jobUrl: string,
    jobScope: TreeJobScope
  ): string {
    return buildBuildsChildrenKey(this.buildChildrenKey, environment, jobUrl, jobScope);
  }

  buildBuildArtifactsKey(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    jobScope: TreeJobScope
  ): string {
    return buildBuildArtifactsKey(this.buildChildrenKey, environment, buildUrl, jobScope);
  }

  buildArtifactChildrenKey(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    jobScope: TreeJobScope
  ): string {
    return buildArtifactChildrenKey(this.buildChildrenKey, environment, buildUrl, jobScope);
  }

  private getRequestedBuildCount(key: string): number {
    return this.requestedBuildCounts.get(key) ?? this.buildLimit;
  }

  /** Re-inserts `key` as most recently paged and evicts the least recently paged job past the cap. */
  private setRequestedBuildCount(key: string, count: number): void {
    this.requestedBuildCounts.delete(key);
    this.requestedBuildCounts.set(key, count);
    if (this.requestedBuildCounts.size <= REQUESTED_BUILD_COUNTS_MAX_ENTRIES) {
      return;
    }
    const oldestKey = this.requestedBuildCounts.keys().next().value;
    if (oldestKey !== undefined) {
      // Its cached list was fetched with the forgotten count, so it goes too.
      this.requestedBuildCounts.delete(oldestKey);
      this.cacheManager.clearChildrenCache(oldestKey);
    }
  }

  private createMoreBuildsItem(
    job: JobTreeItem | PipelineTreeItem,
    shown: number
  ): WorkbenchTreeElement {
    const capped = shown >= MAX_TREE_BUILDS;
    const label = capped
      ? `Showing the ${MAX_TREE_BUILDS} most recent builds`
      : `Load ${this.buildLimit} more builds`;
    const description = capped ? "Open Build by Number…" : `Showing ${shown}`;
    const command = capped
      ? { command: "jenkinsWorkbench.openBuildByNumber", title: "Open Build by Number" }
      : { command: "jenkinsWorkbench.loadMoreBuilds", title: "Load More Builds" };
    return this.placeholders.createEmptyPlaceholder(label, description, {
      icon: HISTORY_ICON,
      command: { ...command, arguments: [job] }
    });
  }

  private async loadBuildsForJob(
    job: JobTreeItem | PipelineTreeItem,
    jobNameHint: string | undefined,
    bypassCache: boolean,
    cachedPrefix: WorkbenchTreeElement[] | undefined,
    isCurrent: () => boolean
  ): Promise<WorkbenchTreeElement[]> {
    const { environment, jobUrl, jobScope } = job;
    const key = this.buildBuildsChildrenKey(environment, jobUrl, jobScope);
    const count = this.getRequestedBuildCount(key);
    try {
      const requestUrl = treeJobRequestUrl(environment, jobUrl);
      const options = { ...this.getBuildListFetchOptions(), includeDescription: true };
      let builds: JenkinsBuild[] | undefined;
      let prefix = cachedPrefix;
      const anchor = prefix?.at(-1);
      if (prefix && anchor instanceof BuildTreeItem && prefix.length < count) {
        // Check the boundary against live history. A new run or deletion can shift
        // offset ranges, in which case rebuild once from a consistent prefix.
        const offset = prefix.length - 1;
        const page = await this.dataService.getBuildsForJob(
          environment,
          requestUrl,
          count - offset,
          { ...options, offset, bypassCache: true }
        );
        if (!isCurrent()) return [];
        builds = buildsAfterAnchor(page, anchor);
      }
      if (!builds) {
        builds = await this.dataService.getBuildsForJob(environment, requestUrl, count, {
          ...options,
          // Use allBuilds beyond the first page and never cache overlapping prefixes.
          ...(count > this.buildLimit && { offset: 0, bypassCache: true }),
          ...(bypassCache && { bypassCache })
        });
        prefix = undefined;
      }
      if (!isCurrent()) return [];
      if (!prefix && builds.length === 0) {
        return [
          this.placeholders.createEmptyPlaceholder(
            "No builds found.",
            "This job has no build history yet."
          )
        ];
      }
      const runningBuildUrls = builds
        .filter((build) => build.building && build.url)
        .map((build) => build.url);
      const summariesByUrl =
        runningBuildUrls.length > 0
          ? await this.pendingInputCoordinator.getSummaries(environment, runningBuildUrls, {
              queueRefresh: true
            })
          : undefined;

      if (!isCurrent()) return [];
      const tooltipOptions = this.getBuildTooltipOptions();
      const rows = builds.map((build) => {
        const summary = summariesByUrl?.get(build.url);
        return new BuildTreeItem(
          environment,
          build,
          jobScope,
          tooltipOptions,
          jobNameHint,
          summary?.awaitingInput ?? false
        );
      });
      const result = prefix ? [...prefix, ...rows] : rows;
      if (tooltipOptions.includeParameters) this.bindBuildTooltips(result, key, requestUrl);
      return result;
    } catch (error) {
      return [this.placeholders.createErrorPlaceholder("Unable to load builds.", error)];
    }
  }

  private bindBuildTooltips(rows: WorkbenchTreeElement[], key: string, requestUrl: string) {
    const signal = this.cacheManager.beginBuildTooltips(key);
    for (const row of rows) {
      if (row instanceof BuildTreeItem) row.bindTooltipSource(requestUrl, signal);
    }
  }

  private async getArtifactsForBuild(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    jobScope: TreeJobScope,
    isCurrentLoad: () => boolean
  ): Promise<JenkinsArtifact[]> {
    const key = this.buildArtifactChildrenKey(environment, buildUrl, jobScope);
    const cached = this.cacheManager.getCachedArtifacts<JenkinsArtifact[]>(key);
    if (cached) {
      return cached;
    }
    const artifacts = await this.dataService.getBuildArtifacts(environment, buildUrl);
    if (isCurrentLoad()) {
      this.cacheManager.setCachedArtifacts(key, artifacts);
    }
    return artifacts;
  }
}

function buildsAfterAnchor(
  page: JenkinsBuild[],
  anchor: BuildTreeItem
): JenkinsBuild[] | undefined {
  const [first, ...remaining] = page;
  if (!first || first.url !== anchor.buildUrl || first.number !== anchor.buildNumber) {
    return undefined;
  }
  const queueId = isBuildQueueId(first.queueId) ? first.queueId : undefined;
  if (queueId !== anchor.queueId) return undefined;
  return remaining.every((build) => build.number < anchor.buildNumber) ? remaining : undefined;
}
