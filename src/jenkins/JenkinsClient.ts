import type {
  JenkinsBuildListOptions,
  JenkinsBuildTriggerOptions
} from "./client/JenkinsBuildsApi";
import { JenkinsBuildsApi } from "./client/JenkinsBuildsApi";
import type {
  EnvironmentProbeId,
  EnvironmentProbeResponse
} from "./client/JenkinsEnvironmentDiagnosticsApi";
import { JenkinsEnvironmentDiagnosticsApi } from "./client/JenkinsEnvironmentDiagnosticsApi";
import { JenkinsHttpClient } from "./client/JenkinsHttpClient";
import { JenkinsIndexingApi } from "./client/JenkinsIndexingApi";
import { JenkinsJobsApi } from "./client/JenkinsJobsApi";
import { JenkinsNodesApi } from "./client/JenkinsNodesApi";
import { JenkinsPipelineSyntaxApi } from "./client/JenkinsPipelineSyntaxApi";
import { JenkinsPipelineValidationApi } from "./client/JenkinsPipelineValidationApi";
import { JenkinsQueueApi } from "./client/JenkinsQueueApi";
import { JenkinsRelationshipsApi } from "./client/JenkinsRelationshipsApi";
import { JenkinsWorkspaceApi } from "./client/JenkinsWorkspaceApi";
import { JenkinsCoverageApi } from "./coverage/JenkinsCoverageApi";
import type {
  JenkinsCoverageOverview,
  JenkinsModifiedCoverageFile
} from "./coverage/JenkinsCoverageTypes";
import type { JenkinsIndexingLog, JenkinsIndexingLogOptions } from "./JenkinsIndexingTypes";
import type { JenkinsTestReportOptions } from "./JenkinsTestReportOptions";
import type { NodeAgentLogOptions, NodeAgentLogResult } from "./NodeManagement";
import type { JenkinsBufferResponse, JenkinsStreamResponse } from "./request";
import type {
  JenkinsArtifact,
  JenkinsBuild,
  JenkinsBuildDetails,
  JenkinsBuildDetailsOptions,
  JenkinsBuildPermalink,
  JenkinsBuildStopState,
  JenkinsClientOptions,
  JenkinsConsoleText,
  JenkinsConsoleTextTail,
  JenkinsFlowNodeLog,
  JenkinsInputProceedOptions,
  JenkinsJob,
  JenkinsJobKind,
  JenkinsModeCreateKind,
  JenkinsMultibranchCreateOptions,
  JenkinsNode,
  JenkinsNodeDetails,
  JenkinsParameterDefinition,
  JenkinsPendingInputAction,
  JenkinsProgressiveConsoleHtml,
  JenkinsProgressiveConsoleText,
  JenkinsQueueItem,
  JenkinsReplayDefinition,
  JenkinsReplayResult,
  JenkinsReplaySubmissionPayload,
  JenkinsRestartFromStageInfo,
  JenkinsTestReport,
  JenkinsView,
  JenkinsWorkflowRun,
  JenkinsWorkflowStage,
  JenkinsWorkspaceEntry,
  ScanMultibranchResult
} from "./types";

export type { JenkinsBuildTriggerOptions } from "./client/JenkinsBuildsApi";
export type { JenkinsTestReportOptions } from "./JenkinsTestReportOptions";
export type {
  JenkinsArtifact,
  JenkinsBuild,
  JenkinsBuildCause,
  JenkinsBuildDetails,
  JenkinsClientOptions,
  JenkinsConsoleText,
  JenkinsConsoleTextTail,
  JenkinsFlowNodeLog,
  JenkinsInputProceedOptions,
  JenkinsJob,
  JenkinsJobKind,
  JenkinsModeCreateKind,
  JenkinsMultibranchCreateOptions,
  JenkinsNode,
  JenkinsNodeDetails,
  JenkinsParameterDefinition,
  JenkinsPendingInputAction,
  JenkinsPendingInputParameterDefinition,
  JenkinsProgressiveConsoleHtml,
  JenkinsProgressiveConsoleText,
  JenkinsQueueItem,
  JenkinsReplayDefinition,
  JenkinsReplayResult,
  JenkinsReplaySubmissionPayload,
  JenkinsRestartFromStageInfo,
  JenkinsTestReport,
  JenkinsView,
  JenkinsWorkflowRun,
  JenkinsWorkflowStage,
  JenkinsWorkspaceEntry,
  ScanMultibranchResult
} from "./types";

/** Members the data layer calls on a client resolved per environment. */
export type JenkinsBuildPermalinkClientSurface = Pick<JenkinsClient, "getBuildPermalink">;

/** Stop escalation calls these methods through the environment-resolved client adapter. */
export type JenkinsBuildStopClientSurface = Pick<
  JenkinsBuildsApi,
  "terminateBuild" | "killBuild" | "getBuildStopState"
>;

export class JenkinsClient
  implements JenkinsBuildPermalinkClientSurface, JenkinsBuildStopClientSurface
{
  private readonly diagnosticsApi: JenkinsEnvironmentDiagnosticsApi;
  private readonly buildsApi: JenkinsBuildsApi;
  private readonly relationshipsApi: JenkinsRelationshipsApi;
  private readonly jobsApi: JenkinsJobsApi;
  private readonly indexingApi: JenkinsIndexingApi;
  private readonly nodesApi: JenkinsNodesApi;
  private readonly queueApi: JenkinsQueueApi;
  private readonly pipelineValidationApi: JenkinsPipelineValidationApi;
  private readonly pipelineSyntaxApi: JenkinsPipelineSyntaxApi;
  private readonly workspaceApi: JenkinsWorkspaceApi;
  private readonly coverageApi: JenkinsCoverageApi;

  constructor(options: JenkinsClientOptions) {
    const httpClient = new JenkinsHttpClient(options);
    this.diagnosticsApi = new JenkinsEnvironmentDiagnosticsApi(options);
    this.jobsApi = new JenkinsJobsApi(httpClient);
    this.indexingApi = new JenkinsIndexingApi(httpClient);
    this.buildsApi = new JenkinsBuildsApi(httpClient);
    this.relationshipsApi = new JenkinsRelationshipsApi(httpClient);
    this.nodesApi = new JenkinsNodesApi(httpClient);
    this.queueApi = new JenkinsQueueApi(httpClient);
    this.pipelineValidationApi = new JenkinsPipelineValidationApi(httpClient);
    this.pipelineSyntaxApi = new JenkinsPipelineSyntaxApi(httpClient);
    this.workspaceApi = new JenkinsWorkspaceApi(httpClient);
    this.coverageApi = new JenkinsCoverageApi(httpClient);
  }

  async probeEnvironment(
    id: EnvironmentProbeId,
    signal: AbortSignal
  ): Promise<EnvironmentProbeResponse> {
    return this.diagnosticsApi.probe(id, signal);
  }

  // Fallow cannot resolve calls made after clients cross provider and data-operation boundaries.
  // Keep exemptions local so every other facade method remains subject to dead-member analysis.
  // fallow-ignore-next-line unused-class-member
  async getRootJobs(): Promise<JenkinsJob[]> {
    return this.jobsApi.getRootJobs();
  }

  // fallow-ignore-next-line unused-class-member
  async getViews(): Promise<JenkinsView[]> {
    return this.jobsApi.getViews();
  }

  // fallow-ignore-next-line unused-class-member
  async getFolderJobs(folderUrl: string, signal?: AbortSignal): Promise<JenkinsJob[]> {
    return this.jobsApi.getFolderJobs(folderUrl, signal);
  }

  // fallow-ignore-next-line unused-class-member
  async getFolderJobsInView(folderUrl: string, viewUrl: string): Promise<JenkinsJob[]> {
    return this.jobsApi.getFolderJobsInView(folderUrl, viewUrl);
  }

  // fallow-ignore-next-line unused-class-member
  async getViewJobs(viewUrl: string): Promise<JenkinsJob[]> {
    return this.jobsApi.getViewJobs(viewUrl);
  }

  // fallow-ignore-next-line unused-class-member
  async getJob(jobUrl: string, signal?: AbortSignal): Promise<JenkinsJob> {
    return this.jobsApi.getJob(jobUrl, signal);
  }

  // fallow-ignore-next-line unused-class-member -- invoked through the data-operation client provider
  async getNextBuildNumber(jobUrl: string): Promise<number> {
    return this.jobsApi.getNextBuildNumber(jobUrl);
  }

  async getBuilds(
    jobUrl: string,
    limit = 20,
    options?: JenkinsBuildListOptions
  ): Promise<JenkinsBuild[]> {
    return this.buildsApi.getBuilds(jobUrl, limit, options);
  }

  getComparisonPredecessor(buildUrl: string, signal?: AbortSignal) {
    return this.buildsApi.getComparisonPredecessor(buildUrl, signal);
  }

  async getBuildDetails(
    buildUrl: string,
    options?: JenkinsBuildDetailsOptions & { managementOnly?: boolean }
  ): Promise<JenkinsBuildDetails> {
    return this.buildsApi.getBuildDetails(buildUrl, options);
  }

  // fallow-ignore-next-line unused-class-member -- invoked through the data-operation client provider
  async getDownstreamProjects(
    jobUrl: string,
    limit?: number,
    beforeRequest?: () => void,
    signal?: AbortSignal
  ): Promise<JenkinsJob[]> {
    return this.relationshipsApi.getDownstreamProjects(jobUrl, limit, beforeRequest, signal);
  }

  // fallow-ignore-next-line unused-class-member -- invoked through the data-operation client provider
  async getRelationshipJobs(
    parentUrl: string,
    limit: number,
    beforeRequest?: () => void,
    signal?: AbortSignal
  ): Promise<JenkinsJob[]> {
    return this.relationshipsApi.getRelationshipJobs(parentUrl, limit, beforeRequest, signal);
  }

  async getRelationshipBuilds(
    jobUrl: string,
    offset: number,
    limit: number,
    beforeRequest?: () => void,
    signal?: AbortSignal
  ): Promise<JenkinsBuild[]> {
    return this.relationshipsApi.getRelationshipBuilds(
      jobUrl,
      offset,
      limit,
      beforeRequest,
      signal
    );
  }

  async getBuildArtifacts(buildUrl: string): Promise<JenkinsArtifact[]> {
    return this.buildsApi.getBuildArtifacts(buildUrl);
  }

  async getConsoleText(buildUrl: string, maxChars?: number): Promise<JenkinsConsoleText> {
    return this.buildsApi.getConsoleText(buildUrl, maxChars);
  }

  async getConsoleTextHead(
    buildUrl: string,
    maxBytes: number,
    signal?: AbortSignal
  ): Promise<JenkinsConsoleText> {
    return this.buildsApi.getConsoleTextHead(buildUrl, maxBytes, signal);
  }

  async getConsoleTextTail(buildUrl: string, maxChars: number): Promise<JenkinsConsoleTextTail> {
    return this.buildsApi.getConsoleTextTail(buildUrl, maxChars);
  }

  async getConsoleTextProgressive(
    buildUrl: string,
    start: number,
    maxBytes?: number,
    signal?: AbortSignal
  ): Promise<JenkinsProgressiveConsoleText> {
    return this.buildsApi.getConsoleTextProgressive(buildUrl, start, maxBytes, signal);
  }

  async getConsoleHtmlProgressive(
    buildUrl: string,
    start: number,
    annotator?: string
  ): Promise<JenkinsProgressiveConsoleHtml> {
    return this.buildsApi.getConsoleHtmlProgressive(buildUrl, start, annotator);
  }

  async getFlowNodeLog(buildUrl: string, nodeId: string): Promise<JenkinsFlowNodeLog> {
    return this.buildsApi.getFlowNodeLog(buildUrl, nodeId);
  }

  async getFlowNodeDetails(buildUrl: string, nodeId: string): Promise<JenkinsWorkflowStage> {
    return this.buildsApi.getFlowNodeDetails(buildUrl, nodeId);
  }

  async getFlowNodeLogHtmlProgressive(
    buildUrl: string,
    nodeId: string,
    start: number,
    annotator?: string
  ): Promise<JenkinsProgressiveConsoleHtml> {
    return this.buildsApi.getFlowNodeLogHtmlProgressive(buildUrl, nodeId, start, annotator);
  }

  async getLastFailedBuild(jobUrl: string): Promise<JenkinsBuild | undefined> {
    return this.buildsApi.getLastFailedBuild(jobUrl);
  }

  async getBuildPermalink(
    jobUrl: string,
    permalink: JenkinsBuildPermalink
  ): Promise<JenkinsBuild | undefined> {
    return this.buildsApi.getBuildPermalink(jobUrl, permalink);
  }

  async getTestReport(
    buildUrl: string,
    options?: JenkinsTestReportOptions
  ): Promise<JenkinsTestReport> {
    return this.buildsApi.getTestReport(buildUrl, options);
  }

  async getWorkflowRun(buildUrl: string, signal?: AbortSignal): Promise<JenkinsWorkflowRun> {
    return this.buildsApi.getWorkflowRun(buildUrl, signal);
  }

  async discoverCoverageActionPath(buildUrl: string): Promise<string | undefined> {
    return this.coverageApi.discoverCoverageActionPath(buildUrl);
  }

  async getCoverageOverview(
    buildUrl: string,
    actionPath?: string
  ): Promise<JenkinsCoverageOverview | undefined> {
    return this.coverageApi.getCoverageOverview(buildUrl, actionPath);
  }

  async getModifiedCoverageFiles(
    buildUrl: string,
    actionPath?: string
  ): Promise<JenkinsModifiedCoverageFile[] | undefined> {
    return this.coverageApi.getModifiedCoverageFiles(buildUrl, actionPath);
  }

  // fallow-ignore-next-line unused-class-member
  async getPendingInputActions(buildUrl: string): Promise<JenkinsPendingInputAction[]> {
    return this.buildsApi.getPendingInputActions(buildUrl);
  }

  async getArtifact(
    buildUrl: string,
    relativePath: string,
    options?: { maxBytes?: number }
  ): Promise<JenkinsBufferResponse> {
    return this.buildsApi.getArtifact(buildUrl, relativePath, options);
  }

  async getArtifactStream(
    buildUrl: string,
    relativePath: string,
    options?: { maxBytes?: number; signal?: AbortSignal }
  ): Promise<JenkinsStreamResponse> {
    return this.buildsApi.getArtifactStream(buildUrl, relativePath, options);
  }

  // fallow-ignore-next-line unused-class-member -- invoked through the data-operation client provider
  async getArtifactArchiveStream(
    buildUrl: string,
    options?: { maxBytes?: number; signal?: AbortSignal }
  ): Promise<JenkinsStreamResponse> {
    return this.buildsApi.getArtifactArchiveStream(buildUrl, options);
  }

  // fallow-ignore-next-line unused-class-member
  async getWorkspaceEntries(
    jobUrl: string,
    relativePath?: string
  ): Promise<JenkinsWorkspaceEntry[]> {
    return this.workspaceApi.getWorkspaceEntries(jobUrl, relativePath);
  }

  // fallow-ignore-next-line unused-class-member
  async getWorkspaceFile(
    jobUrl: string,
    relativePath: string,
    options?: { maxBytes?: number }
  ): Promise<JenkinsBufferResponse> {
    return this.workspaceApi.getWorkspaceFile(jobUrl, relativePath, options);
  }

  // fallow-ignore-next-line unused-class-member
  async getNodes(): Promise<JenkinsNode[]> {
    return this.nodesApi.getNodes();
  }

  // fallow-ignore-next-line unused-class-member
  async getNodeDetails(
    nodeUrl: string,
    options?: { detailLevel?: "basic" | "advanced" }
  ): Promise<JenkinsNodeDetails> {
    return this.nodesApi.getNodeDetails(nodeUrl, options);
  }

  // fallow-ignore-next-line unused-class-member
  async toggleNodeTemporarilyOffline(nodeUrl: string, offlineMessage?: string): Promise<void> {
    await this.nodesApi.toggleNodeTemporarilyOffline(nodeUrl, offlineMessage);
  }

  // fallow-ignore-next-line unused-class-member
  async launchNodeAgent(nodeUrl: string): Promise<void> {
    await this.nodesApi.launchNodeAgent(nodeUrl);
  }

  // fallow-ignore-next-line unused-class-member -- invoked through the data-operation client provider
  async getNodeConfigXml(nodeUrl: string): Promise<string> {
    return this.nodesApi.getNodeConfigXml(nodeUrl);
  }

  // fallow-ignore-next-line unused-class-member -- invoked through the data-operation client provider
  async updateNodeConfigXml(nodeUrl: string, xml: string): Promise<void> {
    return this.nodesApi.updateNodeConfigXml(nodeUrl, xml);
  }

  // fallow-ignore-next-line unused-class-member -- invoked through the data-operation client provider
  async disconnectNodeAgent(nodeUrl: string, reason?: string): Promise<void> {
    return this.nodesApi.disconnectNodeAgent(nodeUrl, reason);
  }

  async deleteNode(nodeUrl: string): Promise<void> {
    return this.nodesApi.deleteNode(nodeUrl);
  }

  // fallow-ignore-next-line unused-class-member -- invoked through the data-operation client provider
  async createNode(name: string, xml: string): Promise<void> {
    return this.nodesApi.createNode(name, xml);
  }

  // fallow-ignore-next-line unused-class-member -- invoked through the data-operation client provider
  async copyNode(sourceName: string, name: string): Promise<void> {
    return this.nodesApi.copyNode(sourceName, name);
  }

  // fallow-ignore-next-line unused-class-member -- invoked through the data-operation client provider
  async getNodeAgentLog(
    nodeUrl: string,
    options?: NodeAgentLogOptions
  ): Promise<NodeAgentLogResult> {
    return this.nodesApi.getNodeAgentLog(nodeUrl, options);
  }

  async getQueue(): Promise<JenkinsQueueItem[]> {
    return this.queueApi.getQueue();
  }

  async getQueueItem(id: number): Promise<JenkinsQueueItem> {
    return this.queueApi.getQueueItem(id);
  }

  // fallow-ignore-next-line unused-class-member
  classifyJob(job: JenkinsJob): JenkinsJobKind {
    return this.jobsApi.classifyJob(job);
  }

  async triggerBuild(
    jobUrl: string,
    options: JenkinsBuildTriggerOptions,
    isCurrent?: () => boolean
  ): Promise<{ queueLocation?: string }> {
    return this.buildsApi.triggerBuild(jobUrl, options, isCurrent);
  }

  async stopBuild(buildUrl: string, isCurrent?: () => boolean): Promise<void> {
    await this.buildsApi.stopBuild(buildUrl, isCurrent);
  }

  async terminateBuild(buildUrl: string, isCurrent?: () => boolean): Promise<void> {
    await this.buildsApi.terminateBuild(buildUrl, isCurrent);
  }

  async killBuild(buildUrl: string, isCurrent?: () => boolean): Promise<void> {
    await this.buildsApi.killBuild(buildUrl, isCurrent);
  }

  async getBuildStopState(buildUrl: string): Promise<JenkinsBuildStopState> {
    return this.buildsApi.getBuildStopState(buildUrl);
  }

  async deleteBuild(buildUrl: string, isCurrent?: () => boolean): Promise<void> {
    await this.buildsApi.deleteBuild(buildUrl, isCurrent);
  }

  async toggleBuildKeepLog(buildUrl: string, isCurrent?: () => boolean): Promise<void> {
    await this.buildsApi.toggleBuildKeepLog(buildUrl, isCurrent);
  }

  async submitBuildDescription(
    buildUrl: string,
    description: string,
    isCurrent?: () => boolean
  ): Promise<void> {
    await this.buildsApi.submitBuildDescription(buildUrl, description, isCurrent);
  }

  async submitBuildDisplayName(
    buildUrl: string,
    displayName: string,
    description: string,
    isCurrent?: () => boolean
  ): Promise<void> {
    await this.buildsApi.submitBuildDisplayName(buildUrl, displayName, description, isCurrent);
  }

  async quickReplayBuild(buildUrl: string, isCurrent?: () => boolean): Promise<void> {
    await this.buildsApi.quickReplayBuild(buildUrl, isCurrent);
  }

  async getReplayDefinition(buildUrl: string): Promise<JenkinsReplayDefinition> {
    return this.buildsApi.getReplayDefinition(buildUrl);
  }

  async runReplay(
    buildUrl: string,
    payload: JenkinsReplaySubmissionPayload,
    isCurrent?: () => boolean
  ): Promise<JenkinsReplayResult> {
    return this.buildsApi.runReplay(buildUrl, payload, isCurrent);
  }

  async rebuildBuild(buildUrl: string, isCurrent?: () => boolean): Promise<void> {
    await this.buildsApi.rebuildBuild(buildUrl, isCurrent);
  }

  async getRestartFromStageInfo(buildUrl: string): Promise<JenkinsRestartFromStageInfo> {
    return this.buildsApi.getRestartFromStageInfo(buildUrl);
  }

  async restartPipelineFromStage(buildUrl: string, stageName: string): Promise<void> {
    await this.buildsApi.restartPipelineFromStage(buildUrl, stageName);
  }

  // fallow-ignore-next-line unused-class-member
  async proceedInput(
    buildUrl: string,
    inputId: string,
    options?: JenkinsInputProceedOptions
  ): Promise<void> {
    await this.buildsApi.proceedInput(buildUrl, inputId, options);
  }

  // fallow-ignore-next-line unused-class-member
  async abortInput(
    buildUrl: string,
    inputId: string,
    abortUrl?: string,
    isCurrent?: () => boolean
  ): Promise<void> {
    await this.buildsApi.abortInput(buildUrl, inputId, abortUrl, ...(isCurrent ? [isCurrent] : []));
  }

  // fallow-ignore-next-line unused-class-member
  async getJobParameters(
    jobUrl: string,
    inspection?: { signal: AbortSignal }
  ): Promise<JenkinsParameterDefinition[]> {
    return this.jobsApi.getJobParameters(jobUrl, inspection);
  }

  // fallow-ignore-next-line unused-class-member
  async getJobConfigXml(jobUrl: string): Promise<string> {
    return this.jobsApi.getJobConfigXml(jobUrl);
  }

  // fallow-ignore-next-line unused-class-member
  async updateJobConfigXml(jobUrl: string, xml: string): Promise<void> {
    await this.jobsApi.updateJobConfigXml(jobUrl, xml);
  }

  async cancelQueueItem(id: number, isCurrent?: () => boolean): Promise<void> {
    await this.queueApi.cancelQueueItem(id, isCurrent);
  }

  async enableJob(jobUrl: string): Promise<void> {
    await this.jobsApi.enableJob(jobUrl);
  }

  async disableJob(jobUrl: string): Promise<void> {
    await this.jobsApi.disableJob(jobUrl);
  }

  // fallow-ignore-next-line unused-class-member -- called through the runtime client's structural interface
  async getMultibranchScanLog(
    folderUrl: string,
    options?: JenkinsIndexingLogOptions
  ): Promise<JenkinsIndexingLog> {
    return this.indexingApi.getMultibranchScanLog(folderUrl, options);
  }

  async scanMultibranch(folderUrl: string): Promise<ScanMultibranchResult> {
    return this.jobsApi.scanMultibranch(folderUrl);
  }

  async renameJob(jobUrl: string, newName: string): Promise<{ newUrl: string }> {
    return this.jobsApi.renameJob(jobUrl, newName);
  }

  async deleteJob(jobUrl: string): Promise<void> {
    await this.jobsApi.deleteJob(jobUrl);
  }

  async copyJob(
    parentUrl: string,
    sourceName: string,
    newName: string
  ): Promise<{ newUrl: string }> {
    return this.jobsApi.copyJob(parentUrl, sourceName, newName);
  }

  async createItem(
    kind: JenkinsModeCreateKind,
    parentUrl: string,
    newName: string
  ): Promise<{ newUrl: string }> {
    return this.jobsApi.createItem(kind, parentUrl, newName);
  }

  async createMultibranchPipeline(
    parentUrl: string,
    newName: string,
    options: JenkinsMultibranchCreateOptions
  ): Promise<{ newUrl: string }> {
    return this.jobsApi.createMultibranchPipeline(parentUrl, newName, options);
  }

  // fallow-ignore-next-line unused-class-member
  async validateDeclarativeJenkinsfile(jenkinsfileText: string): Promise<string> {
    return this.pipelineValidationApi.validateDeclarative(jenkinsfileText);
  }

  // fallow-ignore-next-line unused-class-member
  async fetchPipelineSyntaxGdsl(): Promise<string> {
    return this.pipelineSyntaxApi.fetchGdsl();
  }
}
