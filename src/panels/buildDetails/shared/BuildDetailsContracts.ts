import type { JenkinsChangesetViewModel } from "../../../jenkins/changesets/JenkinsChangesetViewModel";
import { uniqueNonEmptyStrings } from "../../../shared/arrays";
import type { BuildDiagnosticSeverity } from "../../../shared/BuildDiagnosticContracts";
import { isPlainRecord } from "../../../shared/runtimeGuards";
import type { NormalizedTestStatus } from "../../shared/TestStatusFormatters";
import type { BuildActionMenu } from "./BuildActionContracts";

export type BuildFailureChangelogItem = JenkinsChangesetViewModel;

export interface BuildFailureArtifact {
  targetId?: string;
  name: string;
  fileName?: string;
  relativePath: string;
}

export type ArtifactAction = "preview" | "download";

export interface PipelineStageStepViewModel {
  descendantNodeIds?: string[];
  key: string;
  nodeId?: string;
  logTarget?: PipelineLogTargetViewModel;
  name: string;
  statusLabel: string;
  statusClass: string;
  durationLabel: string;
  canOpenLog: boolean;
}

export interface PipelineStageViewModel {
  key: string;
  nodeId?: string;
  logTarget?: PipelineLogTargetViewModel;
  name: string;
  statusLabel: string;
  statusClass: string;
  durationLabel: string;
  durationMs?: number;
  canRestartFromStage: boolean;
  hasSteps: boolean;
  stepsFailedOnly: PipelineStageStepViewModel[];
  stepsAll: PipelineStageStepViewModel[];
  parallelBranches: PipelineStageViewModel[];
  canOpenLog: boolean;
}

export type PipelineLogTargetKind = "stage" | "step";

export interface PipelineLogTargetViewModel {
  key: string;
  kind: PipelineLogTargetKind;
  name: string;
  nodeId?: string;
  childNodeIds?: string[];
}

export function normalizePipelineLogTarget(value: unknown): PipelineLogTargetViewModel | undefined {
  if (!isPlainRecord(value)) {
    return undefined;
  }
  const key = typeof value.key === "string" ? value.key.trim() : "";
  const kind = isPipelineLogTargetKind(value.kind) ? value.kind : undefined;
  const name = typeof value.name === "string" && value.name.trim() ? value.name : "";
  const nodeId = typeof value.nodeId === "string" ? value.nodeId.trim() || undefined : undefined;
  const childNodeIds = Array.isArray(value.childNodeIds)
    ? uniqueNonEmptyStrings(value.childNodeIds)
    : undefined;
  if (!key || !kind || !name || (!nodeId && (!childNodeIds || childNodeIds.length === 0))) {
    return undefined;
  }
  return {
    key,
    kind,
    name,
    nodeId,
    childNodeIds
  };
}

export function isPipelineLogTargetViewModel(value: unknown): value is PipelineLogTargetViewModel {
  if (!isPlainRecord(value)) {
    return false;
  }
  if (
    typeof value.key !== "string" ||
    typeof value.name !== "string" ||
    !isPipelineLogTargetKind(value.kind) ||
    (typeof value.nodeId !== "undefined" && typeof value.nodeId !== "string") ||
    (typeof value.childNodeIds !== "undefined" &&
      (!Array.isArray(value.childNodeIds) ||
        value.childNodeIds.some((nodeId) => typeof nodeId !== "string")))
  ) {
    return false;
  }
  return normalizePipelineLogTarget(value) !== undefined;
}

export interface PipelineNodeLogViewModel {
  target?: PipelineLogTargetViewModel;
  html?: string;
  text: string;
  truncated: boolean;
  loading: boolean;
  polling?: boolean;
  error?: string;
  consoleUrl?: string;
}

export interface BuildFailureInsightsViewModel {
  inspection?: import("./Inspection").InspectionSummary;
  changelogItems: BuildFailureChangelogItem[];
  changelogOverflow: number;
  testSummaryLabel: string;
  hasFailedTests: boolean;
  testResultsHint?: string;
  artifacts: BuildFailureArtifact[];
  artifactsOverflow: number;
}

export const BUILD_DIAGNOSTIC_SCAN_STATUSES = [
  "idle",
  "scanning",
  "available",
  "disabled",
  "needsRepository",
  "truncated",
  "error"
] as const;

export type BuildDiagnosticScanStatus = (typeof BUILD_DIAGNOSTIC_SCAN_STATUSES)[number];

/** A concise, serializable diagnostic rendered in the Build Details overview. */
export interface BuildDiagnosticInsightItem {
  severity: BuildDiagnosticSeverity;
  message: string;
  locationLabel?: string;
  source?: string;
  code?: string;
  /** Opaque to the webview. The extension validates it against the active scan. */
  targetId?: string;
}

/**
 * A source link range in the currently displayed console text. Offsets are
 * zero-based UTF-16 indices, matching JavaScript string slicing semantics.
 */
export interface BuildDiagnosticConsoleReference {
  targetId: string;
  startOffset: number;
  endOffset: number;
}

export interface BuildDiagnosticsViewModel {
  status: BuildDiagnosticScanStatus;
  errorCount: number;
  warningCount: number;
  informationCount: number;
  resolvedCount: number;
  unresolvedCount: number;
  omittedCount: number;
  /** At most the first five actionable diagnostics, in log order. */
  items: BuildDiagnosticInsightItem[];
  warnings: string[];
  /** Uniquely resolved references in the displayed console text. */
  consoleReferences: BuildDiagnosticConsoleReference[];
  message?: string;
}

export const EMPTY_BUILD_DIAGNOSTICS: BuildDiagnosticsViewModel = {
  status: "idle",
  errorCount: 0,
  warningCount: 0,
  informationCount: 0,
  resolvedCount: 0,
  unresolvedCount: 0,
  omittedCount: 0,
  items: [],
  warnings: [],
  consoleReferences: []
};

export type TestResultStatus = NormalizedTestStatus;

export interface BuildTestsSummaryViewModel {
  totalCount: number;
  failedCount: number;
  skippedCount: number;
  passedCount: number;
  summaryLabel: string;
  hasAnyResults: boolean;
  hasDetailedResults: boolean;
  detailsUnavailable: boolean;
  logsIncluded: boolean;
  canLoadLogs: boolean;
}

export interface BuildTestCaseViewModel {
  failureHistoryLabel?: string;
  id: string;
  name: string;
  className?: string;
  suiteName?: string;
  status: TestResultStatus;
  statusLabel: string;
  durationLabel?: string;
  errorDetails?: string;
  errorStackTrace?: string;
  stdout?: string;
  stderr?: string;
  canOpenSource: boolean;
}

export interface BuildTestResultsViewModel {
  items: BuildTestCaseViewModel[];
  loading: boolean;
}

export interface BuildDetailsTestStateViewModel {
  summary: BuildTestsSummaryViewModel;
  results: BuildTestResultsViewModel;
}

export interface BuildCoverageQualityGateViewModel {
  name: string;
  statusLabel: string;
  statusClass: string;
  thresholdLabel?: string;
  valueLabel?: string;
}

export interface BuildCoverageFileViewModel {
  path: string;
  coveredCount: number;
  missedCount: number;
  partialCount: number;
}

export interface BuildDetailsCoverageStateViewModel {
  status: "disabled" | "idle" | "loading" | "unavailable" | "error" | "available";
  showTab: boolean;
  projectCoverage?: string;
  modifiedFilesCoverage?: string;
  modifiedLinesCoverage?: string;
  overallQualityGateStatusLabel?: string;
  overallQualityGateStatusClass?: string;
  qualityGates: BuildCoverageQualityGateViewModel[];
  modifiedFiles: BuildCoverageFileViewModel[];
  summaryOnly: boolean;
  errorMessage?: string;
}

export interface PendingInputParameterViewModel {
  name: string;
  kind: string;
  description?: string;
  choices?: string[];
  defaultValue?: string | number | boolean | string[];
  /** The value can only be entered on the Jenkins input page. */
  requiresBrowser?: boolean;
}

export interface PendingInputViewModel {
  id: string;
  message: string;
  submitterLabel: string;
  parametersLabel: string;
  parameters: PendingInputParameterViewModel[];
  /** At least one parameter can't be entered in VS Code, so approval happens in Jenkins. */
  requiresBrowser: boolean;
}

/** Navigation targets are opaque identifiers scoped to the current panel load. */
export interface RelatedBuildViewModel {
  targetId: string;
  jobName: string;
  number: number;
  resultLabel?: string;
  resultClass?: string;
}

export interface BuildRelationshipsViewModel {
  upstream: RelatedBuildViewModel[];
  downstream: RelatedBuildViewModel[];
  loading: boolean;
  searched: boolean;
  lastCheckedAt?: number;
  jobsSearched: number;
  buildsSearched: number;
  partialReasons: string[];
  error?: string;
}

export interface BuildNavigationViewModel {
  canGoBack: boolean;
  canGoForward: boolean;
  busy: boolean;
}

export const EMPTY_BUILD_RELATIONSHIPS: BuildRelationshipsViewModel = {
  upstream: [],
  downstream: [],
  loading: false,
  searched: false,
  jobsSearched: 0,
  buildsSearched: 0,
  partialReasons: []
};

export const EMPTY_BUILD_NAVIGATION: BuildNavigationViewModel = {
  canGoBack: false,
  canGoForward: false,
  busy: false
};

export { isBuildQueueId } from "../../../shared/build/BuildCompletionEvidence";

export function isFollowTargetToken(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export interface BuildDetailsViewModel {
  actionMenu?: BuildActionMenu;
  relationships?: BuildRelationshipsViewModel;
  navigation?: BuildNavigationViewModel;
  /** Identifies the document that requested a follow action across panel navigation. */
  loadToken?: number;
  /** Changes when the numbered endpoint or queue identity displayed in this load changes. */
  followTargetToken?: number;
  /** Number shown in the header, including when a permalink advances during this load. */
  buildNumber?: number;
  queueId?: number;
  displayName: string;
  buildUrl?: string;
  /** Plain-text build description with markup stripped; omitted when empty. */
  description?: string;
  keptForever: boolean;
  /** Only completed builds can be deleted. */
  canDelete: boolean;
  /** Keep/edit/delete need a loaded build with a known URL and environment. */
  canManage: boolean;
  resultLabel: string;
  resultClass: string;
  durationLabel: string;
  timestampLabel: string;
  culpritsLabel: string;
  pipelineStagesLoading: boolean;
  pipelineStages: PipelineStageViewModel[];
  pipelineNodeLog: PipelineNodeLogViewModel;
  testState: BuildDetailsTestStateViewModel;
  coverageState: BuildDetailsCoverageStateViewModel;
  insights: BuildFailureInsightsViewModel;
  diagnostics?: BuildDiagnosticsViewModel;
  pendingInputs: PendingInputViewModel[];
  consoleText: string;
  consoleHtml?: string;
  consoleTruncated: boolean;
  consoleMaxChars: number;
  consoleError?: string;
  errors: string[];
  followLog: boolean;
  loading?: boolean;
}

export type BuildDetailsUpdateMessage = { type: "updateDetails"; reuseTestItems?: true } & Pick<
  BuildDetailsViewModel,
  | "loadToken"
  | "actionMenu"
  | "followTargetToken"
  | "buildNumber"
  | "queueId"
  | "displayName"
  | "description"
  | "keptForever"
  | "canDelete"
  | "canManage"
  | "resultLabel"
  | "resultClass"
  | "durationLabel"
  | "timestampLabel"
  | "culpritsLabel"
  | "pipelineStagesLoading"
  | "testState"
  | "coverageState"
  | "insights"
  | "pipelineStages"
  | "pipelineNodeLog"
  | "pendingInputs"
>;

function isPipelineLogTargetKind(value: unknown): value is PipelineLogTargetKind {
  return value === "stage" || value === "step";
}
