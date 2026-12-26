import type { JenkinsEnvironmentRef } from "../../jenkins/JenkinsEnvironmentRef";
import type { JenkinsBuildDetails } from "../../jenkins/types";
import type { BuildDetailsBackend, BuildDetailsPendingInputProvider } from "./BuildDetailsBackend";
import {
  getBuildDetailsRefreshIntervalMs,
  getTestReportIncludeCaseLogs,
  MAX_CONSOLE_CHARS
} from "./BuildDetailsConfig";
import type { BuildDetailsDiagnosticConsoleSync } from "./BuildDetailsDiagnosticConsoleSync";
import { formatError } from "./BuildDetailsFormatters";
import type { BuildDetailsPanelRuntime } from "./BuildDetailsPanelRuntime";
import type { BuildDetailsPanelState } from "./BuildDetailsPanelState";
import type { BuildDetailsPanelView } from "./BuildDetailsPanelView";
import {
  type BuildDetailsPipelineNodeLogCallbackHooks,
  createBuildDetailsPipelineNodeLogCallbacks
} from "./BuildDetailsPipelineNodeLogCallbacks";
import { buildPipelineStagesViewModel } from "./BuildDetailsPipelineViewModel";
import {
  type BuildDetailsPollingCallbackHooks,
  createBuildDetailsPollingCallbacks
} from "./BuildDetailsPollingCallbacks";
import { BuildDetailsPollingController } from "./BuildDetailsPollingController";
import { PipelineNodeLogManager } from "./PipelineNodeLogManager";
import { resolvePipelineLogTarget } from "./shared/PipelineLogTargetResolution";

/** The build a Build Details panel load is bound to. */
export interface BuildDetailsLoadTarget {
  backend: BuildDetailsBackend;
  environment: JenkinsEnvironmentRef;
  buildUrl: string;
}

export function createBuildDetailsPipelineNodeLogManager(
  target: BuildDetailsLoadTarget,
  state: BuildDetailsPanelState,
  hooks: BuildDetailsPipelineNodeLogCallbackHooks
): PipelineNodeLogManager {
  const buildUrl =
    state.linkedPipelineRun && state.actionRun ? state.actionRun.buildUrl : target.buildUrl;
  return new PipelineNodeLogManager({
    backend: target.backend.console,
    validateStageNodes: state.linkedPipelineRun
      ? (selection, ids) =>
          !!resolvePipelineLogTarget(
            buildPipelineStagesViewModel(state.currentPipelineRun),
            selection,
            ids
          )
      : undefined,
    verifyRun: state.linkedPipelineRun
      ? async () => {
          // The ordered reader revokes the selection and retires the manager
          // on conflict. Use the small, uncached identity projection.
          await state.readBuildDetails(() =>
            target.backend.status.getBuildDetails(target.environment, buildUrl, {
              panel: "live"
            })
          );
        }
      : undefined,
    environment: target.environment,
    buildUrl,
    getRefreshIntervalMs: () => getBuildDetailsRefreshIntervalMs(),
    formatError,
    callbacks: createBuildDetailsPipelineNodeLogCallbacks(state, hooks)
  });
}

export interface BuildDetailsPanelPollingControllerOptions {
  state: BuildDetailsPanelState;
  token: number;
  view: Pick<BuildDetailsPanelView, "postMessage" | "setTitle">;
  runtime: Pick<
    BuildDetailsPanelRuntime,
    "handleBuildCompleted" | "handlePipelineLoading" | "postStateUpdate" | "readBuildDetails"
  >;
  diagnosticConsoleSync: Pick<
    BuildDetailsDiagnosticConsoleSync,
    "appendAndNotify" | "replaceAndNotify" | "sync"
  >;
  pendingInputProvider?: BuildDetailsPendingInputProvider;
  isTokenCurrent: (token: number) => boolean;
  publishErrors: () => void;
  onBuildDetailsChanged?: (details: JenkinsBuildDetails) => void;
}

export function createBuildDetailsPanelPollingController(
  target: BuildDetailsLoadTarget,
  options: BuildDetailsPanelPollingControllerOptions
): BuildDetailsPollingController {
  const { backend, environment, buildUrl } = target;
  return new BuildDetailsPollingController({
    waitForWebviewReady: true,
    statusBackend: backend.status,
    readOrdered: (read, origin) => options.runtime.readBuildDetails(options.token, read, origin),
    testsBackend: backend.tests,
    consoleBackend: backend.console,
    pendingInputsBackend: backend.pendingInputs,
    pendingInputProvider: options.pendingInputProvider,
    environment,
    buildUrl,
    maxConsoleChars: MAX_CONSOLE_CHARS,
    getRefreshIntervalMs: () => getBuildDetailsRefreshIntervalMs(),
    testReportOptions: { includeCaseLogs: getTestReportIncludeCaseLogs() },
    formatError,
    callbacks: createBuildDetailsPollingCallbacks(
      options.state,
      options.token,
      createPanelPollingCallbackHooks(options)
    )
  });
}

function createPanelPollingCallbackHooks(
  options: BuildDetailsPanelPollingControllerOptions
): BuildDetailsPollingCallbackHooks {
  const { view, runtime, diagnosticConsoleSync } = options;
  return {
    postMessage: (message) => view.postMessage(message),
    setTitle: (title) => view.setTitle(title),
    publishErrors: () => options.publishErrors(),
    isTokenCurrent: (token) => options.isTokenCurrent(token),
    handleBuildCompleted: (details, token) => {
      runtime.handleBuildCompleted(details, token);
    },
    postStateUpdate: () => runtime.postStateUpdate(),
    onPipelineLoading: (token) => runtime.handlePipelineLoading(token),
    onBuildDetailsChanged: options.onBuildDetailsChanged,
    onConsoleTextAppend: (text) => diagnosticConsoleSync.appendAndNotify(text),
    onConsoleTextSet: (text) => diagnosticConsoleSync.replaceAndNotify(text),
    onConsoleHtmlChanged: (textRange, appendedTextRange) => {
      void diagnosticConsoleSync.sync(textRange, appendedTextRange);
    }
  };
}
