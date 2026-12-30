import type {
  BuildActionGuard,
  BuildRunExpectation
} from "../shared/build/BuildCompletionEvidence";
import type { BuildParameterPayload } from "./BuildParameterRequests";
import type {
  DownstreamBuildSearchOptions,
  DownstreamBuildSearchResult
} from "./BuildRelationships";
import type {
  JenkinsCoverageOverview,
  JenkinsModifiedCoverageFile
} from "./coverage/JenkinsCoverageTypes";
import { JenkinsBuildDataOperations } from "./data/JenkinsBuildDataOperations";
import { JenkinsBuildRelationships } from "./data/JenkinsBuildRelationships";
import {
  JenkinsCoverageDataOperations,
  type JenkinsCoverageRequestOptions
} from "./data/JenkinsCoverageDataOperations";
import { JenkinsDataRuntimeContext } from "./data/JenkinsDataRuntimeContext";
import type {
  BuildMutationGuard,
  BuildStopEscalationResult,
  ConsoleTextResult,
  ConsoleTextTailResult,
  FlowNodeDetailsResult,
  FlowNodeLogResult,
  JenkinsBuildManagementState,
  JenkinsJobCollectionRequest,
  JenkinsJobFetchOptions,
  JenkinsJobInfo,
  JenkinsNodeInfo,
  JenkinsQueueItemInfo,
  JenkinsViewInfo,
  JobParameter,
  JobSearchEntry,
  JobSearchOptions,
  PendingInputAction,
  PendingInputSummary,
  ProgressiveConsoleHtmlResult,
  ProgressiveConsoleTextResult
} from "./data/JenkinsDataTypes";
import { JenkinsJobDataOperations } from "./data/JenkinsJobDataOperations";
import { JenkinsJobIndex } from "./data/JenkinsJobIndex";
import type { NodeLaunchResult, NodeOfflineToggleResult } from "./data/JenkinsNodeDataOperations";
import { JenkinsNodeDataOperations } from "./data/JenkinsNodeDataOperations";
import { JenkinsPendingInputDataOperations } from "./data/JenkinsPendingInputDataOperations";
import { JenkinsQueueAndJobManagementOperations } from "./data/JenkinsQueueAndJobManagementOperations";
import type { WatchedJobChanges } from "./data/WatchedJobChanges";
import type {
  JenkinsArtifact,
  JenkinsBuild,
  JenkinsBuildDetails,
  JenkinsInputProceedOptions,
  JenkinsJob,
  JenkinsModeCreateKind,
  JenkinsMultibranchCreateOptions,
  JenkinsNodeDetails,
  JenkinsQueueItem,
  JenkinsRestartFromStageInfo,
  JenkinsWorkflowRun,
  JenkinsWorkspaceEntry,
  ScanMultibranchResult
} from "./JenkinsClient";
import type { JenkinsClientProvider } from "./JenkinsClientProvider";
import type {
  BuildListFetchOptions,
  JenkinsDataServiceOptions
} from "./JenkinsDataServiceContracts";
import type {
  JenkinsArtifactRetrievalRuntimeSurface,
  JenkinsBuildInspectionRuntimeSurface,
  JenkinsBuildManagementRuntimeSurface,
  JenkinsBuildPermalinkRuntimeSurface,
  JenkinsBuildRelationshipsRuntimeSurface,
  JenkinsCoverageRuntimeSurface,
  JenkinsJobStateRuntimeSurface,
  JenkinsPendingInputApprovalRuntimeSurface,
  JenkinsPipelineRestartRuntimeSurface
} from "./JenkinsDataServiceRuntimeSurfaces";
import type { JenkinsEnvironmentRef } from "./JenkinsEnvironmentRef";
import type { JenkinsIndexingLog, JenkinsIndexingLogOptions } from "./JenkinsIndexingTypes";
import type { JenkinsTestReportOptions } from "./JenkinsTestReportOptions";
import type {
  NodeAgentLogOptions,
  NodeAgentLogResult,
  NodeConfiguration,
  NodeCreateInput,
  NodeCreationResult,
  NodeLabelsUpdateResult
} from "./NodeManagement";
import type { JenkinsBufferResponse, JenkinsStreamResponse } from "./request";
import type {
  JenkinsBuildDetailsOptions,
  JenkinsBuildPermalink,
  JenkinsBuildStopState,
  JenkinsReplayDefinition,
  JenkinsReplayResult,
  JenkinsReplaySubmissionPayload,
  JenkinsTestReport
} from "./types";

export type { BuildParameterPayload } from "./BuildParameterRequests";
export type {
  BuildStopEscalationResult,
  JenkinsBuildManagementState,
  JenkinsJobCollectionRequest,
  JenkinsJobInfo,
  JenkinsNodeInfo,
  JenkinsQueueItemInfo,
  JenkinsViewInfo,
  JobParameter,
  JobPathSegment,
  JobSearchEntry,
  JobSearchOptions,
  PendingInputAction,
  PendingInputSummary
} from "./data/JenkinsDataTypes";
export { CancellationError } from "./errors";
export type { BuildListFetchOptions } from "./JenkinsDataServiceContracts";
export type {
  JenkinsBuildPermalink,
  JenkinsInputParameterSubmission,
  JenkinsReplayDefinition,
  JenkinsReplayResult,
  JenkinsReplaySubmissionPayload
} from "./types";

/**
 * Stable Jenkins data façade. Each method delegates to the operation object
 * that owns the corresponding Jenkins endpoints.
 */
export class JenkinsDataService
  implements
    JenkinsArtifactRetrievalRuntimeSurface,
    JenkinsBuildInspectionRuntimeSurface,
    JenkinsBuildManagementRuntimeSurface,
    JenkinsBuildPermalinkRuntimeSurface,
    JenkinsBuildRelationshipsRuntimeSurface,
    JenkinsCoverageRuntimeSurface,
    JenkinsJobStateRuntimeSurface,
    JenkinsPendingInputApprovalRuntimeSurface,
    JenkinsPipelineRestartRuntimeSurface
{
  private readonly runtimeContext: JenkinsDataRuntimeContext;
  private readonly jobIndex: JenkinsJobIndex;
  private readonly buildRelationships: JenkinsBuildRelationships;
  private readonly buildOperations: JenkinsBuildDataOperations;
  private readonly coverageOperations: JenkinsCoverageDataOperations;
  private readonly pendingInputOperations: JenkinsPendingInputDataOperations;
  private readonly nodeOperations: JenkinsNodeDataOperations;
  private readonly jobOperations: JenkinsJobDataOperations;
  private readonly queueAndJobManagementOperations: JenkinsQueueAndJobManagementOperations;

  constructor(clientProvider: JenkinsClientProvider, options: JenkinsDataServiceOptions) {
    this.runtimeContext = new JenkinsDataRuntimeContext(clientProvider, options);
    this.jobIndex = new JenkinsJobIndex(this.runtimeContext.getCache(), clientProvider, () =>
      this.runtimeContext.getCacheTtlMs()
    );
    this.buildOperations = new JenkinsBuildDataOperations(this.runtimeContext);
    this.buildRelationships = new JenkinsBuildRelationships(this.runtimeContext);
    this.coverageOperations = new JenkinsCoverageDataOperations(this.runtimeContext);
    this.pendingInputOperations = new JenkinsPendingInputDataOperations(this.runtimeContext);
    this.nodeOperations = new JenkinsNodeDataOperations(
      this.runtimeContext,
      options.isCurrentController
    );
    this.jobOperations = new JenkinsJobDataOperations(this.runtimeContext);
    this.queueAndJobManagementOperations = new JenkinsQueueAndJobManagementOperations(
      this.runtimeContext
    );
  }

  // DiagnosticsDataSource calls this member through its structural service interface.
  // fallow-ignore-next-line unused-class-member
  createEnvironmentDiagnosticsClient(environment: JenkinsEnvironmentRef) {
    return this.runtimeContext.createEnvironmentDiagnosticsClient(environment);
  }

  clearCache(): void {
    this.runtimeContext.clearCache();
  }

  async invalidateWatchedJobs(
    environment: JenkinsEnvironmentRef,
    changes: WatchedJobChanges
  ): Promise<void> {
    const prefix = await this.runtimeContext.cachePrefix(environment);
    this.runtimeContext
      .getCache()
      .clearMatching((key) => key.startsWith(prefix) && changes.matches(key.slice(prefix.length)));
    this.jobIndex.updateWatchedJobs(`${prefix}job-index:`, changes);
  }

  clearCacheForEnvironment(environmentId: string): void {
    this.runtimeContext.clearCacheForEnvironment(environmentId);
  }

  updateCacheTtlMs(cacheTtlMs?: number): void {
    this.runtimeContext.setCacheTtlMs(cacheTtlMs);
  }

  getJob(
    environment: JenkinsEnvironmentRef,
    jobUrl: string,
    signal?: AbortSignal
  ): Promise<JenkinsJob> {
    return this.jobOperations.getJob(environment, jobUrl, signal);
  }

  // fallow-ignore-next-line unused-class-member -- invoked through BuildFollowUpDependencies.dataService
  getNextBuildNumber(environment: JenkinsEnvironmentRef, jobUrl: string): Promise<number> {
    return this.jobOperations.getNextBuildNumber(environment, jobUrl);
  }

  getJobInfo(
    environment: JenkinsEnvironmentRef,
    jobUrl: string,
    signal?: AbortSignal
  ): Promise<JenkinsJobInfo> {
    return this.jobOperations.getJobInfo(environment, jobUrl, signal);
  }

  getJobsForFolder(
    environment: JenkinsEnvironmentRef,
    folderUrl: string,
    options?: JenkinsJobFetchOptions
  ): Promise<JenkinsJobInfo[]> {
    return this.jobOperations.getJobsForFolder(environment, folderUrl, options);
  }

  getJobCollection(
    environment: JenkinsEnvironmentRef,
    request: JenkinsJobCollectionRequest
  ): Promise<JenkinsJobInfo[]> {
    return this.jobOperations.getJobCollection(environment, request);
  }

  getViewsForEnvironment(environment: JenkinsEnvironmentRef): Promise<JenkinsViewInfo[]> {
    return this.jobOperations.getViewsForEnvironment(environment);
  }

  getAllJobsForEnvironment(
    environment: JenkinsEnvironmentRef,
    options?: JobSearchOptions
  ): Promise<JobSearchEntry[]> {
    return this.jobIndex.getAllJobsForEnvironment(environment, options);
  }

  getMultibranchJobsForEnvironment(
    environment: JenkinsEnvironmentRef,
    options?: JobSearchOptions
  ): Promise<JobSearchEntry[]> {
    return this.jobIndex.getMultibranchJobsForEnvironment(environment, options);
  }

  iterateMultibranchJobsForEnvironment(
    environment: JenkinsEnvironmentRef,
    options?: JobSearchOptions
  ): AsyncIterable<JobSearchEntry[]> {
    return this.jobIndex.iterateMultibranchJobsForEnvironment(environment, options);
  }

  iterateJobsForEnvironment(
    environment: JenkinsEnvironmentRef,
    options?: JobSearchOptions
  ): AsyncIterable<JobSearchEntry[]> {
    return this.jobIndex.iterateJobsForEnvironment(environment, options);
  }

  getBuildsForJob(
    environment: JenkinsEnvironmentRef,
    jobUrl: string,
    limit: number,
    options?: BuildListFetchOptions
  ): Promise<JenkinsBuild[]> {
    return this.buildOperations.getBuildsForJob(environment, jobUrl, limit, options);
  }

  getComparisonPredecessor(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    signal?: AbortSignal
  ) {
    return this.buildOperations.getComparisonPredecessor(environment, buildUrl, signal);
  }

  getBuildDetails(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    options?: JenkinsBuildDetailsOptions & { bypassCache?: boolean }
  ): Promise<JenkinsBuildDetails> {
    return this.buildOperations.getBuildDetails(environment, buildUrl, options);
  }

  getDownstreamBuilds(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    options?: DownstreamBuildSearchOptions
  ): Promise<DownstreamBuildSearchResult> {
    return this.buildRelationships.getDownstreamBuilds(environment, buildUrl, options);
  }

  getBuildArtifacts(
    environment: JenkinsEnvironmentRef,
    buildUrl: string
  ): Promise<JenkinsArtifact[]> {
    return this.buildOperations.getBuildArtifacts(environment, buildUrl);
  }

  getWorkflowRun(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    run?: Pick<JenkinsBuildDetails, "queueId" | "result">,
    options?: { signal?: AbortSignal; bypassCache?: boolean }
  ): Promise<JenkinsWorkflowRun | undefined> {
    return this.buildOperations.getWorkflowRun(environment, buildUrl, run, options);
  }

  discoverCoverageActionPath(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    options?: JenkinsCoverageRequestOptions
  ): Promise<string | undefined> {
    return this.coverageOperations.discoverCoverageActionPath(environment, buildUrl, options);
  }

  getCoverageOverview(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    options?: JenkinsCoverageRequestOptions
  ): Promise<JenkinsCoverageOverview | undefined> {
    return this.coverageOperations.getCoverageOverview(environment, buildUrl, options);
  }

  getModifiedCoverageFiles(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    options?: JenkinsCoverageRequestOptions
  ): Promise<JenkinsModifiedCoverageFile[] | undefined> {
    return this.coverageOperations.getModifiedCoverageFiles(environment, buildUrl, options);
  }

  getPendingInputActions(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    options?: { mode?: "cached" | "refresh" }
  ): Promise<PendingInputAction[]> {
    return this.pendingInputOperations.getPendingInputActions(environment, buildUrl, options);
  }

  getPendingInputSummary(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    options?: { mode?: "cached" | "refresh"; maxAgeMs?: number }
  ): Promise<PendingInputSummary> {
    return this.pendingInputOperations.getPendingInputSummary(environment, buildUrl, options);
  }

  refreshPendingInputSummary(
    environment: JenkinsEnvironmentRef,
    buildUrl: string
  ): Promise<PendingInputSummary> {
    return this.pendingInputOperations.refreshPendingInputSummary(environment, buildUrl);
  }

  approveInput(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    inputId: string,
    options?: JenkinsInputProceedOptions
  ): Promise<void> {
    return this.pendingInputOperations.approveInput(environment, buildUrl, inputId, options);
  }

  rejectInput(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    inputId: string,
    abortUrl?: string,
    isCurrent?: () => boolean
  ): Promise<void> {
    return this.pendingInputOperations.rejectInput(
      environment,
      buildUrl,
      inputId,
      abortUrl,
      ...(isCurrent ? [isCurrent] : [])
    );
  }

  getArtifact(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    relativePath: string,
    options?: { maxBytes?: number }
  ): Promise<JenkinsBufferResponse> {
    return this.buildOperations.getArtifact(environment, buildUrl, relativePath, options);
  }

  getArtifactStream(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    relativePath: string,
    options?: { maxBytes?: number; signal?: AbortSignal }
  ): Promise<JenkinsStreamResponse> {
    return this.buildOperations.getArtifactStream(environment, buildUrl, relativePath, options);
  }

  getArtifactArchiveStream(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    options?: { maxBytes?: number; signal?: AbortSignal }
  ): Promise<JenkinsStreamResponse> {
    return this.buildOperations.getArtifactArchiveStream(environment, buildUrl, options);
  }

  async getWorkspaceEntries(
    environment: JenkinsEnvironmentRef,
    jobUrl: string,
    relativePath?: string
  ): Promise<JenkinsWorkspaceEntry[]> {
    const client = await this.runtimeContext.getClient(environment);
    return client.getWorkspaceEntries(jobUrl, relativePath);
  }

  async getWorkspaceFile(
    environment: JenkinsEnvironmentRef,
    jobUrl: string,
    relativePath: string,
    options?: { maxBytes?: number }
  ): Promise<JenkinsBufferResponse> {
    const client = await this.runtimeContext.getClient(environment);
    return client.getWorkspaceFile(jobUrl, relativePath, options);
  }

  getConsoleText(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    maxChars?: number
  ): Promise<ConsoleTextResult> {
    return this.buildOperations.getConsoleText(environment, buildUrl, maxChars);
  }

  getConsoleTextHead(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    maxBytes: number,
    signal?: AbortSignal
  ): Promise<ConsoleTextResult> {
    return this.buildOperations.getConsoleTextHead(environment, buildUrl, maxBytes, signal);
  }

  getConsoleTextTail(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    maxChars: number
  ): Promise<ConsoleTextTailResult> {
    return this.buildOperations.getConsoleTextTail(environment, buildUrl, maxChars);
  }

  getConsoleTextProgressive(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    start: number,
    maxBytes?: number,
    signal?: AbortSignal
  ): Promise<ProgressiveConsoleTextResult> {
    return this.buildOperations.getConsoleTextProgressive(
      environment,
      buildUrl,
      start,
      maxBytes,
      signal
    );
  }

  getConsoleHtmlProgressive(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    start: number,
    annotator?: string
  ): Promise<ProgressiveConsoleHtmlResult> {
    return this.buildOperations.getConsoleHtmlProgressive(environment, buildUrl, start, annotator);
  }

  getFlowNodeLog(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    nodeId: string
  ): Promise<FlowNodeLogResult | undefined> {
    return this.buildOperations.getFlowNodeLog(environment, buildUrl, nodeId);
  }

  getFlowNodeDetails(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    nodeId: string
  ): Promise<FlowNodeDetailsResult | undefined> {
    return this.buildOperations.getFlowNodeDetails(environment, buildUrl, nodeId);
  }

  getFlowNodeLogHtmlProgressive(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    nodeId: string,
    start: number,
    annotator?: string
  ): Promise<ProgressiveConsoleHtmlResult | undefined> {
    return this.buildOperations.getFlowNodeLogHtmlProgressive(
      environment,
      buildUrl,
      nodeId,
      start,
      annotator
    );
  }

  getLastFailedBuild(
    environment: JenkinsEnvironmentRef,
    jobUrl: string
  ): Promise<JenkinsBuild | undefined> {
    return this.buildOperations.getLastFailedBuild(environment, jobUrl);
  }

  getBuildPermalink(
    environment: JenkinsEnvironmentRef,
    jobUrl: string,
    permalink: JenkinsBuildPermalink
  ): Promise<JenkinsBuild | undefined> {
    return this.buildOperations.getBuildPermalink(environment, jobUrl, permalink);
  }

  getTestReport(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    options?: JenkinsTestReportOptions
  ): Promise<JenkinsTestReport | undefined> {
    return this.buildOperations.getTestReport(environment, buildUrl, options);
  }

  getNodes(
    environment: JenkinsEnvironmentRef,
    options?: { mode?: "cached" | "refresh" }
  ): Promise<JenkinsNodeInfo[]> {
    return this.nodeOperations.getNodes(environment, options);
  }

  getNodeDetails(
    environment: JenkinsEnvironmentRef,
    nodeUrl: string,
    options?: { mode?: "refresh"; detailLevel?: "basic" | "advanced" }
  ): Promise<JenkinsNodeDetails> {
    return this.nodeOperations.getNodeDetails(environment, nodeUrl, options);
  }

  setNodeTemporarilyOffline(
    environment: JenkinsEnvironmentRef,
    nodeUrl: string,
    targetOffline: boolean,
    reason?: string
  ): Promise<NodeOfflineToggleResult> {
    return this.nodeOperations.setNodeTemporarilyOffline(
      environment,
      nodeUrl,
      targetOffline,
      reason
    );
  }

  launchNodeAgent(environment: JenkinsEnvironmentRef, nodeUrl: string): Promise<NodeLaunchResult> {
    return this.nodeOperations.launchNodeAgent(environment, nodeUrl);
  }

  getNodeConfiguration(
    environment: JenkinsEnvironmentRef,
    nodeUrl: string
  ): Promise<NodeConfiguration> {
    return this.nodeOperations.getNodeConfiguration(environment, nodeUrl);
  }

  updateNodeLabels(
    environment: JenkinsEnvironmentRef,
    nodeUrl: string,
    labels: string,
    expectedLabels: string
  ): Promise<NodeLabelsUpdateResult> {
    return this.nodeOperations.updateNodeLabels(environment, nodeUrl, labels, expectedLabels);
  }

  disconnectNodeAgent(
    environment: JenkinsEnvironmentRef,
    nodeUrl: string,
    reason?: string
  ): Promise<{ status: "requested" | "no_change"; details: JenkinsNodeDetails }> {
    return this.nodeOperations.disconnectNodeAgent(environment, nodeUrl, reason);
  }

  checkNodeDeletion(
    environment: JenkinsEnvironmentRef,
    nodeUrl: string
  ): Promise<JenkinsNodeDetails> {
    return this.nodeOperations.checkNodeDeletion(environment, nodeUrl);
  }

  deleteNode(environment: JenkinsEnvironmentRef, nodeUrl: string): Promise<void> {
    return this.nodeOperations.deleteNode(environment, nodeUrl);
  }

  createNode(
    environment: JenkinsEnvironmentRef,
    input: NodeCreateInput
  ): Promise<NodeCreationResult> {
    return this.nodeOperations.createNode(environment, input);
  }

  copyNode(
    environment: JenkinsEnvironmentRef,
    sourceUrl: string,
    name: string
  ): Promise<NodeCreationResult> {
    return this.nodeOperations.copyNode(environment, sourceUrl, name);
  }

  getNodeAgentLog(
    environment: JenkinsEnvironmentRef,
    nodeUrl: string,
    options?: NodeAgentLogOptions
  ): Promise<NodeAgentLogResult> {
    return this.nodeOperations.getNodeAgentLog(environment, nodeUrl, options);
  }

  getQueueItems(environment: JenkinsEnvironmentRef): Promise<JenkinsQueueItemInfo[]> {
    return this.queueAndJobManagementOperations.getQueueItems(environment);
  }

  getQueueItem(environment: JenkinsEnvironmentRef, queueId: number): Promise<JenkinsQueueItem> {
    return this.queueAndJobManagementOperations.getQueueItem(environment, queueId);
  }

  getJobConfigXml(environment: JenkinsEnvironmentRef, jobUrl: string): Promise<string> {
    return this.jobOperations.getJobConfigXml(environment, jobUrl);
  }

  updateJobConfigXml(
    environment: JenkinsEnvironmentRef,
    jobUrl: string,
    xml: string
  ): Promise<void> {
    return this.jobOperations.updateJobConfigXml(environment, jobUrl, xml);
  }

  getJobParameters(
    environment: JenkinsEnvironmentRef,
    jobUrl: string,
    inspection?: { signal: AbortSignal; bypassCache?: boolean }
  ): Promise<JobParameter[]> {
    return this.jobOperations.getJobParameters(environment, jobUrl, inspection);
  }

  triggerBuild(
    environment: JenkinsEnvironmentRef,
    jobUrl: string,
    isCurrent?: () => boolean
  ): Promise<{ queueLocation?: string }> {
    return this.buildOperations.triggerBuild(environment, jobUrl, isCurrent);
  }

  triggerBuildWithParameters(
    environment: JenkinsEnvironmentRef,
    jobUrl: string,
    params?: URLSearchParams | BuildParameterPayload,
    options?: { allowEmptyParams?: boolean; isCurrent?: () => boolean }
  ): Promise<{ queueLocation?: string }> {
    return this.buildOperations.triggerBuildWithParameters(environment, jobUrl, params, options);
  }

  stopBuild(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    isCurrent?: () => boolean
  ): Promise<void> {
    return this.buildOperations.stopBuild(environment, buildUrl, isCurrent);
  }

  escalateBuildStop(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    step: "term" | "kill",
    isCurrent?: BuildActionGuard,
    expected?: BuildRunExpectation
  ): Promise<BuildStopEscalationResult> {
    return this.buildOperations.escalateBuildStop(environment, buildUrl, step, isCurrent, expected);
  }

  getBuildStopState(
    environment: JenkinsEnvironmentRef,
    buildUrl: string
  ): Promise<JenkinsBuildStopState> {
    return this.buildOperations.getBuildStopState(environment, buildUrl);
  }

  deleteBuild(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    options?: { releaseKeep?: boolean; active?: BuildMutationGuard }
  ): Promise<void> {
    return this.buildOperations.deleteBuild(environment, buildUrl, options);
  }

  setBuildKeepForever(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    keep: boolean,
    active?: BuildMutationGuard
  ): Promise<boolean> {
    return this.buildOperations.setBuildKeepForever(environment, buildUrl, keep, active);
  }

  setBuildDescription(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    description: string,
    active?: BuildMutationGuard
  ): Promise<void> {
    return this.buildOperations.setBuildDescription(environment, buildUrl, description, active);
  }

  setBuildDisplayName(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    displayName: string,
    active?: BuildMutationGuard
  ): Promise<void> {
    return this.buildOperations.setBuildDisplayName(environment, buildUrl, displayName, active);
  }

  getBuildManagementState(
    environment: JenkinsEnvironmentRef,
    buildUrl: string
  ): Promise<JenkinsBuildManagementState> {
    return this.buildOperations.getBuildManagementState(environment, buildUrl);
  }

  quickReplayBuild(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    isCurrent?: () => boolean
  ): Promise<void> {
    return this.buildOperations.quickReplayBuild(environment, buildUrl, isCurrent);
  }

  getReplayDefinition(
    environment: JenkinsEnvironmentRef,
    buildUrl: string
  ): Promise<JenkinsReplayDefinition> {
    return this.buildOperations.getReplayDefinition(environment, buildUrl);
  }

  runReplay(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    payload: JenkinsReplaySubmissionPayload,
    isCurrent?: () => boolean
  ): Promise<JenkinsReplayResult> {
    return this.buildOperations.runReplay(environment, buildUrl, payload, isCurrent);
  }

  rebuildBuild(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    isCurrent?: () => boolean
  ): Promise<void> {
    return this.buildOperations.rebuildBuild(environment, buildUrl, isCurrent);
  }

  getRestartFromStageInfo(
    environment: JenkinsEnvironmentRef,
    buildUrl: string
  ): Promise<JenkinsRestartFromStageInfo> {
    return this.buildOperations.getRestartFromStageInfo(environment, buildUrl);
  }

  restartPipelineFromStage(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    stageName: string
  ): Promise<void> {
    return this.buildOperations.restartPipelineFromStage(environment, buildUrl, stageName);
  }

  cancelQueueItem(
    environment: JenkinsEnvironmentRef,
    queueId: number,
    isCurrent?: () => boolean
  ): Promise<void> {
    return this.queueAndJobManagementOperations.cancelQueueItem(environment, queueId, isCurrent);
  }

  enableJob(environment: JenkinsEnvironmentRef, jobUrl: string): Promise<void> {
    return this.queueAndJobManagementOperations.enableJob(environment, jobUrl);
  }

  disableJob(environment: JenkinsEnvironmentRef, jobUrl: string): Promise<void> {
    return this.queueAndJobManagementOperations.disableJob(environment, jobUrl);
  }

  async getMultibranchScanLog(
    environment: JenkinsEnvironmentRef,
    folderUrl: string,
    options?: JenkinsIndexingLogOptions
  ): Promise<JenkinsIndexingLog> {
    const client = await this.runtimeContext.getClient(environment);
    return client.getMultibranchScanLog(folderUrl, options);
  }

  // fallow-ignore-next-line unused-class-member -- called through MultibranchScanDataService
  scanMultibranch(
    environment: JenkinsEnvironmentRef,
    folderUrl: string
  ): Promise<ScanMultibranchResult> {
    return this.queueAndJobManagementOperations.scanMultibranch(environment, folderUrl);
  }

  renameJob(
    environment: JenkinsEnvironmentRef,
    jobUrl: string,
    newName: string
  ): Promise<{ newUrl: string }> {
    return this.queueAndJobManagementOperations.renameJob(environment, jobUrl, newName);
  }

  deleteJob(environment: JenkinsEnvironmentRef, jobUrl: string): Promise<void> {
    return this.queueAndJobManagementOperations.deleteJob(environment, jobUrl);
  }

  copyJob(
    environment: JenkinsEnvironmentRef,
    parentUrl: string,
    sourceName: string,
    newName: string
  ): Promise<{ newUrl: string }> {
    return this.queueAndJobManagementOperations.copyJob(
      environment,
      parentUrl,
      sourceName,
      newName
    );
  }

  createItem(
    kind: JenkinsModeCreateKind,
    environment: JenkinsEnvironmentRef,
    parentUrl: string,
    newName: string
  ): Promise<{ newUrl: string }> {
    return this.queueAndJobManagementOperations.createItem(kind, environment, parentUrl, newName);
  }

  createMultibranchPipeline(
    environment: JenkinsEnvironmentRef,
    parentUrl: string,
    newName: string,
    options: JenkinsMultibranchCreateOptions
  ): Promise<{ newUrl: string }> {
    return this.queueAndJobManagementOperations.createMultibranchPipeline(
      environment,
      parentUrl,
      newName,
      options
    );
  }
}
