import type { BuildAction } from "../shared/BuildActionContracts";
import type { ArtifactAction, BuildFailureArtifact } from "../shared/BuildDetailsContracts";
import type {
  ArtifactActionMessage,
  RunBuildActionMessage,
  SetBuildFollowingMessage
} from "../shared/BuildDetailsPanelMessages";
import type { BuildDetailsState } from "./state/buildDetailsState";

export function buildArtifactActionMessage(
  action: ArtifactAction,
  artifact: BuildFailureArtifact
): ArtifactActionMessage {
  return {
    type: "artifactAction",
    action,
    relativePath: artifact.relativePath,
    fileName: artifact.fileName ?? undefined
  };
}

export function buildFollowActionMessage(
  state: BuildDetailsState
): SetBuildFollowingMessage | undefined {
  const { followState, loadToken, buildNumber, queueId } = state;
  if (
    state.resultClass !== "running" ||
    loadToken === undefined ||
    !followState ||
    state.followTargetToken !== followState.followTargetToken ||
    buildNumber !== followState.buildNumber ||
    queueId !== followState.queueId
  )
    return undefined;
  return {
    type: "setBuildFollowing",
    loadToken,
    followTargetToken: followState.followTargetToken,
    buildNumber,
    queueId,
    following: !followState.following
  };
}

export function buildActionControls(state: BuildDetailsState) {
  const { actionMenu, loadToken } = state;
  const actionBusy = !!state.activeRequestId || !!state.navigation?.busy;
  return {
    actionBusy,
    actions: actionMenu?.actions ?? [],
    actionTargetToken: actionMenu?.targetToken,
    request(action: BuildAction): RunBuildActionMessage | undefined {
      if (actionBusy || !loadToken || !actionMenu?.actions.includes(action)) return;
      return {
        type: "runBuildAction",
        action,
        requestId: crypto.randomUUID(),
        loadToken,
        targetToken: actionMenu.targetToken
      };
    }
  };
}
