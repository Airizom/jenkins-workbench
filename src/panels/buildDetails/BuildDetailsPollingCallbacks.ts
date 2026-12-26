import { toPipelineRun } from "../../jenkins/pipeline/JenkinsPipelineAdapter";
import type { JenkinsBuildDetails } from "../../jenkins/types";
import { formatError } from "./BuildDetailsFormatters";
import type { BuildDetailsPanelState } from "./BuildDetailsPanelState";
import type { BuildDetailsPollingCallbacks } from "./BuildDetailsPollingController";
import type { ConsoleTextByteRange } from "./ConsoleStreamManager";
import type { BuildDetailsOutgoingMessage } from "./shared/BuildDetailsPanelMessages";

export interface BuildDetailsPollingCallbackHooks {
  postMessage: (message: BuildDetailsOutgoingMessage) => void;
  setTitle: (title: string) => void;
  publishErrors: () => void;
  isTokenCurrent: (token: number) => boolean;
  handleBuildCompleted: (details: JenkinsBuildDetails, token: number) => void;
  postStateUpdate: () => void;
  onPipelineLoading?: (token: number) => void;
  onBuildDetailsChanged?: (details: JenkinsBuildDetails) => void;
  onConsoleTextAppend?: (text: string) => void;
  onConsoleTextSet?: (text: string) => void;
  onConsoleHtmlChanged?: (
    textRange: ConsoleTextByteRange,
    appendedTextRange?: ConsoleTextByteRange
  ) => void;
}

export function createBuildDetailsPollingCallbacks(
  state: BuildDetailsPanelState,
  token: number,
  hooks: BuildDetailsPollingCallbackHooks
): BuildDetailsPollingCallbacks {
  return {
    hasPendingSelection: () => state.awaitingVerification,
    hasLinkedPipelineRun: () => !!state.linkedPipelineRun,
    getBuilding: () => state.currentDetails?.building,
    mergeLiveDetails: (live, fallback) => state.mergeLiveDetails(live, fallback),
    getActionRun: () => state.actionRun,
    getRunTarget: () => state.runTarget,
    hasNewerDisplayedDetails: (details) => state.hasNewerDisplayedDetails(details),
    onDetails: (details) => {
      if (!hooks.isTokenCurrent(token)) {
        return;
      }
      const change = state.updateDetails(details);
      if (!change.superseded) {
        hooks.onBuildDetailsChanged?.(details);
        hooks.postStateUpdate();
      }
      return change;
    },
    onWorkflowFetchStart: () => {
      if (!hooks.isTokenCurrent(token)) {
        return;
      }
      hooks.onPipelineLoading?.(token);
    },
    onWorkflowRun: (workflowRun) => {
      if (!hooks.isTokenCurrent(token)) {
        return;
      }
      state.setPipelineRun(toPipelineRun(workflowRun));
      hooks.publishErrors();
      hooks.postStateUpdate();
    },
    onWorkflowError: (error) => {
      if (!hooks.isTokenCurrent(token)) {
        return;
      }
      state.setPipelineError(`Pipeline stages: ${formatError(error)}`);
      hooks.publishErrors();
      hooks.postStateUpdate();
    },
    onTitle: (title) => {
      if (!hooks.isTokenCurrent(token)) {
        return;
      }
      hooks.setTitle(title);
    },
    onConsoleAppend: (text) => {
      if (!hooks.isTokenCurrent(token)) {
        return;
      }
      hooks.postMessage({ type: "appendConsole", text });
      hooks.onConsoleTextAppend?.(text);
    },
    onConsoleHtmlAppend: (html, textRange, appendedTextRange) => {
      if (!hooks.isTokenCurrent(token)) {
        return;
      }
      hooks.postMessage({ type: "appendConsoleHtml", html });
      hooks.onConsoleHtmlChanged?.(textRange, appendedTextRange);
    },
    onConsoleSet: (payload) => {
      if (!hooks.isTokenCurrent(token)) {
        return;
      }
      hooks.postMessage({
        type: "setConsole",
        text: payload.text,
        truncated: payload.truncated
      });
      hooks.onConsoleTextSet?.(payload.text);
    },
    onConsoleHtmlSet: (payload) => {
      if (!hooks.isTokenCurrent(token)) {
        return;
      }
      hooks.postMessage({
        type: "setConsoleHtml",
        html: payload.html,
        truncated: payload.truncated
      });
      hooks.onConsoleHtmlChanged?.(payload.textRange);
    },
    onErrors: (errors, preserveConsoleError) => {
      if (!hooks.isTokenCurrent(token)) {
        return;
      }
      // A skipped or retired console read has no evidence about the current
      // tail. Its independent catch-up may already have published an error.
      const consoleErrors = preserveConsoleError
        ? state.currentErrors.filter((message) => message.startsWith("Console output: "))
        : [];
      state.setBaseErrors([...errors, ...consoleErrors]);
      hooks.publishErrors();
      if (state.awaitingVerification) hooks.postStateUpdate();
    },
    onPendingInputs: (pendingInputs) => {
      if (!hooks.isTokenCurrent(token)) {
        return;
      }
      if (!pendingInputs.length && !state.currentPendingInputs.length) return;
      state.setPendingInputs(pendingInputs);
      hooks.postStateUpdate();
    },
    onComplete: (details) => {
      if (!hooks.isTokenCurrent(token)) {
        return;
      }
      hooks.handleBuildCompleted(details, token);
    }
  };
}
