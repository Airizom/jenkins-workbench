import type { JenkinsDataService } from "../../jenkins/JenkinsDataService";
import type { JenkinsEnvironmentRef } from "../../jenkins/JenkinsEnvironmentRef";
import { decodeJenkinsJobName } from "../../jenkins/JenkinsJobNames";
import { comparisonJobIdentity, parseJobUrl } from "../../jenkins/urls";
import { runWithConcurrency } from "../../shared/concurrency";
import type { JenkinsWatchStore, WatchedJobEntry } from "../../storage/JenkinsWatchStore";
import type { JenkinsStatusPoller } from "../../watch/JenkinsStatusPoller";
import { JobTreeItem } from "../items/TreeJobItems";
import type { WorkbenchTreeElement } from "../items/WorkbenchTreeElement";
import type { JenkinsTreeFilter } from "../TreeFilter";
import { ROOT_TREE_JOB_SCOPE } from "../TreeJobScope";
import { PINNED_ITEM_LOOKUP_CONCURRENCY } from "./TreeChildrenConfig";
import type { TreeJobUrlStateLoader } from "./TreeJobUrlStateLoader";
import type { TreePlaceholderFactory } from "./TreePlaceholderFactory";

export class TreeWatchedChildrenLoader {
  constructor(
    private readonly dataService: Pick<JenkinsDataService, "getJobInfo">,
    private readonly watchStore: Pick<JenkinsWatchStore, "listWatchedJobs">,
    private readonly jobUrlState: Pick<TreeJobUrlStateLoader, "getPinnedJobUrls">,
    private readonly placeholders: TreePlaceholderFactory,
    private readonly treeFilter: JenkinsTreeFilter,
    private readonly observation?: JenkinsStatusPoller["getWatchObservation"],
    private readonly scheduleExpiry?: (expiry: number) => void
  ) {}

  async load(
    environment: JenkinsEnvironmentRef,
    isCurrent: () => boolean
  ): Promise<WorkbenchTreeElement[]> {
    const entries = (await this.watchStore.listWatchedJobs()).filter(
      (entry) =>
        entry.scope === environment.scope && entry.environmentId === environment.environmentId
    );
    if (!entries.length) {
      return [
        this.placeholders.createEmptyPlaceholder(
          "No watched jobs.",
          "Choose Watch Job to monitor a job or pipeline.",
          {
            command: { command: "jenkinsWorkbench.watchJob", title: "Watch Job" }
          }
        )
      ];
    }
    const pins = await this.jobUrlState
      .getPinnedJobUrls(environment)
      .catch(() => new Set<string>());
    const rows = await runWithConcurrency(
      entries,
      PINNED_ITEM_LOOKUP_CONCURRENCY,
      async (entry) => {
        if (!isCurrent()) return undefined;
        return this.row(environment, entry, pins);
      }
    );
    if (isCurrent()) {
      for (const entry of entries) {
        const expiry = entry.notifications?.mutedUntil;
        if (typeof expiry === "number") this.scheduleExpiry?.(expiry);
      }
    }
    const visible = rows.filter((row) => row !== undefined);
    return visible.length
      ? visible
      : [
          this.placeholders.createEmptyPlaceholder(
            "No watched jobs match the current filter.",
            "Click to show all jobs.",
            { command: { command: "jenkinsWorkbench.filterJobsAll", title: "Show All Jobs" } }
          )
        ];
  }

  private async cachedJob(environment: JenkinsEnvironmentRef, url: string, entry: WatchedJobEntry) {
    try {
      const current = await this.dataService.getJobInfo(environment, url);
      if (current.kind !== "folder" && current.kind !== "multibranch") {
        return {
          url,
          name: current.name,
          presentation: current.kind === "unknown" ? (entry.jobKind ?? "job") : current.kind,
          unavailable: false,
          color: current.color,
          buildable: current.buildable,
          pendingInput: undefined
        };
      }
    } catch {
      // A failed lookup leaves the watch visible but unavailable.
    }
    return {
      url,
      name: entry.jobName,
      presentation: entry.jobKind ?? "job",
      unavailable: true,
      color: undefined,
      buildable: undefined,
      pendingInput: undefined
    };
  }

  private async presentationFor(environment: JenkinsEnvironmentRef, entry: WatchedJobEntry) {
    const url = comparisonJobIdentity(environment.url, entry.jobUrl, "configured");
    const observation = this.observation?.(entry);
    // The regular poll supplies live status. Only a cold row needs a cached job lookup.
    if (url && !observation) return this.cachedJob(environment, url, entry);
    let presentation = entry.jobKind ?? "job";
    const name = entry.jobName;
    let unavailable = !url || !!observation?.unavailable;
    const live = observation && "pendingInput" in observation ? observation : undefined;
    if (live?.kind) {
      if (live.kind === "job" || live.kind === "pipeline") presentation = live.kind;
      else if (live.kind !== "unknown") unavailable = true;
    }
    return {
      url,
      name,
      presentation,
      unavailable,
      color: live?.color,
      buildable: live?.buildable,
      pendingInput: live?.pendingInput
    };
  }

  private async row(environment: JenkinsEnvironmentRef, entry: WatchedJobEntry, pins: Set<string>) {
    const { url, name, presentation, unavailable, color, buildable, pendingInput } =
      await this.presentationFor(environment, entry);
    if (
      !this.treeFilter.filterJobs(environment, [
        {
          name: name ?? "",
          url: entry.jobUrl,
          kind: presentation,
          color: unavailable ? undefined : color
        }
      ]).length
    )
      return;
    return new JobTreeItem({
      environment,
      variant: "watched",
      presentation,
      jobScope: ROOT_TREE_JOB_SCOPE,
      jobUrl: entry.jobUrl,
      label: decodeJenkinsJobName(
        name || (url && parseJobUrl(url, environment.url)?.jobName) || "Watched job"
      ),
      color,
      buildable,
      isWatched: true,
      isPinned: !!url && pins.has(url),
      notifications: entry.notifications,
      pendingInput,
      unavailable
    });
  }
}
