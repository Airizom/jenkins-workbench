import * as vscode from "vscode";
import type { EnvironmentScopedRefreshHost } from "../extension/ExtensionRefreshHost";
import type { JenkinsDataService } from "../jenkins/JenkinsDataService";
import type { JobConfigDraftManager } from "../services/JobConfigDraftManager";
import type { MultibranchScanLogViewer } from "../services/multibranchScan/MultibranchScanLogViewer";
import type { MultibranchScanService } from "../services/multibranchScan/MultibranchScanService";
import type { MultibranchScanTarget } from "../services/multibranchScan/MultibranchScanState";
import { resolveMultibranchScanTarget } from "../services/multibranchScan/MultibranchScanTargetResolver";
import type { JenkinsDiagnosticProfileBindingStore } from "../storage/JenkinsDiagnosticProfileBindingStore";
import type { JenkinsEnvironmentStore } from "../storage/JenkinsEnvironmentStore";
import type { JenkinsParameterPresetStore } from "../storage/JenkinsParameterPresetStore";
import type { JenkinsPinStore } from "../storage/JenkinsPinStore";
import type { JenkinsRepositoryLinkStore } from "../storage/JenkinsRepositoryLinkStore";
import type { JenkinsWatchStore } from "../storage/JenkinsWatchStore";
import type {
  JenkinsFolderTreeItem,
  JobTreeItem,
  PipelineTreeItem,
  WorkspaceFileTreeItem
} from "../tree/TreeItems";
import type { JobConfigPreviewer } from "../ui/JobConfigPreviewer";
import type { WorkspacePreviewer } from "../ui/WorkspacePreviewer";
import { createEnvironmentRefreshCallback, withActionErrorMessage } from "./CommandUtils";
import {
  copyJob,
  deleteJob,
  disableJob,
  enableJob,
  type JobActionDependencies,
  type JobActionInput,
  newItem,
  renameJob,
  scanMultibranch,
  scanMultibranchTarget
} from "./job/JobActionHandlers";
import { viewJobConfig } from "./job/JobCommandHandlers";
import type { JobConfigUpdateWorkflow } from "./job/JobConfigUpdateWorkflow";
import {
  JobNewItemTargetResolver,
  type JobNewItemTreeTarget
} from "./job/JobNewItemTargetResolver";
import { JobNewItemWorkflow } from "./job/JobNewItemWorkflow";
import { previewWorkspaceFile } from "./job/JobWorkspaceHandlers";
import {
  type JobStateFilter,
  pickJobForAction,
  pickMultibranch,
  pickWorkspaceFile
} from "./palette/JobPicker";
import type { PaletteTargets } from "./palette/PaletteTargets";

export function registerJobCommands(
  context: vscode.ExtensionContext,
  dataService: JenkinsDataService,
  environmentStore: JenkinsEnvironmentStore,
  jobConfigPreviewer: JobConfigPreviewer,
  workspacePreviewer: WorkspacePreviewer,
  refreshHost: EnvironmentScopedRefreshHost,
  draftManager: JobConfigDraftManager,
  workflow: JobConfigUpdateWorkflow,
  presetStore: JenkinsParameterPresetStore,
  pinStore: JenkinsPinStore,
  watchStore: JenkinsWatchStore,
  bindingStore: JenkinsDiagnosticProfileBindingStore,
  repositoryLinkStore: JenkinsRepositoryLinkStore,
  scanService: MultibranchScanService,
  scanLogViewer: MultibranchScanLogViewer,
  palette?: PaletteTargets
): void {
  const newItemTargetResolver = new JobNewItemTargetResolver(environmentStore);
  const newItemWorkflow = new JobNewItemWorkflow({
    dataService,
    repositoryLinkStore,
    scanService,
    onEnvironmentChanged: createEnvironmentRefreshCallback(refreshHost)
  });

  const actionDeps: JobActionDependencies = {
    scanService,
    dataService,
    newItemTargetResolver,
    newItemWorkflow,
    presetStore,
    pinStore,
    watchStore,
    bindingStore,
    refreshHost
  };

  function withJob(
    title: string,
    run: (item?: JobActionInput) => Promise<void>,
    state?: JobStateFilter
  ) {
    return async (item?: JobTreeItem | PipelineTreeItem) => {
      if (item !== undefined || !palette) return run(item);
      const target = await palette.run(title, (flow) => pickJobForAction(palette, flow, state));
      if (target) await run(target);
    };
  }

  context.subscriptions.push(
    vscode.commands.registerCommand(
      "jenkinsWorkbench.viewMultibranchScanLog",
      async (argument?: JenkinsFolderTreeItem | MultibranchScanTarget) => {
        const item =
          argument === undefined && palette
            ? await palette.run("View Scan Log", (flow) => pickMultibranch(palette, flow))
            : argument;
        if (argument === undefined && palette && !item) return;
        if (!item || ("folderKind" in item && item.folderKind !== "multibranch")) {
          void vscode.window.showInformationMessage(
            "Select a multibranch folder to view its scan log."
          );
          return;
        }
        const target: MultibranchScanTarget = {
          environment: item.environment,
          folderUrl: item.folderUrl,
          label: typeof item.label === "string" ? item.label : (item.label?.label ?? "Multibranch")
        };
        await withActionErrorMessage("Unable to open the scan log", async () => {
          await scanLogViewer.open(await resolveMultibranchScanTarget(target, environmentStore));
        });
      }
    ),
    vscode.commands.registerCommand(
      "jenkinsWorkbench.viewJobConfig",
      withJob("View Job Config", (item) => viewJobConfig(dataService, jobConfigPreviewer, item))
    ),
    vscode.commands.registerCommand(
      "jenkinsWorkbench.updateJobConfig",
      withJob("Update Job Config", (item) => workflow.startUpdate(item))
    ),
    vscode.commands.registerCommand("jenkinsWorkbench.submitJobConfig", (uri?: vscode.Uri) =>
      workflow.submitDraft(refreshHost, uri)
    ),
    vscode.commands.registerCommand("jenkinsWorkbench.newItem", (item?: JobNewItemTreeTarget) =>
      newItem(actionDeps, item)
    ),
    vscode.commands.registerCommand(
      "jenkinsWorkbench.scanMultibranch",
      async (item?: JenkinsFolderTreeItem) => {
        if (item !== undefined || !palette) return scanMultibranch(actionDeps, item);
        const target = await palette.run("Scan Repository Now", (flow) =>
          pickMultibranch(palette, flow, "scan")
        );
        if (target) await scanMultibranchTarget(actionDeps, target);
      }
    ),
    vscode.commands.registerCommand(
      "jenkinsWorkbench.enableJob",
      withJob("Enable Job", (item) => enableJob(actionDeps, item), "disabled")
    ),
    vscode.commands.registerCommand(
      "jenkinsWorkbench.disableJob",
      withJob("Disable Job", (item) => disableJob(actionDeps, item), "enabled")
    ),
    vscode.commands.registerCommand(
      "jenkinsWorkbench.renameJob",
      withJob("Rename Job", (item) => renameJob(actionDeps, item))
    ),
    vscode.commands.registerCommand(
      "jenkinsWorkbench.deleteJob",
      withJob("Delete Job", (item) => deleteJob(actionDeps, item))
    ),
    vscode.commands.registerCommand(
      "jenkinsWorkbench.copyJob",
      withJob("Copy Job", (item) => copyJob(actionDeps, item))
    ),
    vscode.commands.registerCommand(
      "jenkinsWorkbench.previewWorkspaceFile",
      async (item?: WorkspaceFileTreeItem) => {
        if (item !== undefined || !palette) return previewWorkspaceFile(workspacePreviewer, item);
        const target = await palette.run("Preview Workspace File", (flow) =>
          pickWorkspaceFile(palette, flow)
        );
        if (target) await previewWorkspaceFile(workspacePreviewer, target);
      }
    )
  );

  context.subscriptions.push(
    draftManager.onDidRequestSubmit((uri) => {
      void workflow.submitDraft(refreshHost, uri);
    })
  );
}
