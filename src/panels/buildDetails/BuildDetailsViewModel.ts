import type {
  JenkinsCoverageOverview,
  JenkinsModifiedCoverageFile
} from "../../jenkins/coverage/JenkinsCoverageTypes";
import type { PendingInputAction } from "../../jenkins/JenkinsDataService";
import type { PipelineRun } from "../../jenkins/pipeline/PipelineTypes";
import type {
  JenkinsBuildDetails,
  JenkinsConsoleText,
  JenkinsTestReport
} from "../../jenkins/types";
import { toPlainTextDescription } from "../../shared/html";
import { buildCoverageStateViewModel } from "./BuildDetailsCoverageViewModel";
import { buildBuildFailureInsights } from "./BuildDetailsFailureInsightsViewModel";
import { formatBuildDetailsHeaderLabels, truncateConsoleText } from "./BuildDetailsFormatters";
import { buildPendingInputsViewModel } from "./BuildDetailsPendingInputsViewModel";
import { buildPipelineStagesViewModel } from "./BuildDetailsPipelineViewModel";
import { buildTestStateViewModel } from "./BuildDetailsTestsViewModel";
import type {
  BuildDetailsViewModel,
  PipelineNodeLogViewModel
} from "./shared/BuildDetailsContracts";
import { isBuildQueueId } from "./shared/BuildDetailsContracts";
import { splitBuildDetailsErrors } from "./shared/BuildDetailsErrorHelpers";

export type { BuildDetailsViewModel } from "./shared/BuildDetailsContracts";

export interface BuildDetailsViewModelInput {
  details?: JenkinsBuildDetails;
  preview?: import("./inspection/InspectionCoordinator").Preview;
  buildUrl?: string;
  actionMenu?: BuildDetailsViewModel["actionMenu"];
  followTargetToken?: number;
  /** Whether the panel knows the build's environment, which build management requires. */
  hasEnvironment?: boolean;
  pipelineRun?: PipelineRun;
  pipelineLoading?: boolean;
  testReport?: JenkinsTestReport;
  testReportFetched?: boolean;
  testReportLogsIncluded?: boolean;
  coverageOverview?: JenkinsCoverageOverview;
  modifiedCoverageFiles?: JenkinsModifiedCoverageFile[];
  coverageActionPath?: string;
  coverageFetched?: boolean;
  coverageLoading?: boolean;
  coverageError?: string;
  coverageEnabled?: boolean;
  consoleTextResult?: JenkinsConsoleText;
  consoleHtmlResult?: { html: string; truncated: boolean };
  consoleError?: string;
  errors: string[];
  maxConsoleChars: number;
  followLog?: boolean;
  pendingInputs?: PendingInputAction[];
  pipelineRestartEnabled?: boolean;
  pipelineRestartableStages?: string[];
  pipelineNodeLog?: PipelineNodeLogViewModel;
  testResultsLoading?: boolean;
  canOpenTestSource?: (className?: string) => boolean;
}

const EMPTY_PIPELINE_NODE_LOG: PipelineNodeLogViewModel = {
  text: "",
  truncated: false,
  loading: false
};

export interface BuildDetailsSectionsInput
  extends Pick<
    BuildDetailsViewModelInput,
    | "details"
    | "preview"
    | "buildUrl"
    | "actionMenu"
    | "followTargetToken"
    | "hasEnvironment"
    | "testReport"
    | "testReportFetched"
    | "testReportLogsIncluded"
    | "testResultsLoading"
    | "coverageOverview"
    | "modifiedCoverageFiles"
    | "coverageActionPath"
    | "coverageFetched"
    | "coverageLoading"
    | "coverageError"
    | "coverageEnabled"
    | "pipelineRun"
    | "pipelineLoading"
    | "pipelineRestartEnabled"
    | "pipelineRestartableStages"
    | "pipelineNodeLog"
    | "pendingInputs"
    | "canOpenTestSource"
  > {}

/** The hero shows more of the description than tree tooltips, behind a "Show more" toggle. */
const DESCRIPTION_MAX_LENGTH = 2000;

export function buildBuildManagementViewModel(
  details: JenkinsBuildDetails | undefined,
  options: { buildUrl?: string; hasEnvironment?: boolean }
): Pick<
  BuildDetailsViewModel,
  "displayName" | "description" | "keptForever" | "canDelete" | "canManage"
> {
  const canManage = Boolean(details && options.hasEnvironment && (details.url || options.buildUrl));
  return {
    displayName: details?.fullDisplayName ?? details?.displayName ?? "Build Details",
    description: toPlainTextDescription(details?.description, DESCRIPTION_MAX_LENGTH),
    keptForever: Boolean(details?.keepLog),
    canDelete: canManage && !details?.building,
    canManage
  };
}

export function assembleBuildDetailsSections(
  input: BuildDetailsSectionsInput,
  reuseTestItems = false
) {
  const details = input.details;
  const testState = buildTestStateViewModel(details, input.testReport, {
    testReportFetched: input.testReportFetched,
    logsIncluded: input.testReportLogsIncluded,
    loading: input.testResultsLoading,
    reuseTestItems,
    canOpenSource: input.canOpenTestSource
  });

  const buildNumber =
    details && Number.isSafeInteger(details.number) && details.number >= 0
      ? details.number
      : undefined;
  return {
    buildNumber,
    queueId:
      buildNumber !== undefined && isBuildQueueId(details?.queueId) ? details.queueId : undefined,
    actionMenu: input.actionMenu,
    followTargetToken: input.followTargetToken,
    ...buildBuildManagementViewModel(details, {
      buildUrl: input.buildUrl,
      hasEnvironment: input.hasEnvironment
    }),
    ...formatBuildDetailsHeaderLabels(details, input.pipelineRun),
    pipelineStagesLoading: Boolean(input.pipelineLoading),
    testState,
    coverageState: buildCoverageStateViewModel(details, input.coverageOverview, {
      modifiedFiles: input.modifiedCoverageFiles,
      actionPath: input.coverageActionPath,
      coverageFetched: input.coverageFetched,
      loading: input.coverageLoading,
      error: input.coverageError,
      enabled: input.coverageEnabled
    }),
    insights: buildBuildFailureInsights(details, testState.summary, input.preview),
    pipelineStages: buildPipelineStagesViewModel(input.pipelineRun, {
      details,
      restartEnabled: Boolean(input.pipelineRestartEnabled),
      restartableStages: input.pipelineRestartableStages ?? []
    }),
    pipelineNodeLog: input.pipelineNodeLog ?? EMPTY_PIPELINE_NODE_LOG,
    pendingInputs: buildPendingInputsViewModel(input.pendingInputs)
  };
}

export function buildBuildDetailsViewModel(
  input: BuildDetailsViewModelInput
): BuildDetailsViewModel {
  const details = input.details;
  const buildUrl = details?.url ?? input.buildUrl;
  const truncated = truncateConsoleText(input.consoleTextResult?.text ?? "", input.maxConsoleChars);
  const consoleTruncated =
    Boolean(input.consoleHtmlResult?.truncated) ||
    truncated.truncated ||
    Boolean(input.consoleTextResult?.truncated);
  const { consoleError: parsedConsoleError, displayErrors: nonConsoleErrors } =
    splitBuildDetailsErrors(input.errors);
  const consoleError = input.consoleError ?? parsedConsoleError;
  const sections = assembleBuildDetailsSections(input);

  return {
    ...sections,
    buildUrl,
    consoleText: truncated.text,
    consoleHtml: input.consoleHtmlResult?.html,
    consoleTruncated,
    consoleMaxChars: input.maxConsoleChars,
    consoleError,
    errors: nonConsoleErrors,
    followLog: input.followLog ?? true
  };
}
