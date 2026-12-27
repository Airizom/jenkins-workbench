import type { BuildActionTarget } from "../../commands/build/BuildCommandTargets";
import { isPipelineRun } from "../../jenkins/types";
import {
  formatJobUrlLabel,
  normalizeJenkinsUrlForComparison,
  parseBuildUrl,
  resolveExactJobUrlForEnvironment
} from "../../jenkins/urls";
import { selectedBuildRun } from "../../shared/build/BuildCompletionEvidence";
import type { BuildDetailsPanelState } from "./BuildDetailsPanelState";
import type { BuildAction, BuildActionMenu } from "./shared/BuildActionContracts";

/** Only use the numbered endpoint established by the panel's run identity checks. */
export function panelBuildActionTarget(
  state: BuildDetailsPanelState
): BuildActionTarget | undefined {
  return state.awaitingVerification ? undefined : selectedTarget(state);
}

/** A conflict disables operations, but retry and navigation must retain
 * the numbered run constraints against which a new response is checked. */
export function retainedSelection(state: BuildDetailsPanelState, buildUrl: string) {
  if (state.pendingSelection) return state.pendingSelection;
  const retained = numberedSelection(buildUrl, selectedTarget(state));
  const timestamp = state.actionRun?.timestamp;
  return retained && timestamp !== undefined ? { ...retained, timestamp } : retained;
}

function selectedTarget(state: BuildDetailsPanelState): BuildActionTarget | undefined {
  const { environment, currentDetails: details, actionRun: run } = state;
  if (!environment || !details || !run || run.buildNumber !== details.number) return undefined;
  const parsed = parseBuildUrl(run.buildUrl, environment.url);
  const jobUrl = parsed?.buildNumber === run.buildNumber ? parsed.jobUrl : undefined;
  const className = typeof details._class === "string" ? details._class.trim() : undefined;
  return {
    environment,
    buildUrl: run.buildUrl,
    buildNumber: run.buildNumber,
    sourceUrlKind: "configured",
    jobUrl,
    jobNameHint: jobUrl && formatJobUrlLabel(jobUrl, environment.url),
    label: details.fullDisplayName ?? details.displayName ?? `#${run.buildNumber}`,
    isBuilding: run.completed ? false : details.building,
    result: run.result ?? details.result,
    queueId: run.queueId,
    ...(run.timestamp && { timestamp: run.timestamp }),
    pipeline: className ? isPipelineRun(className) : state.currentPipelineRun ? true : undefined
  };
}

/** Retry and session navigation preserve numbered runs, leaving permalinks movable. */
function numberedSelection(buildUrl: string, run: BuildActionTarget | undefined) {
  if (
    !run ||
    normalizeJenkinsUrlForComparison(run.buildUrl) !== normalizeJenkinsUrlForComparison(buildUrl)
  )
    return;
  return selectedBuildRun({
    number: run.buildNumber,
    queueId: run.queueId,
    building: run.isBuilding,
    result: run.result
  });
}

export function availableBuildActions(target: BuildActionTarget, kept: boolean): BuildAction[] {
  const actions: BuildAction[] = [];
  const pipelinePossible = target.pipeline !== false;
  if (target.isBuilding === true) {
    actions.push("stop");
    if (pipelinePossible) actions.push("terminate", "kill");
  }
  actions.push("rebuild");
  if (target.jobUrl) actions.push("rebuildWithChanges");
  if (pipelinePossible) actions.push("replay", "quickReplay", "localReplay");
  if (target.jobUrl) {
    if (target.isBuilding === false)
      actions.push("comparePrevious", "compareSuccessful", "compareWithBuild");
    actions.push("jobHistory");
    if (
      resolveExactJobUrlForEnvironment(
        target.environment.url,
        target.jobUrl,
        "comparison",
        "configured"
      )
    )
      actions.push("revealJob", "revealBuild");
  }
  actions.push(kept ? "releaseKeep" : "keepForever", "editBuild");
  if (target.isBuilding === false) actions.push("deleteBuild");
  return actions;
}

export function buildActionMenu(state: BuildDetailsPanelState): BuildActionMenu {
  const target = panelBuildActionTarget(state);
  return {
    targetToken: state.actionTargetToken,
    inputRevision: state.inputRevision,
    actions: target ? availableBuildActions(target, !!state.currentDetails?.keepLog) : []
  };
}
