import type { PreparedBuildParametersRequest } from "../BuildParameterRequests";
import { markIncompleteSummary } from "../BuildSummaryProvenance";
import { IncompleteBuildHistoryError, JenkinsRequestError } from "../errors";
import type { JenkinsTestReportOptions } from "../JenkinsTestReportOptions";
import type { JenkinsBufferResponse, JenkinsStreamResponse } from "../request";
import {
  isJenkinsBuildPermalink,
  type JenkinsArtifact,
  type JenkinsBuild,
  type JenkinsBuildDetails,
  type JenkinsBuildDetailsOptions,
  type JenkinsBuildPermalink,
  type JenkinsBuildStopState,
  type JenkinsConsoleText,
  type JenkinsConsoleTextTail,
  type JenkinsFlowNodeLog,
  type JenkinsInputProceedOptions,
  type JenkinsPendingInputAction,
  type JenkinsProgressiveConsoleHtml,
  type JenkinsProgressiveConsoleText,
  type JenkinsReplayDefinition,
  type JenkinsReplayResult,
  type JenkinsReplaySubmissionPayload,
  type JenkinsRestartFromStageInfo,
  type JenkinsTestReport,
  type JenkinsWorkflowRun,
  type JenkinsWorkflowStage
} from "../types";
import {
  buildActionUrl,
  buildApiUrlFromItem,
  buildArtifactArchiveDownloadUrl,
  buildArtifactDownloadUrl,
  ensureTrailingSlash
} from "../urls";
import { JenkinsBuildConsoleClient } from "./JenkinsBuildConsoleClient";
import {
  buildBuildDetailsTree,
  buildBuildsTree,
  buildTestReportTree,
  panelSummaryFallbackTree
} from "./JenkinsBuildTreeBuilders";
import type { JenkinsClientContext } from "./JenkinsClientContext";
import { JenkinsPendingInputClient } from "./JenkinsPendingInputClient";
import { JenkinsReplayClient } from "./JenkinsReplayClient";
import { resolveTrustedJenkinsUrl } from "./JenkinsTrustedUrl";
import { RestartFromStageClient } from "./RestartFromStageClient";

const BUILD_ARTIFACTS_TREE = "artifacts[fileName,relativePath]";
const BUILD_STOP_STATE_TREE = "_class,number,queueId,building,result";
const BUILD_PERMALINK_FIELDS = "number,url,queueId,result,building,timestamp,duration";
const REBUILD_AUTOREBUILD_BODY = "autorebuild=true";
const BUILD_LIST_LIMIT_TOKEN = "{limit}";
const FORM_CONTENT_HEADERS = {
  "Content-Type": "application/x-www-form-urlencoded; charset=utf-8"
};

export type JenkinsBuildTriggerOptions =
  | { mode: "build" }
  | {
      mode: "buildWithParameters";
      prepared?: PreparedBuildParametersRequest;
      allowEmptyParams?: boolean;
    };

export interface JenkinsBuildListOptions {
  beforeRequest?: () => void;
  commitSearch?: boolean;
  includeDetails?: boolean;
  includeParameters?: boolean;
  includeRevisions?: boolean;
  includeDescription?: boolean;
  offset?: number;
  requireHistoryPage?: boolean;
  signal?: AbortSignal;
}

export class JenkinsBuildsApi {
  private readonly consoleClient: JenkinsBuildConsoleClient;
  private readonly pendingInputClient: JenkinsPendingInputClient;
  private readonly replayClient: JenkinsReplayClient;
  private readonly restartFromStageClient: RestartFromStageClient;

  constructor(private readonly context: JenkinsClientContext) {
    this.consoleClient = new JenkinsBuildConsoleClient(context);
    this.pendingInputClient = new JenkinsPendingInputClient(context);
    this.replayClient = new JenkinsReplayClient(context);
    this.restartFromStageClient = new RestartFromStageClient(context);
  }

  async getBuilds(
    jobUrl: string,
    limit = 20,
    options?: JenkinsBuildListOptions
  ): Promise<JenkinsBuild[]> {
    const safeLimit = Number.isFinite(limit) ? Math.floor(limit) : 0;
    const offset = Number.isFinite(options?.offset)
      ? Math.max(0, Math.floor(options?.offset ?? 0))
      : 0;
    if (safeLimit <= 0) {
      return [];
    }
    // Stapler tree ranges {M,N} are exclusive of N, so {0,limit} returns `limit` builds.
    const tree = buildBuildsTree(options).replace(
      BUILD_LIST_LIMIT_TOKEN,
      `{${offset},${offset + safeLimit}}`
    );
    const url = buildApiUrlFromItem(jobUrl, tree);
    const response = await this.context.requestJson<{
      builds?: JenkinsBuild[];
      allBuilds?: JenkinsBuild[];
    }>(url, { signal: options?.signal, beforeRequest: options?.beforeRequest });
    // Jenkins limits the exported `builds` list to 100 runs before applying tree ranges.
    // Explicit offset requests use `allBuilds` so bounded history can page beyond that limit.
    if (
      (options?.requireHistoryPage || options?.commitSearch) &&
      !Array.isArray(response?.allBuilds)
    ) {
      throw new IncompleteBuildHistoryError(
        "Jenkins returned incomplete build history (missing allBuilds)."
      );
    }
    const builds =
      options?.offset === undefined && !options?.commitSearch
        ? response.builds
        : response.allBuilds;
    return Array.isArray(builds) ? builds : [];
  }

  /** One target-relative summary, even for a build outside the paged history window. */
  getComparisonPredecessor(buildUrl: string, signal?: AbortSignal) {
    const tree =
      "number,url,queueId,result,building,previousBuild[number,url,queueId,result,building,timestamp,duration,displayName]";
    return this.context.requestJson<JenkinsBuild & { previousBuild?: JenkinsBuild | null }>(
      buildApiUrlFromItem(buildUrl, tree),
      { signal }
    );
  }

  async getBuildDetails(
    buildUrl: string,
    options?: JenkinsBuildDetailsOptions & { managementOnly?: boolean }
  ): Promise<JenkinsBuildDetails> {
    const tree = buildBuildDetailsTree(options);
    const url = buildApiUrlFromItem(buildUrl, tree);
    const request = options?.signal && { signal: options.signal };
    try {
      return await this.context.requestJson<JenkinsBuildDetails>(url, request);
    } catch (error) {
      // A proxy may reject long URLs, or an optional plugin export may fail.
      // Keep the established panel read available without retrying auth failures.
      if (
        (options?.panel !== "summary" && options?.panel !== "live") ||
        options.signal?.aborted ||
        !(error instanceof JenkinsRequestError) ||
        ![400, 414, 500].includes(error.statusCode ?? 0)
      )
        throw error;
      const fallback =
        options.panel === "live"
          ? "_class,number,url,queueId,result,building,timestamp,duration,estimatedDuration"
          : panelSummaryFallbackTree();
      const reduced = await this.context.requestJson<JenkinsBuildDetails>(
        buildApiUrlFromItem(buildUrl, fallback),
        request
      );
      if (options.panel === "summary") markIncompleteSummary(reduced);
      return reduced;
    }
  }

  async getBuildArtifacts(buildUrl: string): Promise<JenkinsArtifact[]> {
    const url = buildApiUrlFromItem(buildUrl, BUILD_ARTIFACTS_TREE);
    const response = await this.context.requestJson<{ artifacts?: JenkinsArtifact[] }>(url);
    return Array.isArray(response.artifacts) ? response.artifacts : [];
  }

  async getTestReport(
    buildUrl: string,
    options?: JenkinsTestReportOptions
  ): Promise<JenkinsTestReport> {
    const url = new URL("testReport/api/json", ensureTrailingSlash(buildUrl));
    url.searchParams.set("tree", buildTestReportTree(options));
    return this.context.requestJson<JenkinsTestReport>(url.toString(), { signal: options?.signal });
  }

  async getWorkflowRun(buildUrl: string, signal?: AbortSignal): Promise<JenkinsWorkflowRun> {
    const url = buildActionUrl(buildUrl, "wfapi/describe");
    return this.context.requestJson<JenkinsWorkflowRun>(url, { signal });
  }

  async getPendingInputActions(buildUrl: string): Promise<JenkinsPendingInputAction[]> {
    return this.pendingInputClient.getPendingInputActions(buildUrl);
  }

  async getArtifact(
    buildUrl: string,
    relativePath: string,
    options?: { maxBytes?: number }
  ): Promise<JenkinsBufferResponse> {
    const url = buildArtifactDownloadUrl(buildUrl, relativePath);
    return this.context.requestBufferWithHeaders(url, options);
  }

  async getArtifactStream(
    buildUrl: string,
    relativePath: string,
    options?: { maxBytes?: number; signal?: AbortSignal }
  ): Promise<JenkinsStreamResponse> {
    const url = buildArtifactDownloadUrl(buildUrl, relativePath);
    return this.context.requestStream(url, options);
  }

  async getArtifactArchiveStream(
    buildUrl: string,
    options?: { maxBytes?: number; signal?: AbortSignal }
  ): Promise<JenkinsStreamResponse> {
    const url = buildArtifactArchiveDownloadUrl(buildUrl);
    return this.context.requestStream(url, options);
  }

  async getConsoleText(buildUrl: string, maxChars?: number): Promise<JenkinsConsoleText> {
    return this.consoleClient.getConsoleText(buildUrl, maxChars);
  }

  async getConsoleTextHead(
    buildUrl: string,
    maxBytes: number,
    signal?: AbortSignal
  ): Promise<JenkinsConsoleText> {
    return this.consoleClient.getConsoleTextHead(buildUrl, maxBytes, signal);
  }

  async getConsoleTextTail(buildUrl: string, maxChars: number): Promise<JenkinsConsoleTextTail> {
    return this.consoleClient.getConsoleTextTail(buildUrl, maxChars);
  }

  async getConsoleTextProgressive(
    buildUrl: string,
    start: number,
    maxBytes?: number,
    signal?: AbortSignal
  ): Promise<JenkinsProgressiveConsoleText> {
    return this.consoleClient.getConsoleTextProgressive(buildUrl, start, maxBytes, signal);
  }

  async getConsoleHtmlProgressive(
    buildUrl: string,
    start: number,
    annotator?: string
  ): Promise<JenkinsProgressiveConsoleHtml> {
    return this.consoleClient.getConsoleHtmlProgressive(buildUrl, start, annotator);
  }

  async getFlowNodeLog(buildUrl: string, nodeId: string): Promise<JenkinsFlowNodeLog> {
    const url = this.buildFlowNodeLogUrl(buildUrl, nodeId);
    const snapshot = await this.context.requestJson<JenkinsFlowNodeLog>(url);
    // Both stage aggregation and progressive console discovery use this response.
    // Reject conflicting ownership before consuming either text or consoleUrl.
    if (
      snapshot.nodeId !== undefined &&
      (typeof snapshot.nodeId !== "string" || snapshot.nodeId.trim() !== nodeId.trim())
    )
      throw new JenkinsRequestError("Log unavailable. Jenkins returned a different pipeline node.");
    return {
      ...snapshot,
      consoleUrl: this.resolveTrustedFlowNodeConsoleUrl(buildUrl, snapshot.consoleUrl)
    };
  }

  async getFlowNodeDetails(buildUrl: string, nodeId: string): Promise<JenkinsWorkflowStage> {
    const url = this.buildFlowNodeDescribeUrl(buildUrl, nodeId);
    return this.context.requestJson<JenkinsWorkflowStage>(url);
  }

  async getFlowNodeLogHtmlProgressive(
    buildUrl: string,
    nodeId: string,
    start: number,
    annotator?: string
  ): Promise<JenkinsProgressiveConsoleHtml> {
    const { consoleUrl } = await this.getFlowNodeLog(buildUrl, nodeId);
    if (!consoleUrl) {
      throw new JenkinsRequestError("Flow node console URL is unavailable.", 404);
    }
    return this.consoleClient.getConsoleHtmlProgressive(consoleUrl, start, annotator);
  }

  async getLastFailedBuild(jobUrl: string): Promise<JenkinsBuild | undefined> {
    return this.getBuildPermalink(jobUrl, "lastFailedBuild");
  }

  async getBuildPermalink(
    jobUrl: string,
    permalink: JenkinsBuildPermalink
  ): Promise<JenkinsBuild | undefined> {
    if (!isJenkinsBuildPermalink(permalink)) {
      throw new Error(`Unsupported Jenkins build permalink: ${String(permalink)}`);
    }
    const url = buildApiUrlFromItem(jobUrl, `${permalink}[${BUILD_PERMALINK_FIELDS}]`);
    const response =
      await this.context.requestJson<Partial<Record<JenkinsBuildPermalink, JenkinsBuild | null>>>(
        url
      );
    return response[permalink] ?? undefined;
  }

  async triggerBuild(
    jobUrl: string,
    options: JenkinsBuildTriggerOptions,
    isCurrent?: () => boolean
  ): Promise<{ queueLocation?: string }> {
    if (options.mode === "buildWithParameters") {
      const prepared = options.prepared ?? { hasParameters: false };
      const hasParams = prepared.hasParameters;
      const allowEmptyParams = options.allowEmptyParams === true;
      if (!hasParams && !allowEmptyParams) {
        return this.triggerParameterlessBuild(jobUrl, isCurrent);
      }
      const url = buildActionUrl(jobUrl, "buildWithParameters");
      const request = prepared.request;
      try {
        const response = request
          ? await this.context.requestPostWithCrumbRaw(
              url,
              request.body,
              request.headers,
              isCurrent
            )
          : await this.context.requestPostWithCrumb(url, undefined, isCurrent);
        return { queueLocation: response.location };
      } catch (error) {
        if (
          allowEmptyParams &&
          !hasParams &&
          error instanceof JenkinsRequestError &&
          (error.statusCode === 400 || error.statusCode === 404)
        ) {
          return this.triggerParameterlessBuild(jobUrl, isCurrent);
        }
        throw error;
      }
    }
    return this.triggerParameterlessBuild(jobUrl, isCurrent);
  }

  async stopBuild(buildUrl: string, isCurrent?: () => boolean): Promise<void> {
    const url = buildActionUrl(buildUrl, "stop");
    await this.context.requestVoidWithCrumb(url, undefined, isCurrent);
  }

  /** Pipeline-only: Jenkins' "forcibly terminate running steps" link. */
  async terminateBuild(buildUrl: string, isCurrent?: () => boolean): Promise<void> {
    const url = buildActionUrl(buildUrl, "term");
    await this.context.requestVoidWithCrumb(url, undefined, isCurrent);
  }

  /** Pipeline-only: Jenkins' "forcibly kill entire build" link. */
  async killBuild(buildUrl: string, isCurrent?: () => boolean): Promise<void> {
    const url = buildActionUrl(buildUrl, "kill");
    await this.context.requestVoidWithCrumb(url, undefined, isCurrent);
  }

  async getBuildStopState(buildUrl: string): Promise<JenkinsBuildStopState> {
    const url = buildApiUrlFromItem(buildUrl, BUILD_STOP_STATE_TREE);
    const response = await this.context.requestJson<{
      _class?: unknown;
      number?: number;
      queueId?: number;
      building?: unknown;
      result?: unknown;
    }>(url);
    return {
      ...(response.number !== undefined && { number: response.number }),
      ...(response.queueId !== undefined && { queueId: response.queueId }),
      className: typeof response._class === "string" ? response._class : undefined,
      building: response.building === true,
      result: typeof response.result === "string" ? response.result : undefined
    };
  }

  async deleteBuild(buildUrl: string, isCurrent?: () => boolean): Promise<void> {
    const url = buildActionUrl(buildUrl, "doDelete");
    await this.context.requestVoidWithCrumb(url, undefined, isCurrent);
  }

  /** Flips Jenkins' keep-forever flag; callers must read the current state first. */
  async toggleBuildKeepLog(buildUrl: string, isCurrent?: () => boolean): Promise<void> {
    const url = buildActionUrl(buildUrl, "toggleLogKeep");
    await this.context.requestVoidWithCrumb(url, undefined, isCurrent);
  }

  async submitBuildDescription(
    buildUrl: string,
    description: string,
    isCurrent?: () => boolean
  ): Promise<void> {
    const url = buildActionUrl(buildUrl, "submitDescription");
    const body = `description=${encodeURIComponent(description)}`;
    await this.context.requestPostWithCrumbRaw(url, body, FORM_CONTENT_HEADERS, isCurrent);
  }

  /**
   * Jenkins' build configSubmit sets the display name and description together,
   * so callers must pass the current description to keep it unchanged.
   */
  async submitBuildDisplayName(
    buildUrl: string,
    displayName: string,
    description: string,
    isCurrent?: () => boolean
  ): Promise<void> {
    const url = buildActionUrl(buildUrl, "configSubmit");
    const body = `json=${encodeURIComponent(JSON.stringify({ displayName, description }))}`;
    await this.context.requestPostWithCrumbRaw(url, body, FORM_CONTENT_HEADERS, isCurrent);
  }

  async quickReplayBuild(buildUrl: string, isCurrent?: () => boolean): Promise<void> {
    const url = buildActionUrl(buildUrl, "replay/rebuild");
    await this.context.requestVoidWithCrumb(url, undefined, isCurrent);
  }

  async getReplayDefinition(buildUrl: string): Promise<JenkinsReplayDefinition> {
    return this.replayClient.getReplayDefinition(buildUrl);
  }

  async runReplay(
    buildUrl: string,
    payload: JenkinsReplaySubmissionPayload,
    isCurrent?: () => boolean
  ): Promise<JenkinsReplayResult> {
    return this.replayClient.runReplay(buildUrl, payload, isCurrent);
  }

  async rebuildBuild(buildUrl: string, isCurrent?: () => boolean): Promise<void> {
    // The rebuild plugin expects a trailing slash for POSTs and supports the
    // `autorebuild` parameter to bypass the parameter entry page.
    const url = buildActionUrl(buildUrl, "rebuild/");
    await this.context.requestVoidWithCrumb(url, REBUILD_AUTOREBUILD_BODY, isCurrent);
  }

  async getRestartFromStageInfo(buildUrl: string): Promise<JenkinsRestartFromStageInfo> {
    return this.restartFromStageClient.getRestartFromStageInfo(buildUrl);
  }

  async restartPipelineFromStage(buildUrl: string, stageName: string): Promise<void> {
    await this.restartFromStageClient.restartPipelineFromStage(buildUrl, stageName);
  }

  async proceedInput(
    buildUrl: string,
    inputId: string,
    options?: JenkinsInputProceedOptions
  ): Promise<void> {
    await this.pendingInputClient.proceedInput(buildUrl, inputId, options);
  }

  async abortInput(
    buildUrl: string,
    inputId: string,
    abortUrl?: string,
    isCurrent?: () => boolean
  ): Promise<void> {
    await this.pendingInputClient.abortInput(
      buildUrl,
      inputId,
      abortUrl,
      ...(isCurrent ? [isCurrent] : [])
    );
  }

  private async triggerParameterlessBuild(
    jobUrl: string,
    isCurrent?: () => boolean
  ): Promise<{ queueLocation?: string }> {
    const url = buildActionUrl(jobUrl, "build");
    const response = await this.context.requestPostWithCrumb(url, undefined, isCurrent);
    return { queueLocation: response.location };
  }

  private buildFlowNodeLogUrl(buildUrl: string, nodeId: string): string {
    return buildActionUrl(
      buildUrl,
      `execution/node/${encodeURIComponent(nodeId.trim())}/wfapi/log`
    );
  }

  private buildFlowNodeDescribeUrl(buildUrl: string, nodeId: string): string {
    return buildActionUrl(
      buildUrl,
      `execution/node/${encodeURIComponent(nodeId.trim())}/wfapi/describe`
    );
  }

  private resolveTrustedFlowNodeConsoleUrl(
    buildUrl: string,
    consoleUrl: string | undefined
  ): string | undefined {
    return consoleUrl
      ? resolveTrustedJenkinsUrl(this.context.baseUrl, consoleUrl, ensureTrailingSlash(buildUrl))
      : undefined;
  }
}
