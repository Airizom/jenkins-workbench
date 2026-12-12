import type { JenkinsBuildDataOperations } from "./data/JenkinsBuildDataOperations";
import type { JenkinsBuildRelationships } from "./data/JenkinsBuildRelationships";
import type { JenkinsCoverageDataOperations } from "./data/JenkinsCoverageDataOperations";
import type { JenkinsPendingInputDataOperations } from "./data/JenkinsPendingInputDataOperations";
import type { JenkinsQueueAndJobManagementOperations } from "./data/JenkinsQueueAndJobManagementOperations";

export type JenkinsArtifactRetrievalRuntimeSurface = Pick<
  JenkinsBuildDataOperations,
  "getArtifact" | "getArtifactStream" | "getArtifactArchiveStream"
>;

export type JenkinsBuildInspectionRuntimeSurface = Pick<
  JenkinsBuildDataOperations,
  | "getBuildDetails"
  | "getBuildStopState"
  | "getWorkflowRun"
  | "getConsoleText"
  | "getConsoleTextHead"
  | "getConsoleTextTail"
  | "getConsoleTextProgressive"
  | "getConsoleHtmlProgressive"
  | "getFlowNodeLog"
  | "getFlowNodeDetails"
  | "getFlowNodeLogHtmlProgressive"
  | "getTestReport"
>;

export type JenkinsBuildManagementRuntimeSurface = Pick<
  JenkinsBuildDataOperations,
  | "deleteBuild"
  | "setBuildKeepForever"
  | "setBuildDescription"
  | "setBuildDisplayName"
  | "getBuildManagementState"
>;

export type JenkinsCoverageRuntimeSurface = Pick<
  JenkinsCoverageDataOperations,
  "discoverCoverageActionPath" | "getCoverageOverview" | "getModifiedCoverageFiles"
>;

export type JenkinsPendingInputActionRuntimeSurface = Pick<
  JenkinsPendingInputDataOperations,
  "getPendingInputActions" | "approveInput" | "rejectInput"
>;

/** Approving also looks up recent builds for run parameters. */
export type JenkinsPendingInputApprovalRuntimeSurface = JenkinsPendingInputActionRuntimeSurface &
  Pick<JenkinsBuildDataOperations, "getBuildStopState"> &
  JenkinsRunParameterLookupRuntimeSurface;

export type JenkinsRunParameterLookupRuntimeSurface = Pick<
  JenkinsBuildDataOperations,
  "getBuildsForJob"
>;

export type JenkinsPipelineRestartRuntimeSurface = Pick<
  JenkinsBuildDataOperations,
  "getRestartFromStageInfo" | "restartPipelineFromStage"
>;

export type JenkinsBuildPermalinkRuntimeSurface = Pick<
  JenkinsBuildDataOperations,
  "getBuildPermalink"
>;

export type JenkinsJobStateRuntimeSurface = Pick<
  JenkinsQueueAndJobManagementOperations,
  "enableJob" | "disableJob"
>;

export type JenkinsBuildRelationshipsRuntimeSurface = Pick<
  JenkinsBuildRelationships,
  "getDownstreamBuilds"
>;
