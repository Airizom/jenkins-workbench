import type { JenkinsDataService, JobSearchEntry } from "../../jenkins/JenkinsDataService";
import type { JenkinsEnvironmentRef } from "../../jenkins/JenkinsEnvironmentRef";
import type { PendingInputRefreshCoordinator } from "../../services/PendingInputRefreshCoordinator";
import type { ActivityViewModel, TreeActivityOptions } from "../ActivityTypes";
import { classifyActivityGroup } from "./ActivityClassifier";
import type { ActivityGroups } from "./ActivityCollectionModel";
import { createActivityGroups, promoteAwaitingInputJobs } from "./ActivityCollectionPolicy";
import { buildActivityViewModel } from "./ActivityViewModelBuilder";
import { ActivityInputs, AwaitingInputEnricher } from "./AwaitingInputEnricher";

export interface ActivityCollectorOptions {
  activityOptions: TreeActivityOptions;
  bypassCache?: boolean;
  isCurrent?: () => boolean;
}

export interface ActivitySnapshot extends ActivityViewModel {
  updateInputs(changes: ReadonlyMap<string, boolean>): ActivityViewModel | undefined;
}

interface ActivityScanState {
  groups: ActivityGroups;
  collectionLimit: number;
  runningCollectionLimit: number;
  stop: boolean;
}

export class ActivityCollector {
  constructor(
    private readonly dataService: JenkinsDataService,
    pendingInputCoordinator: PendingInputRefreshCoordinator,
    private readonly awaitingInputEnricher = new AwaitingInputEnricher(
      dataService,
      pendingInputCoordinator
    )
  ) {}

  async collect(
    environment: JenkinsEnvironmentRef,
    options: ActivityCollectorOptions
  ): Promise<ActivitySnapshot> {
    const displayLimit = options.activityOptions.maxItemsPerGroup;
    const collectionLimit = displayLimit + 1;
    const collectionOptions = options.activityOptions.collection;
    const scan = createActivityScanState(
      collectionLimit,
      collectionOptions.pendingInputCandidateLimit
    );
    let limited = false;
    const cancellation = {
      get isCancellationRequested(): boolean {
        return scan.stop || options.isCurrent?.() === false;
      }
    };

    for await (const batch of this.dataService.iterateJobsForEnvironment(environment, {
      cancellation,
      mode: options.bypassCache ? "refresh" : undefined,
      maxResults: collectionOptions.maxScanResults,
      maxFolderRequests: collectionOptions.maxFolderRequests,
      onLimitReached: () => {
        limited = true;
      },
      batchSize: collectionOptions.jobSearchBatchSize
    })) {
      collectBatchEntries(scan, batch);
      if (scan.stop) {
        break;
      }
    }

    const inputs = new ActivityInputs();
    const runningEntries = scan.groups.get("running") ?? [];
    const awaitingInputJobUrls = await this.awaitingInputEnricher.findAwaitingInputJobUrls(
      environment,
      runningEntries.slice(0, collectionOptions.pendingInputCandidateLimit),
      {
        buildLookupLimit: collectionOptions.pendingInputBuildLookupLimit,
        lookupConcurrency: collectionOptions.pendingInputLookupConcurrency,
        ...(options.isCurrent && { isCurrent: options.isCurrent })
      },
      inputs
    );
    const present = (awaiting: ReadonlySet<string>) => {
      // Reclassify from the original order, including candidates hidden by the display cap.
      const groups = new Map(scan.groups);
      groups.set("awaitingInput", []);
      promoteAwaitingInputJobs(groups, runningEntries, awaiting, collectionLimit);
      const model = buildActivityViewModel(groups, displayLimit);
      if (limited) model.summary.scanLimited = true;
      return model;
    };
    let awaiting = awaitingInputJobUrls;
    return {
      ...present(awaiting),
      updateInputs(changes) {
        if (!inputs.apply(changes)) return undefined;
        const next = inputs.jobs();
        // Resolving just one of several approvals may leave group membership unchanged.
        if (next.size === awaiting.size && [...next].every((url) => awaiting.has(url)))
          return undefined;
        awaiting = next;
        return present(next);
      }
    };
  }
}

function createActivityScanState(
  collectionLimit: number,
  pendingInputCandidateLimit: number
): ActivityScanState {
  return {
    groups: createActivityGroups(),
    collectionLimit,
    // Retain every enrichment candidate and enough entries to refill Running after promotion.
    runningCollectionLimit: pendingInputCandidateLimit + collectionLimit,
    stop: false
  };
}

function collectBatchEntries(scan: ActivityScanState, batch: JobSearchEntry[]): void {
  for (const entry of batch) {
    collectEntry(scan, entry);
    if (scan.stop) {
      return;
    }
  }
}

function collectEntry(scan: ActivityScanState, entry: JobSearchEntry): void {
  const group = classifyActivityGroup(entry);
  if (!group) {
    return;
  }

  const groupItems = scan.groups.get(group);
  const groupCollectionLimit =
    group === "running" ? scan.runningCollectionLimit : scan.collectionLimit;
  if (groupItems && groupItems.length < groupCollectionLimit) {
    groupItems.push(entry);
  }

  if (hasCollectedEnough(scan)) {
    scan.stop = true;
  }
}

function hasCollectedEnough(scan: ActivityScanState): boolean {
  return (
    isGroupFull(scan, "failing", scan.collectionLimit) &&
    isGroupFull(scan, "unstable", scan.collectionLimit) &&
    isGroupFull(scan, "running", scan.runningCollectionLimit)
  );
}

function isGroupFull(
  scan: ActivityScanState,
  group: "failing" | "unstable" | "running",
  limit: number
): boolean {
  return (scan.groups.get(group)?.length ?? 0) >= limit;
}
