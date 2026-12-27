export interface JenkinsClientOptions {
  /** Ordinary extension clients must still address the registered controller at send time. */
  isCurrentController?: () => boolean;
  baseUrl: string;
  username?: string;
  token?: string;
  authConfig?: JenkinsAuthConfig;
  refreshAuthConfig?: JenkinsAuthConfigRefresh;
  requestTimeoutMs?: number;
  /** Disable certificate verification only for this Jenkins environment. */
  allowInsecureTls?: boolean;
}

export type ScanMultibranchResult = {
  queueLocation?: string;
};

export type JenkinsAuthConfig =
  | { type: "none" }
  | { type: "basic"; username: string; token: string }
  | { type: "bearer"; token: string }
  | { type: "cookie"; cookie: string }
  | { type: "headers"; headers: Record<string, string> }
  | {
      type: "sso";
      loginUrl: string;
      headers?: Record<string, string>;
      expiresAt?: number;
    };

export type JenkinsAuthConfigRefresh = (
  currentAuthConfig: JenkinsAuthConfig
) => Promise<JenkinsAuthConfig | undefined>;

export interface JenkinsJob {
  name: string;
  url: string;
  _class?: string;
  color?: string;
  buildable?: boolean;
  lastCompletedBuild?: JenkinsBuildSummary;
  lastBuild?: JenkinsBuildSummary;
  lastSuccessfulBuild?: JenkinsBuildSummary;
  inQueue?: boolean;
}

export interface JenkinsView {
  name: string;
  url: string;
}

export interface JenkinsBuildSummary {
  queueId?: number;
  number: number;
  url?: string;
  result?: string;
  building?: boolean;
  timestamp?: number;
}

export const JENKINS_BUILD_PERMALINKS = [
  "lastBuild",
  "lastSuccessfulBuild",
  "lastFailedBuild",
  "lastStableBuild",
  "lastUnstableBuild",
  "lastUnsuccessfulBuild",
  "lastCompletedBuild"
] as const;

export type JenkinsBuildPermalink = (typeof JENKINS_BUILD_PERMALINKS)[number];

export function isJenkinsBuildPermalink(value: string): value is JenkinsBuildPermalink {
  return (JENKINS_BUILD_PERMALINKS as readonly string[]).includes(value);
}

export interface JenkinsBuild {
  number: number;
  url: string;
  queueId?: number;
  result?: string;
  building?: boolean;
  timestamp?: number;
  duration?: number;
  estimatedDuration?: number;
  keepLog?: boolean;
  displayName?: string;
  description?: string | null;
  changeSet?: JenkinsChangeSet;
  changeSets?: JenkinsChangeSet[];
  actions?: Array<JenkinsBuildAction | null> | null;
}

export interface JenkinsUser {
  fullName: string;
}

export interface JenkinsArtifact {
  size?: number;
  fileName: string;
  relativePath: string;
}

export interface JenkinsWorkspaceEntry {
  name: string;
  relativePath: string;
  isDirectory: boolean;
  size?: number;
  lastModified?: number;
  isReadable?: boolean;
}

export interface JenkinsChangeSetItem {
  id?: string;
  comment?: string;
  paths?: Array<{ file?: string; editType?: string }>;
  affectedPaths?: string[];
  repositoryUrl?: string;
  remoteUrls?: string[];
  commitId?: string;
  msg?: string;
  author?: JenkinsUser;
}

export interface JenkinsChangeSet {
  kind?: string;
  repositoryUrl?: string;
  remoteUrls?: string[];
  truncated?: boolean;
  items?: JenkinsChangeSetItem[];
}

export interface JenkinsTestSummaryAction {
  _class?: string;
  urlName?: string;
  failCount?: number;
  skipCount?: number;
  totalCount?: number;
}

export interface JenkinsBuildCause {
  originalNumber?: number;
  originRunNumber?: number;
  originStage?: string;
  _class?: string;
  upstreamProject?: string;
  upstreamUrl?: string;
  upstreamBuild?: number;
  shortDescription?: string;
  userId?: string;
  userName?: string;
}

export interface JenkinsCauseAction {
  _class?: string;
  urlName?: string;
  causes?: JenkinsBuildCause[];
}

export interface JenkinsBuildParameter {
  _class?: string;
  type?: string;
  sensitive?: boolean;
  isSensitive?: boolean;
  name?: string;
  value?: unknown;
}

export interface JenkinsParametersAction {
  _class?: string;
  urlName?: string;
  parameters?: JenkinsBuildParameter[];
}

export interface JenkinsCoverageBuildAction {
  _class?: string;
  urlName?: string;
}

export interface JenkinsGitRevision {
  branch?: Array<{ name?: string; SHA1?: string }>;
  SHA1?: string;
}

export interface JenkinsGitBuildDataAction {
  _class?: string;
  urlName?: string;
  lastBuiltRevision?: JenkinsGitRevision;
  remoteUrls?: string[];
  revision?: unknown;
}

export interface JenkinsQueueTimingAction {
  _class?: string;
  urlName?: string;
  queuingDurationMillis?: number;
  executingTimeMillis?: number;
}

export type JenkinsBuildAction =
  | JenkinsQueueTimingAction
  | JenkinsCauseAction
  | JenkinsParametersAction
  | JenkinsTestSummaryAction
  | JenkinsCoverageBuildAction
  | JenkinsGitBuildDataAction;

export interface JenkinsTestReportCase {
  age?: number;
  failedSince?: number;
  name?: string;
  className?: string;
  status?: string;
  errorDetails?: string;
  errorStackTrace?: string;
  duration?: number;
  stdout?: string;
  stderr?: string;
}

export interface JenkinsTestReportSuite {
  name?: string;
  cases?: JenkinsTestReportCase[];
}

export interface JenkinsTestReport {
  passCount?: number;
  failCount?: number;
  skipCount?: number;
  totalCount?: number;
  suites?: JenkinsTestReportSuite[];
}

export interface JenkinsBuildDetailsOptions {
  includeCauses?: boolean;
  includeParameters?: boolean;
  statusOnly?: boolean;
  revisionsOnly?: boolean;
  panelOffset?: number;
  panel?: "summary" | "live" | "parameters" | "changes" | "artifacts";
  signal?: AbortSignal;
}

export interface JenkinsBuildDetails extends JenkinsBuild {
  previousBuild?: JenkinsBuildSummary | null;
  nextBuild?: JenkinsBuildSummary | null;
  builtOn?: string;
  workspace?: string;
  executor?: { number?: number };
  assignedLabels?: Array<{ name?: string }>;
  startTimeMillis?: number;
  startTimeInMillis?: number;
  endTimeMillis?: number;
  queueDurationMillis?: number;
  inQueueSince?: number;
  artifactsTruncated?: boolean;
  _class?: string;
  fullDisplayName?: string;
  culprits?: JenkinsUser[];
  artifacts?: JenkinsArtifact[];
}

export interface JenkinsPendingInputParameterDefinition {
  name?: string;
  type?: string;
  defaultParameterValue?: { value?: unknown };
  defaultValue?: unknown;
  choices?: unknown;
  description?: string;
  projectName?: string;
  multiSelectDelimiter?: string;
  /**
   * wfapi nests the exported fields here: `defaultVal` for core types and `choices` for
   * ChoiceParameterDefinition. Other types, including run parameters, leave it empty.
   */
  definition?: { defaultVal?: unknown; choices?: unknown; projectName?: string };
}

/**
 * One input parameter value for wfapi/inputSubmit. Multi-value parameters carry an array, and run
 * parameters also set `runId`, which is the key Jenkins' RunParameterValue binds from.
 */
export interface JenkinsInputParameterSubmission {
  name: string;
  value: string | string[];
  runId?: string;
}

export interface JenkinsInputProceedOptions {
  isCurrent?: () => boolean;
  params?: JenkinsInputParameterSubmission[];
  proceedText?: string;
  proceedUrl?: string;
}

export interface JenkinsPendingInputAction {
  id?: string;
  inputId?: string;
  message?: string;
  proceedText?: string;
  proceedUrl?: string;
  abortUrl?: string;
  submitter?: string;
  submitterParameter?: string;
  inputs?: JenkinsPendingInputParameterDefinition[];
  parameters?: JenkinsPendingInputParameterDefinition[];
}

interface JenkinsWorkflowNode {
  endTimeMillis?: number;
  queueDurationMillis?: number;
  execNode?: string;
  id?: string;
  name?: string;
  status?: string;
  startTimeMillis?: number;
  durationMillis?: number;
  pauseDurationMillis?: number;
  execDurationMillis?: number;
  stageFlowNodes?: JenkinsWorkflowStep[];
  steps?: JenkinsWorkflowStep[];
  parallelStages?: JenkinsWorkflowStage[];
  branches?: JenkinsWorkflowStage[];
  children?: JenkinsWorkflowStage[];
}

export interface JenkinsWorkflowStep extends JenkinsWorkflowNode {}

export interface JenkinsWorkflowStage extends JenkinsWorkflowNode {}

/** Pipeline runs are the only build type that exposes `/term` and `/kill`. */
export const PIPELINE_RUN_CLASS = "org.jenkinsci.plugins.workflow.job.WorkflowRun";

export function isPipelineRun(className: string | undefined): boolean {
  return className === PIPELINE_RUN_CLASS;
}

export interface JenkinsBuildStopState {
  number?: number;
  queueId?: number;
  className?: string;
  building: boolean;
  result?: string;
}

export interface JenkinsWorkflowRun {
  execDurationMillis?: number;
  id?: string;
  name?: string;
  status?: string;
  startTimeMillis?: number;
  endTimeMillis?: number;
  durationMillis?: number;
  queueDurationMillis?: number;
  pauseDurationMillis?: number;
  stages?: JenkinsWorkflowStage[];
}

export interface JenkinsRestartFromStageInfo {
  availability: "supported" | "unsupported";
  restartEnabled: boolean;
  restartableStages: string[];
}

export interface JenkinsRestartFromStageActionResponse {
  success?: boolean | string;
  message?: string;
}

export interface JenkinsReplayLoadedScript {
  displayName: string;
  postField: string;
  script: string;
}

export interface JenkinsReplayDefinition {
  mainScript: string;
  loadedScripts: JenkinsReplayLoadedScript[];
}

export interface JenkinsReplaySubmissionPayload {
  mainScript: string;
  loadedScripts: Array<{
    postField: string;
    script: string;
  }>;
}

export interface JenkinsReplayResult {
  location?: string;
  queueLocation?: string;
  buildLocation?: string;
}

export interface JenkinsConsoleText {
  text: string;
  truncated: boolean;
  bytesRead: number;
}

export interface JenkinsConsoleTextTail extends JenkinsConsoleText {
  nextStart: number;
  progressiveSupported: boolean;
}

export interface JenkinsProgressiveConsoleText {
  text: string;
  textSize: number;
  moreData: boolean;
  bytesRead: number;
}

export interface JenkinsProgressiveConsoleHtml {
  html: string;
  textSize: number;
  textSizeKnown: boolean;
  moreData: boolean;
  annotator?: string;
}

export interface JenkinsFlowNodeLog {
  nodeId?: string;
  nodeStatus?: string;
  length?: number;
  hasMore?: boolean;
  text?: string;
  consoleUrl?: string;
}

export interface JenkinsNode {
  displayName: string;
  name?: string;
  url?: string;
  assignedLabels?: Array<{
    name?: string;
  }>;
  offline: boolean;
  temporarilyOffline: boolean;
  offlineCauseReason?: string;
  offlineCause?: JenkinsNodeOfflineCause;
  jnlpAgent?: boolean;
  launchSupported?: boolean;
  manualLaunchAllowed?: boolean;
  numExecutors?: number;
  busyExecutors?: number;
  executors?: JenkinsNodeExecutor[];
  oneOffExecutors?: JenkinsNodeExecutor[];
}

export interface JenkinsNodeExecutable {
  _class?: string;
  queueId?: number;
  number?: number;
  url?: string;
  displayName?: string;
  fullDisplayName?: string;
  result?: string;
  timestamp?: number;
  duration?: number;
  estimatedDuration?: number;
  building?: boolean;
}

export interface JenkinsNodeExecutor {
  number?: number;
  idle?: boolean;
  progress?: number;
  currentExecutable?: JenkinsNodeExecutable | null;
  currentWorkUnit?: JenkinsNodeExecutable | null;
}

export interface JenkinsNodeOfflineCause {
  _class?: string;
  description?: string;
  shortDescription?: string;
  timestamp?: number;
  name?: string;
}

export interface JenkinsNodeDetails extends JenkinsNode {
  _class?: string;
  description?: string;
  icon?: string;
  iconClassName?: string;
  idle?: boolean;
  monitorData?: Record<string, unknown>;
  loadStatistics?: Record<string, unknown>;
}

export interface JenkinsQueueTask {
  name?: string;
  url?: string;
  labelExpression?: string;
}

export interface JenkinsQueueExecutable {
  number: number;
  url?: string;
}

export interface JenkinsQueueAssignedLabel {
  name?: string;
}

export interface JenkinsQueueItem {
  id: number;
  task?: JenkinsQueueTask;
  why?: string;
  inQueueSince?: number;
  blocked?: boolean;
  buildable?: boolean;
  stuck?: boolean;
  assignedLabel?: JenkinsQueueAssignedLabel;
  cancelled?: boolean;
  executable?: JenkinsQueueExecutable;
}

export interface JenkinsParameterDefinition {
  name: string;
  /** Inspection preserves the class alongside the advertised parameter type. */
  _class?: string;
  type?: string;
  defaultValue?: string | number | boolean | string[];
  choices?: string[];
  description?: string;
  projectName?: string;
  multiSelectDelimiter?: string;
}

export type JenkinsItemCreateKind = "job" | "pipeline" | "folder" | "multibranch";
/** Item kinds Jenkins creates from a `mode` class name alone. */
export type JenkinsModeCreateKind = Exclude<JenkinsItemCreateKind, "multibranch">;

export interface JenkinsMultibranchCreateOptions {
  repositoryUrl: string;
  credentialsId?: string;
  scriptPath: string;
}
export type JenkinsJobKind = "folder" | "multibranch" | "pipeline" | "job" | "unknown";
