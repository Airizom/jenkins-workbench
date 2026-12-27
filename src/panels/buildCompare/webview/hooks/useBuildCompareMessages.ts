import { type Dispatch, useCallback, useRef } from "react";
import { usePanelMessages } from "../../../shared/webview/hooks/usePanelMessages";
import {
  type BuildCompareOutgoingMessage,
  parseBuildCompareOutgoingMessage
} from "../../shared/BuildComparePanelMessages";
import { adoptHostPanelState } from "../lib/buildComparePanelState";
import type { BuildCompareAction } from "../state/buildCompareState";

export function useBuildCompareMessages(
  dispatch: Dispatch<BuildCompareAction>,
  initialRevision?: number
): void {
  // Advance immediately so an old console result queued in the same frame can
  // neither overwrite the new model nor roll back its persisted pair.
  const revision = useRef(initialRevision);
  const receive = useCallback(
    (message: BuildCompareOutgoingMessage, send: Dispatch<BuildCompareAction>) => {
      if (message.type === "updateBuildCompare") {
        const next = message.model.revision;
        if (revision.current !== undefined && (next === undefined || next <= revision.current))
          return;
        revision.current = next;
      } else if (message.revision !== revision.current) return;
      reduceBuildCompareMessage(message, send);
    },
    []
  );
  usePanelMessages(parseBuildCompareOutgoingMessage, dispatch, receive);
}

function reduceBuildCompareMessage(
  message: BuildCompareOutgoingMessage,
  dispatch: Dispatch<BuildCompareAction>
): void {
  switch (message.type) {
    case "replacementStarted":
      dispatch({ type: "replacementStarted" });
      return;
    case "comparisonActionEnded":
      dispatch({ type: "actionEnded" });
      return;
    case "updateParameterSection":
    case "updateSourceChanges":
      dispatch(message);
      return;
    case "updateConsoleSection":
      dispatch({ type: "updateConsoleSection", console: message.console });
      return;
    case "updateBuildCompare":
      adoptHostPanelState(message.panelState);
      dispatch({
        type: "replaceComparison",
        model: message.model,
        ...(message.external && { external: true })
      });
      return;
    case "buildCompareRefreshFailed":
      dispatch({
        type: "actionFailed",
        message: message.message,
        ...(message.external && { external: true })
      });
      return;
  }
}
