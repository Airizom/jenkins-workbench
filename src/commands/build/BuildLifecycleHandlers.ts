import * as vscode from "vscode";
import type { JenkinsDataService } from "../../jenkins/JenkinsDataService";
import { formatJobUrlLabel } from "../../jenkins/urls";
import type { TriggerCauseKind } from "../../services/buildFollow/BuildFollowTypes";
import {
  type BuildFollowUpService,
  resolveFollowSourceJob,
  submittedUrlSource
} from "../../services/buildFollow/BuildFollowUpService";
import {
  type BuildActionGuard,
  observeBuildSource
} from "../../shared/build/BuildCompletionEvidence";
import type { BuildTreeItem } from "../../tree/TreeItems";
import { promptRebuildParameterChanges } from "../../ui/buildParameterPrompts/RebuildParameterEditor";
import { seedRebuildParameterValues } from "../../ui/buildParameterPrompts/RebuildParameterValues";
import { handlePendingInputAction } from "../../ui/PendingInputActions";
import { getTreeItemLabel, requireSelection, withActionErrorMessage } from "../CommandUtils";
import { refreshEnvironment } from "./BuildCommandRefresh";
import {
  type BuildActionTarget,
  treeBuildActionTarget,
  verifyBuildSource
} from "./BuildCommandTargets";
import type { BuildCommandRefreshHost } from "./BuildCommandTypes";
import { announceQueuedBuild } from "./BuildTriggerHandlers";
import type { ReplayBuildWorkflow } from "./ReplayBuildWorkflow";

const alwaysCurrent = () => true;

interface FollowedBuildActionOptions {
  cause: TriggerCauseKind;
  errorMessage: string;
  /** Without a trailing period, for example "Rebuild requested for #12". */
  requestedMessage: string;
  action: (environment: BuildActionTarget["environment"], buildUrl: string) => Promise<void>;
}

async function runFollowedBuildAction(
  dataService: JenkinsDataService,
  buildFollowUp: BuildFollowUpService,
  refreshHost: BuildCommandRefreshHost,
  selected: BuildActionTarget,
  isCurrent: BuildActionGuard,
  options: FollowedBuildActionOptions
): Promise<void> {
  if (!isCurrent()) return;
  await withActionErrorMessage(options.errorMessage, async () => {
    const prepared = await buildFollowUp.prepare({
      kind: "cause",
      environment: selected.environment,
      sourceBuildUrl: selected.buildUrl,
      sourceBuildNumber: selected.buildNumber,
      sourceUrlKind: selected.sourceUrlKind,
      cause: options.cause,
      jobLabel: selected.jobNameHint
    });
    if (!isCurrent()) return;
    if (isCurrent !== alwaysCurrent && !(await verifyBuildSource(dataService, selected, isCurrent)))
      return;
    await options.action(selected.environment, selected.buildUrl);
    buildFollowUp.announceAndFollow(prepared, {
      requestedMessage: options.requestedMessage,
      refresh: () => refreshEnvironment(refreshHost, selected.environment.environmentId)
    });
  });
}

async function runPendingInputAction(
  dataService: JenkinsDataService,
  refreshHost: BuildCommandRefreshHost,
  item: BuildTreeItem | undefined,
  action: "approve" | "reject"
): Promise<void> {
  const selected = requireSelection(item, `Select a build to ${action} input.`);
  if (!selected) {
    return;
  }

  const run =
    selected.environment?.url &&
    typeof selected.buildUrl === "string" &&
    treeBuildActionTarget(selected);
  if (!run) {
    void vscode.window.showErrorMessage(
      "Select a numbered Jenkins build to act on its pending inputs."
    );
    return;
  }
  await handlePendingInputAction({
    dataService,
    environment: run.environment,
    buildUrl: run.buildUrl,
    run,
    label: getTreeItemLabel(selected),
    action,
    onRefresh: () => {
      refreshEnvironment(refreshHost, selected.environment.environmentId);
    }
  });
}

export async function approveInput(
  dataService: JenkinsDataService,
  refreshHost: BuildCommandRefreshHost,
  item?: BuildTreeItem
): Promise<void> {
  await runPendingInputAction(dataService, refreshHost, item, "approve");
}

export async function rejectInput(
  dataService: JenkinsDataService,
  refreshHost: BuildCommandRefreshHost,
  item?: BuildTreeItem
): Promise<void> {
  await runPendingInputAction(dataService, refreshHost, item, "reject");
}

function selectedBuild(
  item: BuildTreeItem | undefined,
  message: string
): BuildActionTarget | undefined {
  const selected = requireSelection(item, message);
  if (!selected) return undefined;
  const target = treeBuildActionTarget(selected, "submission");
  if (!target)
    void vscode.window.showInformationMessage("Unable to identify the selected Jenkins build.");
  return target;
}

export async function replayBuild(
  workflow: ReplayBuildWorkflow,
  item?: BuildTreeItem
): Promise<void> {
  const target = selectedBuild(item, "Select a build to replay.");
  if (target) await workflow.openReplay(target);
}

export async function quickReplayBuild(
  dataService: JenkinsDataService,
  buildFollowUp: BuildFollowUpService,
  refreshHost: BuildCommandRefreshHost,
  item?: BuildTreeItem
): Promise<void> {
  const selected = selectedBuild(item, "Select a build to replay.");
  if (selected) await quickReplayBuildForTarget(dataService, buildFollowUp, refreshHost, selected);
}

export async function quickReplayBuildForTarget(
  dataService: JenkinsDataService,
  buildFollowUp: BuildFollowUpService,
  refreshHost: BuildCommandRefreshHost,
  selected: BuildActionTarget,
  isCurrent: BuildActionGuard = alwaysCurrent
): Promise<void> {
  const { label } = selected;
  await runFollowedBuildAction(dataService, buildFollowUp, refreshHost, selected, isCurrent, {
    cause: "replay",
    errorMessage: `Failed to replay build ${label}`,
    requestedMessage: `Replay requested for ${label}`,
    action: (environment, buildUrl) =>
      dataService.quickReplayBuild(
        environment,
        buildUrl,
        ...(isCurrent === alwaysCurrent ? [] : [isCurrent])
      )
  });
}

export async function runReplayDraft(
  workflow: ReplayBuildWorkflow,
  refreshHost: BuildCommandRefreshHost,
  uri?: vscode.Uri
): Promise<void> {
  await workflow.runDraft(refreshHost, uri);
}

export async function rebuildBuild(
  dataService: JenkinsDataService,
  buildFollowUp: BuildFollowUpService,
  refreshHost: BuildCommandRefreshHost,
  item?: BuildTreeItem
): Promise<void> {
  const selected = selectedBuild(item, "Select a build to rebuild.");
  if (selected) await rebuildBuildForTarget(dataService, buildFollowUp, refreshHost, selected);
}

export async function rebuildBuildForTarget(
  dataService: JenkinsDataService,
  buildFollowUp: BuildFollowUpService,
  refreshHost: BuildCommandRefreshHost,
  selected: BuildActionTarget,
  isCurrent: BuildActionGuard = alwaysCurrent
): Promise<void> {
  const { label } = selected;
  await runFollowedBuildAction(dataService, buildFollowUp, refreshHost, selected, isCurrent, {
    cause: "rebuild",
    errorMessage: `Failed to rebuild ${label}`,
    requestedMessage: `Rebuild requested for ${label}`,
    action: (environment, buildUrl) =>
      dataService.rebuildBuild(
        environment,
        buildUrl,
        ...(isCurrent === alwaysCurrent ? [] : [isCurrent])
      )
  });
}

/**
 * Triggers the job with the selected build's parameter values after letting the user edit them.
 * Unlike Rebuild, this goes through buildWithParameters, so it doesn't need the Rebuild plugin
 * and is followed through its queue item.
 */
export async function rebuildBuildWithChanges(
  dataService: JenkinsDataService,
  buildFollowUp: BuildFollowUpService,
  refreshHost: BuildCommandRefreshHost,
  item?: BuildTreeItem
): Promise<void> {
  const selected = selectedBuild(item, "Select a build to rebuild with changes.");
  if (selected)
    await rebuildBuildWithChangesForTarget(dataService, buildFollowUp, refreshHost, selected);
}

export async function rebuildBuildWithChangesForTarget(
  dataService: JenkinsDataService,
  buildFollowUp: BuildFollowUpService,
  refreshHost: BuildCommandRefreshHost,
  selected: BuildActionTarget,
  isCurrent: BuildActionGuard = alwaysCurrent
): Promise<void> {
  if (!isCurrent()) return;
  const { environment, jobUrl, label } = selected;
  if (!jobUrl) {
    void vscode.window.showInformationMessage(
      "The selected build URL could not be resolved to its Jenkins job."
    );
    return;
  }

  const jobLabel = selected.jobNameHint ?? formatJobUrlLabel(jobUrl, environment.url);

  let rebuildInstead = false;
  let source = selected;
  await withActionErrorMessage(`Failed to rebuild ${label} with changes`, async () => {
    const [parameters, details] = await Promise.all([
      dataService.getJobParameters(environment, jobUrl),
      dataService.getBuildDetails(environment, selected.buildUrl, {
        includeParameters: true,
        bypassCache: true
      })
    ]);

    if (!isCurrent(details)) return;
    const evidence = observeBuildSource(selected, details);
    if (!evidence) {
      throw new Error(
        "Jenkins returned a different build. Refresh the source build and try again."
      );
    }
    source = { ...selected, ...evidence };
    if (parameters.length === 0) {
      const choice = await vscode.window.showInformationMessage(
        `${jobLabel} has no parameters. Use Rebuild instead.`,
        "Rebuild"
      );
      rebuildInstead = choice === "Rebuild";
      return;
    }

    const payload = await promptRebuildParameterChanges({
      dataService,
      environment,
      jobUrl,
      jobLabel,
      sourceLabel: label.startsWith(`${jobLabel} `) ? label.slice(jobLabel.length + 1) : label,
      sourceBuildNumber: selected.buildNumber,
      ...seedRebuildParameterValues(parameters, details.actions)
    });
    if (!payload || !isCurrent()) {
      return;
    }

    // The submitted public job endpoint owns the queue result, including custom job routes.
    // A URL advertised outside the configured base still needs its proxy translation.
    const followJobUrl =
      submittedUrlSource(environment, jobUrl) === "configured"
        ? jobUrl
        : (resolveFollowSourceJob(environment, selected.buildUrl, selected.buildNumber)?.jobUrl ??
          jobUrl);
    const prepared = await buildFollowUp.prepare({
      kind: "queue",
      environment,
      jobUrl: followJobUrl,
      label: jobLabel
    });
    if (!isCurrent()) return;
    if (isCurrent !== alwaysCurrent && !(await verifyBuildSource(dataService, source, isCurrent)))
      return;
    const result = await dataService.triggerBuildWithParameters(environment, jobUrl, payload, {
      allowEmptyParams: true,
      ...(isCurrent !== alwaysCurrent && { isCurrent })
    });
    announceQueuedBuild(buildFollowUp, refreshHost, prepared, {
      environmentId: environment.environmentId,
      queueLocation: result.queueLocation,
      requestedMessage: `Rebuild with changes requested for ${label}`
    });
  });

  // Outside the error scope above so Rebuild reports its own failures.
  if (rebuildInstead) {
    await rebuildBuildForTarget(dataService, buildFollowUp, refreshHost, source, isCurrent);
  }
}
