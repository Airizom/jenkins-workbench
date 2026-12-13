import type { JenkinsDataService, JobSearchEntry } from "../../jenkins/JenkinsDataService";
import type { JenkinsEnvironmentRef } from "../../jenkins/JenkinsEnvironmentRef";
import type { PendingInputRefreshCoordinator } from "../../services/PendingInputRefreshCoordinator";
import { runWithConcurrency } from "../../shared/concurrency";

export interface AwaitingInputEnrichmentOptions {
  buildLookupLimit: number;
  lookupConcurrency: number;
  isCurrent?: () => boolean;
}

type PendingInputSummaries = Awaited<ReturnType<PendingInputRefreshCoordinator["getSummaries"]>>;

/** Only running URLs and flags are retained. A job can have several blocked runs. */
export class ActivityInputs {
  readonly buildsByJob = new Map<string, string[]>();
  readonly awaiting = new Map<string, boolean>();

  jobs(): Set<string> {
    const jobs = new Set<string>();
    for (const [jobUrl, urls] of this.buildsByJob) {
      if (urls.some((url) => this.awaiting.get(url))) jobs.add(jobUrl);
    }
    return jobs;
  }

  apply(changes: ReadonlyMap<string, boolean>): boolean {
    let changed = false;
    for (const [url, awaiting] of changes) {
      if (this.awaiting.has(url) && this.awaiting.get(url) !== awaiting) {
        this.awaiting.set(url, awaiting);
        changed = true;
      }
    }
    return changed;
  }
}

export class AwaitingInputEnricher {
  constructor(
    private readonly dataService: JenkinsDataService,
    private readonly pendingInputCoordinator: PendingInputRefreshCoordinator
  ) {}

  async findAwaitingInputJobUrls(
    environment: JenkinsEnvironmentRef,
    runningCandidates: JobSearchEntry[],
    options: AwaitingInputEnrichmentOptions,
    inputs = new ActivityInputs()
  ): Promise<Set<string>> {
    if (runningCandidates.length === 0) {
      return new Set();
    }

    await this.collectRunningBuildUrlsByJob(
      environment,
      runningCandidates,
      options,
      inputs.buildsByJob
    );
    if (inputs.buildsByJob.size === 0 || options.isCurrent?.() === false) {
      return new Set();
    }

    const urls = collectUniqueBuildUrls(inputs.buildsByJob);
    const summaries = await this.fetchPendingInputSummaries(environment, urls);
    for (const url of urls) inputs.awaiting.set(url, summaries?.get(url)?.awaitingInput ?? false);
    return inputs.jobs();
  }

  private async fetchPendingInputSummaries(
    environment: JenkinsEnvironmentRef,
    buildUrls: string[]
  ): Promise<PendingInputSummaries | undefined> {
    try {
      return await this.pendingInputCoordinator.getSummaries(environment, buildUrls, {
        queueRefresh: true
      });
    } catch {
      return undefined;
    }
  }

  private async collectRunningBuildUrlsByJob(
    environment: JenkinsEnvironmentRef,
    runningCandidates: JobSearchEntry[],
    options: AwaitingInputEnrichmentOptions,
    buildUrlsByJobUrl: Map<string, string[]>
  ): Promise<void> {
    const buildListFetchOptions = {
      // Tooltip fields (parameters, causes and changesets) are never used here.
      detailLevel: "summary" as const,
      // Pending-input checks need fresh build state, not TTL-cached lists.
      bypassCache: true
    };
    await runWithConcurrency(runningCandidates, options.lookupConcurrency, async (entry) => {
      if (options.isCurrent?.() === false) return;
      try {
        const builds = await this.dataService.getBuildsForJob(
          environment,
          entry.url,
          options.buildLookupLimit,
          buildListFetchOptions
        );
        const runningBuildUrls: string[] = [];
        for (const build of builds) {
          if (build.building && build.url) {
            runningBuildUrls.push(build.url);
          }
        }
        if (runningBuildUrls.length > 0) {
          buildUrlsByJobUrl.set(entry.url, runningBuildUrls);
        }
      } catch {
        // Activity should still load if one running job cannot be enriched.
      }
    });
  }
}

function collectUniqueBuildUrls(buildUrlsByJobUrl: ReadonlyMap<string, string[]>): string[] {
  const buildUrls: string[] = [];
  const seenBuildUrls = new Set<string>();
  for (const candidateBuildUrls of buildUrlsByJobUrl.values()) {
    for (const buildUrl of candidateBuildUrls) {
      if (!seenBuildUrls.has(buildUrl)) {
        seenBuildUrls.add(buildUrl);
        buildUrls.push(buildUrl);
      }
    }
  }
  return buildUrls;
}
