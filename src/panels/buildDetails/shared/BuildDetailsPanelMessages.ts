export { type InspectionRequest, isInspectionRequest } from "./Inspection";
// Public entry point for the Build Details panel message contract.
// Outgoing (extension -> webview) messages live in BuildDetailsOutgoingMessages.ts,
// incoming (webview -> extension) messages and guards in BuildDetailsIncomingMessages.ts.

export type {
  ApproveInputMessage,
  BuildDetailsIncomingMessage,
  OpenDiagnosticSourceMessage,
  OpenPendingInputInJenkinsMessage,
  OpenTestSourceMessage,
  PersistUiStateMessage,
  RejectInputMessage,
  ReloadTestReportMessage,
  RestartPipelineFromStageMessage,
  RunBuildActionMessage,
  SelectPipelineLogNodeMessage,
  SetBuildFollowingMessage
} from "./BuildDetailsIncomingMessages";
export {
  isApproveInputMessage,
  isBuildDetailsReadyMessage,
  isClearPipelineLogNodeMessage,
  isConfigureBuildDiagnosticsMessage,
  isCopyBuildLinkMessage,
  isExportConsoleMessage,
  isExportPipelineNodeLogMessage,
  isNavigateBuildMessage,
  isOpenDiagnosticSourceMessage,
  isOpenExternalMessage,
  isOpenPendingInputInJenkinsMessage,
  isOpenRelatedBuildMessage,
  isOpenTestSourceMessage,
  isPersistUiStateMessage,
  isRefreshBuildDetailsMessage,
  isRefreshRelatedBuildsMessage,
  isRejectInputMessage,
  isReloadTestReportMessage,
  isRestartPipelineFromStageMessage,
  isRunBuildActionMessage,
  isSelectPipelineLogNodeMessage,
  isSetBuildFollowingMessage,
  isSetRelatedBuildsExpandedMessage,
  isShowBuildDiagnosticProblemsMessage,
  isToggleFollowLogMessage
} from "./BuildDetailsIncomingMessages";
export type {
  BuildDetailsOutgoingMessage,
  BuildDetailsStateMessage
} from "./BuildDetailsOutgoingMessages";
export { parseBuildDetailsOutgoingMessage } from "./BuildDetailsOutgoingMessages";
