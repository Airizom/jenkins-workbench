import { type Dispatch, useCallback } from "react";
import { usePanelMessages } from "../../../shared/webview/hooks/usePanelMessages";
import { getVsCodeState, setVsCodeState } from "../../../shared/webview/lib/vscodeApi";
import { parseBuildDetailsOutgoingMessage } from "../../shared/BuildDetailsPanelMessages";
import {
  isBuildDetailsPanelState,
  withPipelineRunEvidence
} from "../../shared/BuildDetailsPanelWebviewState";
import type { BuildDetailsAction } from "../state/buildDetailsState";
export function useBuildDetailsMessages(
  dispatch: Dispatch<BuildDetailsAction>,
  loadToken?: number
): void {
  const receive = useCallback(
    (message: NonNullable<ReturnType<typeof parseBuildDetailsOutgoingMessage>>) => {
      if (message.type === "retainPipelineRun") {
        const state = getVsCodeState();
        if (loadToken === message.loadToken && isBuildDetailsPanelState(state))
          setVsCodeState(withPipelineRunEvidence(state, message));
        return;
      }
      reduceBuildDetailsMessage(message, dispatch);
    },
    [dispatch, loadToken]
  );
  usePanelMessages(parseBuildDetailsOutgoingMessage, receive);
}

function reduceBuildDetailsMessage(
  message: NonNullable<ReturnType<typeof parseBuildDetailsOutgoingMessage>>,
  dispatch: Dispatch<BuildDetailsAction>
): void {
  switch (message.type) {
    case "inspectionResult":
    case "appendConsole":
    case "appendConsoleHtml":
    case "setConsole":
    case "setConsoleHtml":
    case "setPipelineNodeLog":
    case "appendPipelineNodeLogHtml":
    case "setPipelineNodeLogLoading":
    case "setPipelineNodeLogError":
    case "setErrors":
    case "setBuildRelationships":
    case "buildFollowingChanged":
    case "setBuildNavigation":
    case "setBuildDiagnostics":
    case "pendingInputActionComplete":
    case "buildActionComplete":
    case "setLoading":
      dispatch(message);
      break;
    case "updateDetails":
      dispatch({ type: "updateDetails", payload: message });
      break;
    default:
      break;
  }
}
