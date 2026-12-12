import * as vscode from "vscode";
import type { JenkinsDataService } from "../jenkins/JenkinsDataService";
import type { BuildDetailsPanelLauncher } from "../panels/BuildDetailsPanelLauncher";
import type { BuildDescriptionDraftManager } from "../services/BuildDescriptionDraftManager";
import type { BuildManagementWorkflow } from "../services/build/BuildManagementWorkflow";
import type { BuildFollowUpService } from "../services/buildFollow/BuildFollowUpService";
import type { JenkinsParameterPresetStore } from "../storage/JenkinsParameterPresetStore";
import type {
  ArtifactTreeItem,
  BuildTreeItem,
  JobTreeItem,
  PipelineTreeItem,
  WorkbenchTreeElement
} from "../tree/TreeItems";
import type { ArtifactActionHandler } from "../ui/ArtifactActionHandler";
import type { BuildLogPreviewer } from "../ui/BuildLogPreviewer";
import { type BulkCommandDependencies, createBulkCommandHandler } from "./BulkCommand";
import {
  downloadAllArtifacts,
  downloadArtifact,
  previewArtifact
} from "./build/BuildArtifactHandlers";
import {
  approveInput,
  compareWithBuild,
  type OpenableTreeItem,
  openInJenkins,
  openLastFailedBuild,
  previewBuildLog,
  quickReplayBuild,
  rebuildBuild,
  rebuildBuildWithChanges,
  rejectInput,
  replayBuild,
  runReplayDraft,
  showBuildDetails,
  triggerBuild
} from "./build/BuildCommandHandlers";
import type { BuildCommandRefreshHost } from "./build/BuildCommandTypes";
import { compareSelectedBuilds } from "./build/BuildComparisonHandlers";
import type { BuildComparisonWorkflow } from "./build/BuildComparisonWorkflow";
import {
  quickReplayBuildForTarget,
  rebuildBuildForTarget,
  rebuildBuildWithChangesForTarget
} from "./build/BuildLifecycleHandlers";
import {
  deleteBuild,
  editBuildDescription,
  editBuildDisplayName,
  keepBuildForever,
  stopKeepingBuild
} from "./build/BuildManagementHandlers";
import {
  openLastFailedBuildForTarget,
  previewBuildTarget,
  showPickedBuild
} from "./build/BuildNavigationHandlers";
import { triggerBuildForTarget } from "./build/BuildTriggerHandlers";
import type { LocalJenkinsfileReplayWorkflow } from "./build/LocalJenkinsfileReplayWorkflow";
import type { ReplayBuildWorkflow } from "./build/ReplayBuildWorkflow";
import { pickPendingInput } from "./palette/ActiveWork";
import { pickBuild, pickBuildJob } from "./palette/BuildPicker";
import { artifactFromPalette, buildHandler } from "./palette/BuildSelection";
import { pickJobForAction } from "./palette/JobPicker";
import { openInJenkinsFromPalette } from "./palette/OpenInJenkins";
import type { PaletteTargets } from "./palette/PaletteTargets";

export interface BuildManagementCommandDependencies {
  workflow: BuildManagementWorkflow;
  descriptionDraftManager: BuildDescriptionDraftManager;
}

export function registerBuildCommands(
  context: vscode.ExtensionContext,
  dataService: JenkinsDataService,
  presetStore: JenkinsParameterPresetStore,
  artifactActionHandler: ArtifactActionHandler,
  buildLogPreviewer: BuildLogPreviewer,
  comparison: BuildComparisonWorkflow,
  buildDetailsPanelLauncher: BuildDetailsPanelLauncher,
  buildFollowUp: BuildFollowUpService,
  replayBuildWorkflow: ReplayBuildWorkflow,
  localJenkinsfileReplayWorkflow: LocalJenkinsfileReplayWorkflow,
  refreshHost: BuildCommandRefreshHost,
  buildManagement: BuildManagementCommandDependencies,
  bulk: BulkCommandDependencies,
  palette?: PaletteTargets
): void {
  const { workflow: buildManagementWorkflow, descriptionDraftManager } = buildManagement;
  context.subscriptions.push(
    vscode.commands.registerCommand(
      "jenkinsWorkbench.triggerBuild",
      async (item?: JobTreeItem | PipelineTreeItem) => {
        if (item !== undefined || !palette)
          return triggerBuild(dataService, presetStore, buildFollowUp, refreshHost, item);
        const job = await palette.run("Trigger Build", async (flow) => {
          const selected = await pickJobForAction(palette, flow, "buildable");
          await selected.verify();
          return selected;
        });
        if (job)
          await triggerBuildForTarget(dataService, presetStore, buildFollowUp, refreshHost, job, {
            isCurrent: () => palette.current(job.environment)
          });
      }
    ),
    vscode.commands.registerCommand(
      "jenkinsWorkbench.abortBuild",
      createBulkCommandHandler(bulk, "stop")
    ),
    vscode.commands.registerCommand(
      "jenkinsWorkbench.abortBuild.single",
      createBulkCommandHandler(bulk, "stop", true)
    ),
    vscode.commands.registerCommand(
      "jenkinsWorkbench.terminateBuild",
      createBulkCommandHandler(bulk, "terminate")
    ),
    vscode.commands.registerCommand(
      "jenkinsWorkbench.killBuild",
      createBulkCommandHandler(bulk, "kill")
    ),
    vscode.commands.registerCommand("jenkinsWorkbench.approveInput", (item?: BuildTreeItem) =>
      item === undefined && palette
        ? pickPendingInput(palette, refreshHost, "approve")
        : approveInput(dataService, refreshHost, item)
    ),
    vscode.commands.registerCommand("jenkinsWorkbench.rejectInput", (item?: BuildTreeItem) =>
      item === undefined && palette
        ? pickPendingInput(palette, refreshHost, "reject")
        : rejectInput(dataService, refreshHost, item)
    ),
    vscode.commands.registerCommand(
      "jenkinsWorkbench.replayBuild",
      buildHandler(
        palette,
        "Replay Build",
        { pipeline: true, enabled: true },
        (item) => replayBuild(replayBuildWorkflow, item),
        (target, current) => replayBuildWorkflow.openReplay(target, current)
      )
    ),
    vscode.commands.registerCommand(
      "jenkinsWorkbench.replayWithLocalJenkinsfile",
      (input?: BuildTreeItem | vscode.Uri) => {
        if (
          input !== undefined &&
          !(input instanceof vscode.Uri) &&
          (!input ||
            typeof input !== "object" ||
            !("buildUrl" in input) ||
            typeof input.buildUrl !== "string" ||
            !input.buildUrl ||
            !input.environment?.url ||
            (input.buildNumber !== undefined && !Number.isSafeInteger(input.buildNumber)))
        )
          return;
        return input !== undefined || !palette
          ? localJenkinsfileReplayWorkflow.run(refreshHost, input)
          : localJenkinsfileReplayWorkflow.runFromPalette(
              refreshHost,
              (resolver) =>
                palette.run("Replay with Local Jenkinsfile", async (flow) => {
                  const sourceUri = await resolver.resolve(undefined, flow);
                  if (!sourceUri) return;
                  const target = await pickBuild(palette, flow, {
                    sourceUri,
                    pipeline: true,
                    running: false,
                    enabled: true
                  });
                  return { sourceUri, target };
                }),
              (environment) => palette.current(environment)
            );
      }
    ),
    vscode.commands.registerCommand(
      "jenkinsWorkbench.quickReplayBuild",
      buildHandler(
        palette,
        "Quick Replay Build",
        { pipeline: true, enabled: true },
        (item) => quickReplayBuild(dataService, buildFollowUp, refreshHost, item),
        (target, current) =>
          quickReplayBuildForTarget(dataService, buildFollowUp, refreshHost, target, current)
      )
    ),
    vscode.commands.registerCommand("jenkinsWorkbench.runReplayDraft", (uri?: vscode.Uri) =>
      runReplayDraft(replayBuildWorkflow, refreshHost, uri)
    ),
    vscode.commands.registerCommand(
      "jenkinsWorkbench.rebuildBuild",
      buildHandler(
        palette,
        "Rebuild",
        { enabled: true },
        (item) => rebuildBuild(dataService, buildFollowUp, refreshHost, item),
        (target, current) =>
          rebuildBuildForTarget(dataService, buildFollowUp, refreshHost, target, current)
      )
    ),
    vscode.commands.registerCommand(
      "jenkinsWorkbench.rebuildBuildWithChanges",
      buildHandler(
        palette,
        "Rebuild with Changes…",
        { enabled: true },
        (item) => rebuildBuildWithChanges(dataService, buildFollowUp, refreshHost, item),
        (target, current) =>
          rebuildBuildWithChangesForTarget(dataService, buildFollowUp, refreshHost, target, current)
      )
    ),
    vscode.commands.registerCommand("jenkinsWorkbench.openInJenkins", (item?: OpenableTreeItem) =>
      item === undefined && palette ? openInJenkinsFromPalette(palette) : openInJenkins(item)
    ),
    vscode.commands.registerCommand("jenkinsWorkbench.compareWithBuild", (item?: BuildTreeItem) =>
      compareWithBuild(comparison, item)
    ),
    vscode.commands.registerCommand(
      "jenkinsWorkbench.compareSelectedBuilds",
      (item?: WorkbenchTreeElement, selection?: readonly WorkbenchTreeElement[]) =>
        compareSelectedBuilds(comparison, bulk.treeBulkSelection.resolve(item, selection))
    ),
    vscode.commands.registerCommand(
      "jenkinsWorkbench.showBuildDetails",
      buildHandler(
        palette,
        "View Build Details",
        { allowUrl: true },
        (item) => showBuildDetails(buildDetailsPanelLauncher, item),
        (target) => showPickedBuild(buildDetailsPanelLauncher, target)
      )
    ),
    vscode.commands.registerCommand(
      "jenkinsWorkbench.openLastFailedBuild",
      async (item?: JobTreeItem | PipelineTreeItem) => {
        if (item !== undefined || !palette)
          return openLastFailedBuild(dataService, buildDetailsPanelLauncher, item);
        const job = await palette.run("Open Last Failed Build", (flow) =>
          pickBuildJob(palette, flow)
        );
        if (job) await openLastFailedBuildForTarget(dataService, buildDetailsPanelLauncher, job);
      }
    ),
    vscode.commands.registerCommand(
      "jenkinsWorkbench.previewBuildLog",
      buildHandler(
        palette,
        "Preview Build Logs",
        {},
        (item) => previewBuildLog(buildLogPreviewer, item, palette?.tailer),
        (target) => previewBuildTarget(buildLogPreviewer, target, palette?.tailer)
      )
    ),
    vscode.commands.registerCommand(
      "jenkinsWorkbench.previewArtifact",
      (item?: ArtifactTreeItem) =>
        item === undefined && palette
          ? artifactFromPalette(palette, artifactActionHandler, "preview")
          : previewArtifact(artifactActionHandler, item)
    ),
    vscode.commands.registerCommand(
      "jenkinsWorkbench.downloadArtifact",
      (item?: ArtifactTreeItem) =>
        item === undefined && palette
          ? artifactFromPalette(palette, artifactActionHandler, "download")
          : downloadArtifact(artifactActionHandler, item)
    ),
    vscode.commands.registerCommand(
      "jenkinsWorkbench.downloadAllArtifacts",
      (item?: BuildTreeItem) =>
        item === undefined && palette
          ? artifactFromPalette(palette, artifactActionHandler, "downloadAll")
          : downloadAllArtifacts(artifactActionHandler, item)
    ),
    vscode.commands.registerCommand(
      "jenkinsWorkbench.deleteBuild",
      buildHandler(
        palette,
        "Delete Build",
        { running: false },
        (item) => deleteBuild(buildManagementWorkflow, item),
        (target, current) => buildManagementWorkflow.deleteBuild(target, current)
      )
    ),
    vscode.commands.registerCommand(
      "jenkinsWorkbench.keepBuildForever",
      buildHandler(
        palette,
        "Keep Build Forever",
        { kept: false },
        (item) => keepBuildForever(buildManagementWorkflow, item),
        (target, current) => buildManagementWorkflow.setKeepForever(target, true, current)
      )
    ),
    vscode.commands.registerCommand(
      "jenkinsWorkbench.stopKeepingBuild",
      buildHandler(
        palette,
        "Stop Keeping Build Forever",
        { kept: true },
        (item) => stopKeepingBuild(buildManagementWorkflow, item),
        (target, current) => buildManagementWorkflow.setKeepForever(target, false, current)
      )
    ),
    vscode.commands.registerCommand(
      "jenkinsWorkbench.editBuildDescription",
      buildHandler(
        palette,
        "Edit Build Description",
        {},
        (item) => editBuildDescription(buildManagementWorkflow, item),
        (target, current) => buildManagementWorkflow.editDescription(target, {}, current)
      )
    ),
    vscode.commands.registerCommand(
      "jenkinsWorkbench.editBuildDisplayName",
      buildHandler(
        palette,
        "Edit Build Display Name",
        {},
        (item) => editBuildDisplayName(buildManagementWorkflow, item),
        (target, current) => buildManagementWorkflow.editDisplayName(target, current)
      )
    ),
    vscode.commands.registerCommand("jenkinsWorkbench.submitBuildDescription", (uri?: vscode.Uri) =>
      buildManagementWorkflow.submitDescriptionDraft(uri)
    ),
    // The draft manager is built at activation; the workflow resolves on the first manual save.
    descriptionDraftManager.onDidRequestSubmit((uri) => {
      void buildManagementWorkflow.submitDescriptionDraft(uri);
    })
  );
}

export type { BuildCommandRefreshHost };
