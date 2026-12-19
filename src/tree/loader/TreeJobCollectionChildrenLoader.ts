import type { JenkinsDataService, JenkinsJobInfo } from "../../jenkins/JenkinsDataService";
import type { JenkinsEnvironmentRef } from "../../jenkins/JenkinsEnvironmentRef";
import { decodeJenkinsJobName } from "../../jenkins/JenkinsJobNames";
import type { EnvironmentSummaryStore } from "../EnvironmentSummaryStore";
import { JenkinsFolderTreeItem } from "../items/TreeJobItems";
import type { WorkbenchTreeElement } from "../items/WorkbenchTreeElement";
import type { JenkinsTreeFilter } from "../TreeFilter";
import type { TreeJobCollectionRequest } from "../TreeJobScope";
import type { TreeChildrenKeyBuilder } from "./TreeCacheKeys";
import type { TreeChildrenCacheManager } from "./TreeChildrenCacheManager";
import {
  buildJobCollectionChildrenKey,
  getJobCollectionElement,
  getJobCollectionLoadingLabel,
  getJobCollectionRequest,
  mapFilteredJobsToTreeItems,
  toJenkinsJobCollectionRequest,
  treeJobRequestUrl
} from "./TreeChildrenMapping";
import type { TreeJobUrlStateLoader } from "./TreeJobUrlStateLoader";
import type { TreePlaceholderFactory } from "./TreePlaceholderFactory";

export class TreeJobCollectionChildrenLoader {
  constructor(
    private readonly dataService: JenkinsDataService,
    private readonly treeFilter: JenkinsTreeFilter,
    private readonly environmentSummaryStore: EnvironmentSummaryStore,
    private readonly cacheManager: TreeChildrenCacheManager,
    private readonly jobUrlState: TreeJobUrlStateLoader,
    private readonly buildChildrenKey: TreeChildrenKeyBuilder,
    private readonly placeholders: TreePlaceholderFactory
  ) {}

  async getJobCollectionChildren(element: WorkbenchTreeElement): Promise<WorkbenchTreeElement[]> {
    const jobCollectionElement = getJobCollectionElement(element);
    if (!jobCollectionElement) {
      return [];
    }

    const request = getJobCollectionRequest(jobCollectionElement);
    const parentFolder =
      jobCollectionElement instanceof JenkinsFolderTreeItem ? jobCollectionElement : undefined;
    return await this.cacheManager.getOrLoadChildren(
      this.buildJobCollectionChildrenKey(jobCollectionElement.environment, request),
      jobCollectionElement,
      (isCurrentLoad) =>
        this.loadJobsForCollection(jobCollectionElement.environment, request, isCurrentLoad, {
          parentFolder
        }),
      getJobCollectionLoadingLabel(request)
    );
  }

  invalidateJobCollectionChildren(element: WorkbenchTreeElement): void {
    const jobCollectionElement = getJobCollectionElement(element);
    if (!jobCollectionElement) {
      return;
    }

    this.cacheManager.clearChildrenCache(
      this.buildJobCollectionChildrenKey(
        jobCollectionElement.environment,
        getJobCollectionRequest(jobCollectionElement)
      )
    );
  }

  private async loadJobsForCollection(
    environment: JenkinsEnvironmentRef,
    request: TreeJobCollectionRequest,
    isCurrentLoad: () => boolean,
    options?: {
      parentFolder?: JenkinsFolderTreeItem;
    }
  ): Promise<WorkbenchTreeElement[]> {
    try {
      const jobs = await this.dataService.getJobCollection(
        environment,
        toJenkinsJobCollectionRequest(
          request.folderUrl
            ? { ...request, folderUrl: treeJobRequestUrl(environment, request.folderUrl) }
            : request
        )
      );
      if (!request.folderUrl && request.scope.kind === "root" && isCurrentLoad()) {
        this.environmentSummaryStore.updateFromJobs(environment, jobs);
      }
      return await this.mapJobsToTreeItems(environment, jobs, {
        parentFolder: options?.parentFolder,
        parentFolderUrl: request.folderUrl,
        jobScope: request.scope
      });
    } catch (error) {
      return [this.placeholders.createErrorPlaceholder("Unable to load jobs.", error)];
    }
  }

  private async mapJobsToTreeItems(
    environment: JenkinsEnvironmentRef,
    jobs: JenkinsJobInfo[],
    options?: {
      parentFolder?: JenkinsFolderTreeItem;
      parentFolderUrl?: string;
      jobScope?: TreeJobCollectionRequest["scope"];
    }
  ): Promise<WorkbenchTreeElement[]> {
    const parentFolderKind = options?.parentFolder?.folderKind;
    if (jobs.length === 0) {
      return [
        this.placeholders.createEmptyPlaceholder(
          "No jobs, folders, or pipelines found.",
          "This location is empty."
        )
      ];
    }

    const filteredJobs = this.treeFilter.filterJobs(environment, jobs, {
      parentFolderKind,
      parentFolderUrl: options?.parentFolderUrl
    });
    if (filteredJobs.length === 0) {
      return [this.createNoMatchesPlaceholder(options?.parentFolder)];
    }

    const [watchedJobs, pinnedJobs] = await this.jobUrlState.getJobUrlState(environment);
    return mapFilteredJobsToTreeItems(
      environment,
      parentFolderKind === "multibranch"
        ? filteredJobs.map((job) => ({ ...job, name: decodeJenkinsJobName(job.name) }))
        : filteredJobs,
      this.treeFilter,
      options?.jobScope,
      watchedJobs,
      pinnedJobs
    );
  }

  // The job filter wins because it hides more; clearing the branch filter alone would still
  // leave the folder empty.
  private createNoMatchesPlaceholder(parentFolder?: JenkinsFolderTreeItem): WorkbenchTreeElement {
    if (
      this.treeFilter.getJobFilterMode() !== "all" ||
      parentFolder?.folderKind !== "multibranch"
    ) {
      return this.placeholders.createEmptyPlaceholder(
        "No jobs match the current filter.",
        "Click to show all jobs.",
        { command: { command: "jenkinsWorkbench.filterJobsAll", title: "Show All Jobs" } }
      );
    }
    return this.placeholders.createEmptyPlaceholder(
      "No branches match the branch filter.",
      "Click to clear the branch filter.",
      {
        command: {
          command: "jenkinsWorkbench.clearBranchFilter",
          title: "Clear Branch Filter",
          arguments: [parentFolder]
        }
      }
    );
  }

  private buildJobCollectionChildrenKey(
    environment: JenkinsEnvironmentRef,
    request: TreeJobCollectionRequest
  ): string {
    return buildJobCollectionChildrenKey(this.buildChildrenKey, environment, request);
  }
}
