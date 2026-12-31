import type * as vscode from "vscode";
import { registerBuildCommands } from "../commands/BuildCommands";
import { registerBuildDiagnosticCommands } from "../commands/BuildDiagnosticCommands";
import { registerBuildFollowCommands } from "../commands/BuildFollowCommands";
import { registerBuildLinkCommands } from "../commands/BuildLinkCommands";
import { registerCurrentBranchCommands } from "../commands/CurrentBranchCommands";
import { registerCommitSearchCommand } from "../commands/commitSearch/CommitSearchCommand";
import { registerEnvironmentCommands } from "../commands/EnvironmentCommands";
import { registerHistoryCommands } from "../commands/HistoryCommands";
import { registerJenkinsfileCommands } from "../commands/JenkinsfileCommands";
import { registerJobCommands } from "../commands/JobCommands";
import { registerNodeCapacityCommands } from "../commands/NodeCapacityCommands";
import { registerNodeCommands } from "../commands/NodeCommands";
import { registerPinCommands } from "../commands/PinCommands";
import { registerQueueCommands } from "../commands/QueueCommands";
import { registerRefreshCommands } from "../commands/RefreshCommands";
import { registerSearchCommands } from "../commands/SearchCommands";
import { registerWatchCommands } from "../commands/WatchCommands";
import { buildDetailsCurrentBuildProvider } from "../panels/BuildDetailsPanel";
import type { ExtensionContainer } from "./container/ExtensionContainer";

export function registerExtensionCommands(
  context: vscode.ExtensionContext,
  container: ExtensionContainer
): void {
  // Command handlers capture lazy references; services are built when a command first runs.
  const environmentStore = container.lazy("environmentStore");
  const browserSsoAuthenticator = container.lazy("browserSsoAuthenticator");
  const presetStore = container.lazy("presetStore");
  const watchStore = container.lazy("watchStore");
  const pinStore = container.lazy("pinStore");
  const clientProvider = container.lazy("clientProvider");
  const environmentUrlRebaseService = container.lazy("environmentUrlRebaseService");
  const dataService = container.lazy("dataService");
  const artifactActionHandler = container.lazy("artifactActionHandler");
  const buildLogPreviewer = container.lazy("buildLogPreviewer");
  const buildDetailsPanelLauncher = container.lazy("buildDetailsPanelLauncher");
  const buildFollowUpService = container.lazy("buildFollowUpService");
  const buildCompletionTracker = container.lazy("buildCompletionTracker");
  const replayBuildWorkflow = container.lazy("replayBuildWorkflow");
  const localJenkinsfileReplayWorkflow = container.lazy("localJenkinsfileReplayWorkflow");
  const buildManagementWorkflow = container.lazy("buildManagementWorkflow");
  const buildDescriptionDraftManager = container.lazy("buildDescriptionDraftManager");
  const viewStateStore = container.lazy("viewStateStore");
  const treeNavigator = container.lazy("treeNavigator");
  const treeDataProvider = container.lazy("treeDataProvider");
  const treeExpansionState = container.lazy("treeExpansionState");
  const jenkinsfileValidationCoordinator = container.lazy("jenkinsfileValidationCoordinator");
  const jenkinsfileEnvironmentResolver = container.lazy("jenkinsfileEnvironmentResolver");
  const jenkinsfileStepCatalogService = container.lazy("jenkinsfileStepCatalogService");
  const jobConfigPreviewer = container.lazy("jobConfigPreviewer");
  const workspacePreviewer = container.lazy("workspacePreviewer");
  const jobConfigDraftManager = container.lazy("jobConfigDraftManager");
  const jobConfigUpdateWorkflow = container.lazy("jobConfigUpdateWorkflow");
  const refreshHost = container.lazy("refreshHost");
  const currentBranchWorkflowService = container.lazy("currentBranchWorkflowService");
  const diagnosticBindingStore = container.lazy("diagnosticBindingStore");
  const buildDiagnosticsCoordinator = container.lazy("buildDiagnosticsCoordinator");
  const palette = container.lazy("paletteTargets");
  const bulk = {
    palette,
    bulkActionService: container.lazy("bulkActionService"),
    treeBulkSelection: container.lazy("treeBulkSelection")
  };

  registerEnvironmentCommands(
    context,
    environmentStore,
    container.lazy("declaredEnvironmentRegistry"),
    // Holds lazy store references, so building the list builds no store.
    container.get("environmentRecordParticipants"),
    browserSsoAuthenticator,
    clientProvider,
    environmentUrlRebaseService,
    refreshHost,
    container.lazy("environmentDiagnosticsPanelLauncher"),
    {
      source: container.lazy("declaredEnvironmentSource"),
      adoption: container.lazy("environmentAdoptionService")
    }
  );

  registerBuildCommands(
    context,
    dataService,
    presetStore,
    artifactActionHandler,
    buildLogPreviewer,
    container.lazy("buildComparisonWorkflow"),
    buildDetailsPanelLauncher,
    buildFollowUpService,
    replayBuildWorkflow,
    localJenkinsfileReplayWorkflow,
    refreshHost,
    {
      workflow: buildManagementWorkflow,
      descriptionDraftManager: buildDescriptionDraftManager
    },
    bulk,
    palette
  );

  registerBuildFollowCommands(context, buildCompletionTracker, palette);
  registerBuildLinkCommands(
    context,
    {
      dataService,
      buildDetailsPanelLauncher,
      // Reads the open panel directly so palette copies don't build the launcher's services.
      currentBuild: buildDetailsCurrentBuildProvider,
      environmentUrlResolver: container.lazy("environmentUrlResolver"),
      jobDeepLinkHandler: container.lazy("jobDeepLinkHandler"),
      currentBranchWorkflowService
    },
    palette
  );

  registerCommitSearchCommand(context, {
    palette,
    followedBuildActions: container.lazy("followedBuildActions"),
    repositoryLinkStore: container.lazy("repositoryLinkStore"),
    currentBranchRepositoryResolver: container.lazy("currentBranchRepositoryResolver")
  });
  registerCurrentBranchCommands(context, currentBranchWorkflowService, palette);
  registerHistoryCommands(
    context,
    dataService,
    environmentStore,
    container.lazy("jobHistoryPanelLauncher")
  );

  registerJobCommands(
    context,
    dataService,
    environmentStore,
    jobConfigPreviewer,
    workspacePreviewer,
    refreshHost,
    jobConfigDraftManager,
    jobConfigUpdateWorkflow,
    presetStore,
    pinStore,
    watchStore,
    diagnosticBindingStore,
    container.lazy("repositoryLinkStore"),
    container.lazy("multibranchScanService"),
    container.lazy("multibranchScanLogViewer"),
    palette
  );

  registerBuildDiagnosticCommands(context, buildDiagnosticsCoordinator);

  registerNodeCommands(context, dataService, refreshHost, environmentStore, palette);
  registerNodeCapacityCommands(
    context,
    dataService,
    environmentStore,
    refreshHost,
    buildDetailsPanelLauncher
  );

  registerQueueCommands(context, bulk);

  registerWatchCommands(context, bulk, () => treeDataProvider.refreshWatchPreferences());

  registerPinCommands(context, dataService, pinStore, refreshHost, bulk);

  registerSearchCommands(
    context,
    environmentStore,
    dataService,
    viewStateStore,
    treeNavigator,
    palette
  );

  registerRefreshCommands(context, treeDataProvider, treeExpansionState, refreshHost);

  registerJenkinsfileCommands(
    context,
    jenkinsfileValidationCoordinator,
    jenkinsfileEnvironmentResolver,
    environmentStore,
    jenkinsfileStepCatalogService
  );
}
