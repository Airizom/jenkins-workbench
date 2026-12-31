import {
  type BuildActionGuard,
  type BuildRunExpectation,
  matchesStopRun
} from "../../shared/build/BuildCompletionEvidence";
import { withoutBrowserSignIn } from "../client/JenkinsAuthenticationScope";
import { BuildActionError, CancellationError, JenkinsRequestError } from "../errors";
import type {
  JenkinsArtifact,
  JenkinsBuild,
  JenkinsBuildDetails,
  JenkinsBuildTriggerOptions,
  JenkinsClient,
  JenkinsReplayDefinition,
  JenkinsReplayResult,
  JenkinsReplaySubmissionPayload,
  JenkinsRestartFromStageInfo,
  JenkinsWorkflowRun
} from "../JenkinsClient";
import type { BuildListFetchOptions } from "../JenkinsDataServiceContracts";
import type { JenkinsEnvironmentRef } from "../JenkinsEnvironmentRef";
import type { JenkinsTestReportOptions } from "../JenkinsTestReportOptions";
import type { JenkinsBufferResponse, JenkinsStreamResponse } from "../request";
import {
  isPipelineRun,
  type JenkinsBuildDetailsOptions,
  type JenkinsBuildPermalink,
  type JenkinsBuildStopState,
  type JenkinsTestReport
} from "../types";
import { applyBuildKeepForever, deleteBuildWithRetention } from "./JenkinsBuildRetention";
import {
  callOptionalBuildEndpoint,
  parameterListError,
  parameterReadError,
  toBuildActionError
} from "./JenkinsDataErrors";
import type { JenkinsDataRuntimeContext } from "./JenkinsDataRuntimeContext";
import type {
  BuildMutationGuard,
  BuildParameterPayload,
  BuildStopEscalationResult,
  ConsoleTextResult,
  ConsoleTextTailResult,
  FlowNodeDetailsResult,
  FlowNodeLogResult,
  JenkinsBuildManagementState,
  ProgressiveConsoleHtmlResult,
  ProgressiveConsoleTextResult
} from "./JenkinsDataTypes";

function canEscalateStop(
  state: JenkinsBuildStopState,
  expected?: BuildRunExpectation,
  isCurrent?: BuildActionGuard
): boolean {
  if (expected && !matchesStopRun(expected, state)) return false;
  const number = state.number ?? expected?.buildNumber;
  return !isCurrent || isCurrent(number === undefined ? undefined : { ...state, number });
}

const BUILD_DETAILS_CACHE_KINDS = [
  "build-revisions",
  "build-status",
  "build-details-causes-params",
  "build-details-causes",
  "build-details-params",
  "build-details"
] as const;

type BuildDetailsCacheKind = (typeof BUILD_DETAILS_CACHE_KINDS)[number];

function buildDetailsCacheKind(options?: JenkinsBuildDetailsOptions): BuildDetailsCacheKind {
  if (options?.revisionsOnly) return "build-revisions";
  if (options?.statusOnly) return "build-status";
  if (options?.includeCauses)
    return options.includeParameters ? "build-details-causes-params" : "build-details-causes";
  return options?.includeParameters ? "build-details-params" : "build-details";
}

export class JenkinsBuildDataOperations {
  constructor(private readonly context: JenkinsDataRuntimeContext) {}

  async getBuildsForJob(
    environment: JenkinsEnvironmentRef,
    jobUrl: string,
    limit: number,
    options: BuildListFetchOptions = {}
  ): Promise<JenkinsBuild[]> {
    const detailLevel = options.detailLevel ?? "summary";
    const includeParameters = options.includeParameters ?? false;
    const includeDescription = options.includeDescription ?? false;
    const bypassCache = options.bypassCache ?? false;
    const client = await this.context.getClient(environment);
    if (detailLevel === "commitSearch") {
      // Strict, abortable history reads own their request and never retain source metadata.
      options.signal?.throwIfAborted();
      return withoutBrowserSignIn(() =>
        client.getBuilds(jobUrl, limit, {
          beforeRequest: options.beforeRequest,
          commitSearch: true,
          offset: options.offset ?? 0,
          requireHistoryPage: true,
          signal: options.signal
        })
      );
    }
    const load = async () => {
      try {
        return await client.getBuilds(jobUrl, limit, {
          offset: options.offset,
          ...(options.requireHistoryPage && { requireHistoryPage: true }),
          ...(options.signal && { signal: options.signal }),
          includeDetails: detailLevel === "details",
          includeRevisions: detailLevel === "revisions",
          includeParameters,
          includeDescription
        });
      } catch (error) {
        throw includeParameters ? parameterListError(error, options.signal) : error;
      }
    };
    // An abortable or strict page cannot share a pending load with other consumers.
    if (
      options.requireHistoryPage ||
      (!options.cacheHistoryPage && (bypassCache || options.signal))
    ) {
      return load();
    }
    const rangeKind = options.offset === undefined ? "recent" : `paged-${options.offset}`;
    const descriptionKind = includeDescription ? "-desc" : "";
    const cacheKind = `builds-${detailLevel}-${includeParameters ? "params" : "noparams"}${descriptionKind}-${limit}-${rangeKind}`;
    const cacheKey = await this.context.buildCacheKey(environment, cacheKind, jobUrl);
    if (options.cacheHistoryPage && (options.signal || bypassCache)) {
      return this.loadHistoryPage(cacheKey, load, options);
    }
    return this.context.getCache().getOrLoad(cacheKey, load, this.context.getCacheTtlMs());
  }

  private async loadHistoryPage(
    cacheKey: string,
    load: () => Promise<JenkinsBuild[]>,
    options: BuildListFetchOptions
  ): Promise<JenkinsBuild[]> {
    const cache = this.context.getCache();
    options.signal?.throwIfAborted();
    if (options.bypassCache) cache.delete(cacheKey);
    const cached = cache.get<JenkinsBuild[]>(cacheKey);
    if (cached) return cached;
    return cache.withWriteGuard([cacheKey], async (writer) => {
      const builds = await load();
      options.signal?.throwIfAborted();
      writer.set(cacheKey, builds, this.context.getCacheTtlMs());
      return builds;
    });
  }

  async getComparisonPredecessor(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    signal?: AbortSignal
  ) {
    const client = await this.context.getClient(environment);
    return client.getComparisonPredecessor(buildUrl, signal);
  }

  private async readPanelProjection(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    options: JenkinsBuildDetailsOptions
  ) {
    options.signal?.throwIfAborted();
    const client = await this.context.getClient(environment);
    options.signal?.throwIfAborted();
    try {
      const details = await client.getBuildDetails(buildUrl, options);
      options.signal?.throwIfAborted();
      return details;
    } catch (error) {
      options.signal?.throwIfAborted();
      if (options.panel === "parameters") throw parameterReadError(error, options.signal);
      const failure = toBuildActionError(error);
      // A JSON parse error can include an excerpt of a credential-bearing remote.
      if (
        error instanceof SyntaxError ||
        failure.message.startsWith("Failed to parse Jenkins response:")
      ) {
        throw new BuildActionError(
          "Invalid Jenkins build response.",
          failure.code,
          failure.statusCode
        );
      }
      throw failure;
    }
  }

  async getBuildDetails(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    options?: JenkinsBuildDetailsOptions & { bypassCache?: boolean }
  ): Promise<JenkinsBuildDetails> {
    // The panel owns these projections for exactly one displayed run. Never
    // read or populate shared caches with partial rows or raw parameter values.
    if (options?.panel) {
      return this.readPanelProjection(environment, buildUrl, options);
    }
    const cacheKind = buildDetailsCacheKind(options);
    const cacheKey = await this.context.buildCacheKey(environment, cacheKind, buildUrl);
    const cached = this.context.getCache().get<JenkinsBuildDetails>(cacheKey);
    if (cached?.building === false && !options?.bypassCache) {
      return cached;
    }

    return this.context.getCache().withWriteGuard([cacheKey], async (cache) => {
      const client = await this.context.getClient(environment);
      try {
        const details = await client.getBuildDetails(buildUrl, options);
        if (details.building === false) {
          cache.set(cacheKey, details, this.context.getCacheTtlMs());
        } else {
          cache.delete(cacheKey);
        }
        return details;
      } catch (error) {
        if (options?.includeParameters) throw parameterReadError(error, options.signal);
        throw toBuildActionError(error);
      }
    });
  }

  async getBuildArtifacts(
    environment: JenkinsEnvironmentRef,
    buildUrl: string
  ): Promise<JenkinsArtifact[]> {
    const client = await this.context.getClient(environment);
    return client.getBuildArtifacts(buildUrl);
  }

  async getWorkflowRun(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    run?: Pick<JenkinsBuildDetails, "queueId" | "result">,
    options?: { signal?: AbortSignal; bypassCache?: boolean }
  ): Promise<JenkinsWorkflowRun | undefined> {
    const signal = options?.signal;
    signal?.throwIfAborted();
    const unsupportedKey = await this.context.buildRunCacheKey(
      environment,
      "wfapi-unsupported",
      buildUrl,
      run
    );
    signal?.throwIfAborted();
    const fetch = async () => {
      const client = await this.context.getClient(environment);
      signal?.throwIfAborted();
      const run = await client.getWorkflowRun(buildUrl, signal);
      signal?.throwIfAborted();
      return run;
    };
    if (!unsupportedKey) return callOptionalBuildEndpoint(fetch);
    if (!options?.bypassCache && this.context.getCache().has(unsupportedKey)) {
      return undefined;
    }
    return this.context.getCache().withWriteGuard([unsupportedKey], async (cache) => {
      try {
        const run = await fetch();
        cache.delete(unsupportedKey);
        return run;
      } catch (error) {
        signal?.throwIfAborted();
        if (error instanceof JenkinsRequestError && error.statusCode === 404) {
          cache.set(unsupportedKey, true, this.context.getCacheTtlMs());
          return undefined;
        }
        throw toBuildActionError(error);
      }
    });
  }

  async getArtifact(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    relativePath: string,
    options?: { maxBytes?: number }
  ): Promise<JenkinsBufferResponse> {
    const client = await this.context.getClient(environment);
    return client.getArtifact(buildUrl, relativePath, options);
  }

  async getArtifactStream(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    relativePath: string,
    options?: { maxBytes?: number; signal?: AbortSignal }
  ): Promise<JenkinsStreamResponse> {
    options?.signal?.throwIfAborted();
    const client = await this.context.getClient(environment);
    options?.signal?.throwIfAborted();
    return client.getArtifactStream(buildUrl, relativePath, options);
  }

  async getArtifactArchiveStream(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    options?: { maxBytes?: number; signal?: AbortSignal }
  ): Promise<JenkinsStreamResponse> {
    options?.signal?.throwIfAborted();
    const client = await this.context.getClient(environment);
    options?.signal?.throwIfAborted();
    return client.getArtifactArchiveStream(buildUrl, options);
  }

  async getConsoleText(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    maxChars?: number
  ): Promise<ConsoleTextResult> {
    return this.runBuildAction(environment, (client) => client.getConsoleText(buildUrl, maxChars));
  }

  async getConsoleTextHead(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    maxBytes: number,
    signal?: AbortSignal
  ): Promise<ConsoleTextResult> {
    return this.runBuildAction(environment, (client) =>
      client.getConsoleTextHead(buildUrl, maxBytes, signal)
    );
  }

  async getConsoleTextTail(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    maxChars: number
  ): Promise<ConsoleTextTailResult> {
    return this.runBuildAction(environment, (client) =>
      client.getConsoleTextTail(buildUrl, maxChars)
    );
  }

  async getConsoleTextProgressive(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    start: number,
    maxBytes?: number,
    signal?: AbortSignal
  ): Promise<ProgressiveConsoleTextResult> {
    return this.runBuildAction(environment, (client) =>
      client.getConsoleTextProgressive(buildUrl, start, maxBytes, signal)
    );
  }

  async getConsoleHtmlProgressive(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    start: number,
    annotator?: string
  ): Promise<ProgressiveConsoleHtmlResult> {
    return this.runBuildAction(environment, (client) =>
      client.getConsoleHtmlProgressive(buildUrl, start, annotator)
    );
  }

  async getFlowNodeLog(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    nodeId: string
  ): Promise<FlowNodeLogResult | undefined> {
    const client = await this.context.getClient(environment);
    return callOptionalBuildEndpoint(() => client.getFlowNodeLog(buildUrl, nodeId));
  }

  async getFlowNodeDetails(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    nodeId: string
  ): Promise<FlowNodeDetailsResult | undefined> {
    const client = await this.context.getClient(environment);
    return callOptionalBuildEndpoint(() => client.getFlowNodeDetails(buildUrl, nodeId));
  }

  async getFlowNodeLogHtmlProgressive(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    nodeId: string,
    start: number,
    annotator?: string
  ): Promise<ProgressiveConsoleHtmlResult | undefined> {
    const client = await this.context.getClient(environment);
    return callOptionalBuildEndpoint(() =>
      client.getFlowNodeLogHtmlProgressive(buildUrl, nodeId, start, annotator)
    );
  }

  async getLastFailedBuild(
    environment: JenkinsEnvironmentRef,
    jobUrl: string
  ): Promise<JenkinsBuild | undefined> {
    return this.runBuildAction(environment, (client) => client.getLastFailedBuild(jobUrl));
  }

  async getBuildPermalink(
    environment: JenkinsEnvironmentRef,
    jobUrl: string,
    permalink: JenkinsBuildPermalink
  ): Promise<JenkinsBuild | undefined> {
    return this.runBuildAction(environment, (client) =>
      client.getBuildPermalink(jobUrl, permalink)
    );
  }

  async getTestReport(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    options?: JenkinsTestReportOptions
  ): Promise<JenkinsTestReport | undefined> {
    const client = await this.context.getClient(environment);
    return callOptionalBuildEndpoint(() => client.getTestReport(buildUrl, options));
  }

  async triggerBuild(
    environment: JenkinsEnvironmentRef,
    jobUrl: string,
    isCurrent?: () => boolean
  ): Promise<{ queueLocation?: string }> {
    return this.triggerBuildInternal(environment, jobUrl, { mode: "build" }, isCurrent);
  }

  async triggerBuildWithParameters(
    environment: JenkinsEnvironmentRef,
    jobUrl: string,
    params?: URLSearchParams | BuildParameterPayload,
    options?: { allowEmptyParams?: boolean; isCurrent?: () => boolean }
  ): Promise<{ queueLocation?: string }> {
    const prepared = await this.context.prepareBuildParameters(params);
    return this.triggerBuildInternal(
      environment,
      jobUrl,
      {
        mode: "buildWithParameters",
        prepared,
        allowEmptyParams: options?.allowEmptyParams
      },
      options?.isCurrent
    );
  }

  private async triggerBuildInternal(
    environment: JenkinsEnvironmentRef,
    jobUrl: string,
    options: JenkinsBuildTriggerOptions,
    isCurrent?: () => boolean
  ): Promise<{ queueLocation?: string }> {
    return this.runBuildAction(
      environment,
      (client) => client.triggerBuild(jobUrl, options, ...(isCurrent ? [isCurrent] : [])),
      isCurrent
    );
  }

  async stopBuild(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    isCurrent?: () => boolean
  ): Promise<void> {
    await this.runBuildAction(
      environment,
      (client) => client.stopBuild(buildUrl, ...(isCurrent ? [isCurrent] : [])),
      isCurrent
    );
  }

  /**
   * Sends Jenkins' "forcibly terminate" (`term`) or "forcibly kill" (`kill`) request after
   * checking that the build is a running Pipeline run. Never posts to other build types.
   */
  async escalateBuildStop(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    step: "term" | "kill",
    isCurrent?: BuildActionGuard,
    expected?: BuildRunExpectation
  ): Promise<BuildStopEscalationResult> {
    return this.runBuildAction(environment, async (client) => {
      const state = await client.getBuildStopState(buildUrl);
      if (!canEscalateStop(state, expected, isCurrent)) return "cancelled";
      if (!isPipelineRun(state.className)) {
        return "unsupported";
      }
      if (!state.building) {
        return "not-running";
      }
      try {
        if (step === "term") {
          await client.terminateBuild(buildUrl, ...(isCurrent ? [isCurrent] : []));
        } else {
          await client.killBuild(buildUrl, ...(isCurrent ? [isCurrent] : []));
        }
      } catch (error) {
        if (error instanceof JenkinsRequestError && error.statusCode === 404) {
          return "unsupported";
        }
        throw error;
      }
      return { sent: true as const, queueId: state.queueId };
    });
  }

  /** Uncached read of the run class and building flag, used before escalating a stop. */
  async getBuildStopState(
    environment: JenkinsEnvironmentRef,
    buildUrl: string
  ): Promise<JenkinsBuildStopState> {
    return this.runBuildAction(environment, (client) => client.getBuildStopState(buildUrl));
  }

  /**
   * Deletes a build and confirms it is gone. Jenkins can answer the delete POST
   * successfully while refusing to delete kept or protected builds.
   *
   * With `releaseKeep`, a kept build is released first (refusing when a dependency
   * keeps it). If the delete then fails, keep-forever is restored best effort and the
   * delete error is rethrown.
   */
  async deleteBuild(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    options?: { releaseKeep?: boolean; active?: BuildMutationGuard }
  ): Promise<void> {
    await this.runBuildMutation(environment, buildUrl, async (client) => {
      await deleteBuildWithRetention(client, buildUrl, options?.releaseKeep, options?.active);
    });
  }

  /**
   * Sets the keep-forever flag idempotently. Jenkins only exposes a toggle, so
   * the current state is read first and the toggle is sent only when it differs.
   * Resolves to the final state reported by Jenkins.
   */
  async setBuildKeepForever(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    keep: boolean,
    active?: BuildMutationGuard
  ): Promise<boolean> {
    return this.runBuildMutation(
      environment,
      buildUrl,
      async (client) => (await applyBuildKeepForever(client, buildUrl, keep, active)).value
    );
  }

  async setBuildDescription(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    description: string,
    active?: BuildMutationGuard
  ): Promise<void> {
    await this.runBuildMutation(environment, buildUrl, async (client) => {
      if (active) {
        const observed = await client.getBuildDetails(buildUrl, { statusOnly: true });
        active.verifyRun(observed);
        if (!active.isCurrent()) throw new CancellationError();
      }
      return client.submitBuildDescription(
        buildUrl,
        description,
        ...(active ? [active.isCurrent] : [])
      );
    });
  }

  /**
   * Jenkins sets the display name and description together, so the current
   * description is read fresh and sent back unchanged. An empty display name
   * resets the build to its default "#N" label.
   */
  async setBuildDisplayName(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    displayName: string,
    active?: BuildMutationGuard
  ): Promise<void> {
    await this.runBuildMutation(environment, buildUrl, async (client) => {
      const details = await client.getBuildDetails(buildUrl, { managementOnly: true });
      active?.verifyRun(details);
      if (active && !active.isCurrent()) throw new CancellationError();
      await client.submitBuildDisplayName(
        buildUrl,
        displayName,
        details.description ?? "",
        ...(active ? [active.isCurrent] : [])
      );
    });
  }

  async getBuildManagementState(
    environment: JenkinsEnvironmentRef,
    buildUrl: string
  ): Promise<JenkinsBuildManagementState> {
    const details = await this.runBuildAction(environment, (client) =>
      client.getBuildDetails(buildUrl, { managementOnly: true })
    );
    return {
      number: details.number,
      ...(details.queueId !== undefined && { queueId: details.queueId }),
      ...(details.result && { result: details.result }),
      building: details.building,
      keepLog: Boolean(details.keepLog),
      displayName: details.displayName ?? undefined,
      description: details.description ?? undefined
    };
  }

  async quickReplayBuild(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    isCurrent?: () => boolean
  ): Promise<void> {
    await this.runBuildAction(
      environment,
      (client) => client.quickReplayBuild(buildUrl, ...(isCurrent ? [isCurrent] : [])),
      isCurrent
    );
  }

  async getReplayDefinition(
    environment: JenkinsEnvironmentRef,
    buildUrl: string
  ): Promise<JenkinsReplayDefinition> {
    return this.runBuildAction(environment, (client) => client.getReplayDefinition(buildUrl));
  }

  async runReplay(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    payload: JenkinsReplaySubmissionPayload,
    isCurrent?: () => boolean
  ): Promise<JenkinsReplayResult> {
    return this.runBuildAction(
      environment,
      (client) => client.runReplay(buildUrl, payload, ...(isCurrent ? [isCurrent] : [])),
      isCurrent
    );
  }

  async rebuildBuild(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    isCurrent?: () => boolean
  ): Promise<void> {
    await this.runBuildAction(
      environment,
      (client) => client.rebuildBuild(buildUrl, ...(isCurrent ? [isCurrent] : [])),
      isCurrent
    );
  }

  async getRestartFromStageInfo(
    environment: JenkinsEnvironmentRef,
    buildUrl: string
  ): Promise<JenkinsRestartFromStageInfo> {
    return this.runBuildAction(environment, (client) => client.getRestartFromStageInfo(buildUrl));
  }

  async restartPipelineFromStage(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    stageName: string
  ): Promise<void> {
    await this.runBuildAction(environment, (client) =>
      client.restartPipelineFromStage(buildUrl, stageName)
    );
  }

  private async runBuildMutation<T>(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    action: (client: JenkinsClient) => Promise<T>
  ): Promise<T> {
    try {
      return await this.runBuildAction(environment, action);
    } finally {
      await this.invalidateBuildDetailsCache(environment, buildUrl);
    }
  }

  private async invalidateBuildDetailsCache(
    environment: JenkinsEnvironmentRef,
    buildUrl: string
  ): Promise<void> {
    try {
      const cache = this.context.getCache();
      await Promise.all(
        BUILD_DETAILS_CACHE_KINDS.map(async (kind) => {
          const key = await this.context.buildCacheKey(environment, kind, buildUrl);
          cache.delete(key);
        })
      );
    } catch {
      // Cache cleanup is best effort; callers refresh the environment afterwards.
    }
  }

  private async runBuildAction<T>(
    environment: JenkinsEnvironmentRef,
    action: (client: JenkinsClient) => Promise<T>,
    isCurrent?: () => boolean
  ): Promise<T> {
    const client = await this.context.getClient(environment);
    if (isCurrent && !isCurrent()) throw new CancellationError();
    try {
      return await action(client);
    } catch (error) {
      if (error instanceof CancellationError) throw error;
      throw toBuildActionError(error);
    }
  }
}
