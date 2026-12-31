import type * as vscode from "vscode";
import { BuildDiagnosticsCoordinator } from "../../buildDiagnostics/BuildDiagnosticsCoordinator";
import {
  BuildComparisonSelection,
  BuildComparisonWorkflow
} from "../../commands/build/BuildComparisonWorkflow";
import { BuildDetailsActionService } from "../../commands/build/BuildDetailsActionService";
import { BulkActionService } from "../../commands/bulk/BulkActionService";
import { recoverEnvironmentConnection } from "../../commands/environment/EnvironmentConnectionRecovery";
import { PaletteTargets } from "../../commands/palette/PaletteTargets";
import { CurrentBranchActionExecutor } from "../../currentBranch/CurrentBranchActionExecutor";
import { CurrentBranchCommandMapper } from "../../currentBranch/CurrentBranchCommandMapper";
import { CurrentBranchCommitHistory } from "../../currentBranch/CurrentBranchCommitHistory";
import { CurrentBranchCommitWatchService } from "../../currentBranch/CurrentBranchCommitWatchService";
import { VscodeCurrentBranchGitHubPullRequestAdapter } from "../../currentBranch/CurrentBranchGitHubPullRequestAdapter";
import { CurrentBranchJenkinsService } from "../../currentBranch/CurrentBranchJenkinsService";
import { CurrentBranchLinkResolver } from "../../currentBranch/CurrentBranchLinkResolver";
import { CurrentBranchLinkWorkflowService } from "../../currentBranch/CurrentBranchLinkWorkflowService";
import { CurrentBranchPullRequestJobNameMatcher } from "../../currentBranch/CurrentBranchPullRequestJobMatcher";
import { CurrentBranchRefreshCoordinator } from "../../currentBranch/CurrentBranchRefreshCoordinator";
import { CurrentBranchRepositoryResolver } from "../../currentBranch/CurrentBranchRepositoryResolver";
import { CurrentBranchStatusBar } from "../../currentBranch/CurrentBranchStatusBar";
import { CurrentBranchStatusResolver } from "../../currentBranch/CurrentBranchStatusResolver";
import { CurrentBranchTargetResolver } from "../../currentBranch/CurrentBranchTargetResolver";
import { CurrentBranchWorkflowService } from "../../currentBranch/CurrentBranchWorkflowService";
import { HistoryBaselineResolver, HistoryBaselineStore } from "../../history/HistoryBaseline";
import { HistoryService } from "../../history/HistoryService";
import { isCurrentController } from "../../jenkins/JenkinsEnvironmentRef";
import { JenkinsfileCompletionProvider } from "../../jenkinsfile/editor/JenkinsfileCompletionProvider";
import { JenkinsfileDefinitionProvider } from "../../jenkinsfile/editor/JenkinsfileDefinitionProvider";
import { JenkinsfileDocumentSymbolProvider } from "../../jenkinsfile/editor/JenkinsfileDocumentSymbolProvider";
import { JenkinsfileLibraryHoverProvider } from "../../jenkinsfile/editor/JenkinsfileLibraryHoverProvider";
import { JenkinsfileMemberHoverProvider } from "../../jenkinsfile/editor/JenkinsfileMemberHoverProvider";
import { JenkinsfileSignatureHelpProvider } from "../../jenkinsfile/editor/JenkinsfileSignatureHelpProvider";
import { JenkinsfileStepHoverProvider } from "../../jenkinsfile/editor/JenkinsfileStepHoverProvider";
import { BuildComparePanelLauncher } from "../../panels/BuildComparePanelLauncher";
import { BuildDetailsPanel } from "../../panels/BuildDetailsPanel";
import { BuildDetailsPanelLauncher } from "../../panels/BuildDetailsPanelLauncher";
import type { BuildCompareOptions } from "../../panels/buildCompare/BuildCompareOptions";
import { BuildDetailsBackendAdapter } from "../../panels/buildDetails/BuildDetailsBackend";
import { EnvironmentDiagnosticsPanelLauncher } from "../../panels/EnvironmentDiagnosticsPanel";
import { JobHistoryPanelLauncher } from "../../panels/JobHistoryPanelLauncher";
import { createBuildInspectionBackend } from "../../panels/shared/backend/BuildInspectionBackend";
import { JenkinsQueuePoller } from "../../queue/JenkinsQueuePoller";
import { BuildManagementWorkflow } from "../../services/build/BuildManagementWorkflow";
import { BuildCompletionTracker } from "../../services/buildFollow/BuildCompletionTracker";
import { BuildFollowUpService } from "../../services/buildFollow/BuildFollowUpService";
import { CoverageDecorationService } from "../../services/CoverageDecorationService";
import { JenkinsStatusRefreshService } from "../../services/JenkinsStatusRefreshService";
import { MultibranchScanLogViewer } from "../../services/multibranchScan/MultibranchScanLogViewer";
import { completeMultibranchScan } from "../../services/multibranchScan/MultibranchScanNotifications";
import { MultibranchScanService } from "../../services/multibranchScan/MultibranchScanService";
import type { JenkinsWorkbenchTreeDataProvider } from "../../tree/TreeDataProvider";
import { JenkinsfileHoverProvider } from "../../validation/editor/JenkinsfileHoverProvider";
import { JenkinsfileQuickFixProvider } from "../../validation/editor/JenkinsfileQuickFixProvider";
import { JenkinsfileValidationCodeLensProvider } from "../../validation/editor/JenkinsfileValidationCodeLensProvider";
import { JenkinsfileValidationHoverProvider } from "../../validation/editor/JenkinsfileValidationHoverProvider";
import { JenkinsStatusPoller } from "../../watch/JenkinsStatusPoller";
import type { PartialExtensionProviderCatalog } from "../container/ExtensionContainer";
import {
  getExtensionConfiguration,
  getFollowTriggeredBuilds,
  getPersistFollowedBuilds,
  getWatchNotificationOptions
} from "../ExtensionConfig";
import { createExtensionRefreshHost } from "../ExtensionRefreshHost";
import { JenkinsEnvironmentUrlResolver } from "../JenkinsEnvironmentUrlResolver";
import { JenkinsWorkbenchDeepLinkBuildHandler } from "../JenkinsWorkbenchDeepLinkBuildHandler";
import { JenkinsWorkbenchDeepLinkCompareHandler } from "../JenkinsWorkbenchDeepLinkCompareHandler";
import { JenkinsWorkbenchDeepLinkJobHandler } from "../JenkinsWorkbenchDeepLinkJobHandler";
import { JenkinsWorkbenchUriHandler } from "../JenkinsWorkbenchUriHandler";
import { VscodeStatusNotifier } from "../VscodeStatusNotifier";

export interface RuntimeProviderOptions {
  context: vscode.ExtensionContext;
  extensionUri: vscode.Uri;
  buildCompareOptionsProvider: () => BuildCompareOptions;
  currentBranchPullRequestJobNamePatterns: readonly string[];
  statusRefreshIntervalSeconds: number;
  watchErrorThreshold: number;
  queuePollIntervalSeconds: number;
}

export function createRuntimeProviderCatalog(options: RuntimeProviderOptions) {
  return {
    paletteTargets: (container) => {
      const service = new PaletteTargets({
        store: container.lazy("environmentStore"),
        data: container.lazy("dataService"),
        watches: container.lazy("watchStore"),
        pins: container.lazy("pinStore"),
        branch: container.lazy("currentBranchWorkflowService"),
        history: container.lazy("historyService"),
        pending: container.lazy("pendingInputCoordinator"),
        tracker: container.lazy("buildCompletionTracker"),
        tailer: container.lazy("buildLogTailer"),
        urls: container.lazy("environmentUrlResolver"),
        tree: container.lazy("treeView")
      });
      options.context.subscriptions.push(service);
      return service;
    },
    environmentDiagnosticsPanelLauncher: (container) => {
      const launcher = new EnvironmentDiagnosticsPanelLauncher({
        extensionUri: options.extensionUri,
        store: container.get("environmentStore"),
        service: container.get("environmentDiagnosticsService"),
        recover: async (action, environment) => {
          if (action === "retry" || action === "openJenkins") {
            return false;
          }
          return recoverEnvironmentConnection(
            {
              store: container.get("environmentStore"),
              registry: container.get("declaredEnvironmentRegistry"),
              browserSsoAuthenticator: container.get("browserSsoAuthenticator"),
              clientProvider: container.get("clientProvider"),
              urlRebaseService: container.get("environmentUrlRebaseService"),
              refreshHost: container.get("refreshHost"),
              suppressDiagnosticsOffer: true
            },
            action,
            environment
          );
        }
      });
      options.context.subscriptions.push(launcher);
      return launcher;
    },
    multibranchScanService: (container) => {
      const service = new MultibranchScanService(
        container.get("dataService"),
        container.get("multibranchScanState")
      );
      options.context.subscriptions.push(
        service,
        service.onDidComplete((state) => {
          void completeMultibranchScan(state, container.get("refreshHost"), () =>
            container.get("currentBranchService").refresh({ force: true })
          ).catch((error) => console.warn("Unable to report scan completion.", error));
        }),
        container.get("environmentStore").onDidChange((change) => {
          if (
            change.kind === "environment-removed" ||
            (change.kind === "environment-updated" &&
              (change.urlChanged || change.tlsPolicyChanged))
          ) {
            service.stopEnvironment(
              change.environmentId,
              "Tracking stopped because the Jenkins environment changed. Open the scan log again to reconnect."
            );
          }
        })
      );
      return service;
    },
    multibranchScanLogViewer: (container) => {
      const viewer = new MultibranchScanLogViewer(
        container.get("multibranchScanService"),
        container.get("multibranchScanState"),
        container.get("artifactPreviewProvider")
      );
      options.context.subscriptions.push(viewer);
      return viewer;
    },
    bulkActionService: (container) => {
      const service = new BulkActionService({
        isCurrentController: (ref) => isCurrentController(container.get("environmentStore"), ref),
        dataService: container.get("dataService"),
        watchStore: container.get("watchStore"),
        pinStore: container.get("pinStore"),
        refreshHost: container.get("refreshHost")
      });
      options.context.subscriptions.push(service);
      return service;
    },
    historyService: (container) => {
      const service = new HistoryService(container.get("dataService"));
      options.context.subscriptions.push(
        service,
        container.get("environmentStore").onDidChange(() => service.invalidate())
      );
      return service;
    },
    historyBaselineStore: (_container) => new HistoryBaselineStore(options.context),
    historyBaselineResolver: (container) =>
      new HistoryBaselineResolver(
        container.get("dataService"),
        container.get("historyService"),
        container.get("historyBaselineStore")
      ),
    historyDependencies: (container) => ({
      environments: container.get("environmentStore"),
      history: container.get("historyService"),
      baseline: container.get("historyBaselineResolver"),
      data: container.get("dataService"),
      openBuild: (environment, buildUrl, selectedRun, pipelineNodeSelection) =>
        container
          .get("buildDetailsPanelLauncher")
          .show({ environment, buildUrl, selectedRun, pipelineNodeSelection }),
      compare: (environment, baselineBuildUrl, targetBuildUrl, expectedRuns, historyJobUrl) =>
        container
          .get("buildComparePanelLauncher")
          .show({ environment, baselineBuildUrl, targetBuildUrl, expectedRuns, historyJobUrl }),
      openJob: (environment, jobUrl) =>
        container.get("jobHistoryPanelLauncher").show(environment, jobUrl)
    }),
    jobHistoryPanelLauncher: (container) => {
      const launcher = new JobHistoryPanelLauncher(
        container.get("historyDependencies"),
        options.extensionUri,
        container.get("environmentStore")
      );
      options.context.subscriptions.push(launcher);
      return launcher;
    },
    statusRefreshService: (_container) =>
      new JenkinsStatusRefreshService(options.statusRefreshIntervalSeconds),
    statusNotifier: (container) => {
      const notifier = new VscodeStatusNotifier(
        () => getWatchNotificationOptions(getExtensionConfiguration()),
        {
          store: container.get("environmentStore"),
          dataService: container.get("dataService"),
          actions: container.lazy("followedBuildActions"),
          watches: container.lazy("watchStore"),
          diagnostics: container.lazy("environmentDiagnosticsPanelLauncher")
        }
      );
      options.context.subscriptions.push(notifier);
      return notifier;
    },
    currentBranchRepositoryResolver: (_container) => new CurrentBranchRepositoryResolver(),
    commitHistory: (container) => new CurrentBranchCommitHistory(container.get("dataService")),
    commitWatchService: (container) =>
      new CurrentBranchCommitWatchService(
        container.get("commitWatchStore"),
        container.get("commitHistory"),
        container.get("dataService"),
        container.get("environmentStore"),
        container.get("statusRefreshService"),
        container.lazy("buildDetailsPanelLauncher")
      ),
    currentBranchLinkResolver: (container) =>
      new CurrentBranchLinkResolver(
        container.get("environmentStore"),
        container.get("repositoryLinkStore")
      ),
    currentBranchGitHubPullRequestAdapter: (_container) =>
      new VscodeCurrentBranchGitHubPullRequestAdapter(),
    currentBranchPullRequestJobMatcher: (_container) =>
      new CurrentBranchPullRequestJobNameMatcher(options.currentBranchPullRequestJobNamePatterns),
    currentBranchRefreshCoordinator: (_container) => new CurrentBranchRefreshCoordinator(),
    currentBranchTargetResolver: (container) =>
      new CurrentBranchTargetResolver(
        container.get("dataService"),
        container.get("currentBranchGitHubPullRequestAdapter"),
        container.get("currentBranchPullRequestJobMatcher")
      ),
    currentBranchStatusResolver: (container) =>
      new CurrentBranchStatusResolver(
        container.get("dataService"),
        container.get("currentBranchTargetResolver"),
        container.get("commitHistory")
      ),
    currentBranchLinkWorkflowService: (container) =>
      new CurrentBranchLinkWorkflowService(
        container.get("environmentStore"),
        container.get("dataService"),
        container.get("repositoryLinkStore"),
        container.lazy("multibranchScanService")
      ),
    currentBranchCommandMapper: (_container) => new CurrentBranchCommandMapper(),
    coverageDecorationService: (container) => {
      // Built with the first Build Details panel; it owns editor decorations until deactivation.
      const service = new CoverageDecorationService(container.get("repositoryLinkStore"));
      options.context.subscriptions.push(service);
      return service;
    },
    buildDiagnosticsCoordinator: (container) =>
      new BuildDiagnosticsCoordinator(
        container.get("dataService"),
        container.get("currentBranchService"),
        container.get("currentBranchRepositoryResolver"),
        container.get("diagnosticBindingStore"),
        container.get("repositoryLinkStore"),
        container.get("statusRefreshService")
      ),
    buildDetailsActionService: (container) =>
      new BuildDetailsActionService({
        management: container.lazy("buildManagementWorkflow"),
        historyDependencies: container.get("historyDependencies"),
        follow: container.lazy("buildFollowUpService"),
        refreshHost: container.lazy("refreshHost"),
        compare: container.lazy("buildComparisonWorkflow"),
        navigation: container.lazy("jobDeepLinkHandler"),
        bulk: container.lazy("bulkActionService"),
        localReplay: container.lazy("localJenkinsfileReplayWorkflow"),
        replay: container.lazy("replayBuildWorkflow")
      }),
    buildDetailsPanelLauncher: (container) =>
      new BuildDetailsPanelLauncher({
        historyDependencies: container.get("historyDependencies"),
        backend: new BuildDetailsBackendAdapter(container.get("dataService")),
        artifactActionHandler: container.get("artifactActionHandler"),
        consoleExporter: container.get("consoleExporter"),
        coverageDecorationService: container.get("coverageDecorationService"),
        testSourceResolver: container.get("testSourceResolver"),
        testSourceNavigationUiService: container.get("testSourceNavigationUiService"),
        refreshHost: container.get("refreshHost"),
        pendingInputProvider: container.get("pendingInputCoordinator"),
        environmentStore: container.get("environmentStore"),
        buildDiagnosticsCoordinator: container.get("buildDiagnosticsCoordinator"),
        buildActions: container.lazy("buildDetailsActionService"),
        // Lazy: the follow-up service holds a lazy launcher reference of its own.
        buildFollowUp: container.lazy("buildFollowUpService"),
        completionTracker: container.lazy("buildCompletionTracker"),
        extensionUri: options.extensionUri
      }),
    // Shared by follow and watch notifications; resolves its targets on use.
    followedBuildActions: (container) => ({
      showBuildDetails: (build) =>
        container.get("buildDetailsPanelLauncher").show({
          environment: build.environment,
          buildUrl: build.buildUrl,
          label: build.label,
          expectedRun: build
        }),
      previewLog: (build) => container.get("buildLogTailer").open(build)
    }),
    buildFollowUpService: (container) => {
      const service = new BuildFollowUpService({
        dataService: container.get("dataService"),
        locator: container.get("triggeredBuildLocator"),
        queuedBuildWaiter: container.get("queuedBuildWaiter"),
        actions: container.get("followedBuildActions"),
        completionTracker: container.lazy("buildCompletionTracker"),
        isEnabled: () => getFollowTriggeredBuilds(getExtensionConfiguration())
      });
      options.context.subscriptions.push(service);
      return service;
    },
    buildCompletionTracker: (container) => {
      const store = container.get("environmentStore");
      const tracker = new BuildCompletionTracker(
        container.get("dataService"),
        {
          ...container.get("followedBuildActions"),
          isCurrentController: (ref) => isCurrentController(store, ref),
          refreshEnvironment: (environmentId) =>
            container.get("refreshHost").fullEnvironmentRefresh({ environmentId })
        },
        {
          persistence: {
            store: container.get("followStore"),
            enabled: () => getPersistFollowedBuilds(),
            environments: store
          }
        }
      );
      options.context.subscriptions.push(
        tracker,
        store.onDidChange(() => tracker.pruneChangedControllers())
      );
      return tracker;
    },
    buildManagementWorkflow: (container) =>
      new BuildManagementWorkflow({
        isCurrentController: (ref) => isCurrentController(container.get("environmentStore"), ref),
        dataService: container.get("dataService"),
        refreshHost: container.get("refreshHost"),
        draftManager: container.get("buildDescriptionDraftManager"),
        closeBuildDetailsFor: (environment, buildUrl) =>
          BuildDetailsPanel.closeForBuild(environment.scope, environment.environmentId, buildUrl)
      }),
    buildComparisonSelection: (container) =>
      new BuildComparisonSelection(container.lazy("paletteTargets")),
    buildComparisonWorkflow: (container) =>
      new BuildComparisonWorkflow(
        container.lazy("buildComparisonSelection"),
        container.lazy("buildComparePanelLauncher")
      ),
    buildComparePanelLauncher: (container) =>
      new BuildComparePanelLauncher({
        workflow: container.lazy("buildComparisonSelection"),
        openHistory: (environment, jobUrl) =>
          container.get("jobHistoryPanelLauncher").show(environment, jobUrl),
        verifyHistoryOwner: (environment, owner, active) =>
          container.get("historyBaselineResolver").verifyHistoryOwner(environment, owner, active),
        resolveHistoryJob: (environment, jobUrl, expectedBaseline) =>
          container
            .get("historyBaselineResolver")
            .resolveJob(environment, jobUrl, expectedBaseline),
        backend: createBuildInspectionBackend(container.get("dataService")),
        buildDetailsPanelLauncher: container.lazy("buildDetailsPanelLauncher"),
        getCompareOptions: options.buildCompareOptionsProvider,
        environmentStore: container.get("environmentStore"),
        extensionUri: options.extensionUri
      }),
    currentBranchActionExecutor: (container) =>
      new CurrentBranchActionExecutor(
        container.get("dataService"),
        container.get("presetStore"),
        container.lazy("buildFollowUpService"),
        container.lazy("buildDetailsPanelLauncher"),
        container.get("refreshHost")
      ),
    currentBranchService: (container) =>
      new CurrentBranchJenkinsService(
        container.get("currentBranchRepositoryResolver"),
        container.get("environmentStore"),
        container.get("currentBranchLinkResolver"),
        container.get("currentBranchStatusResolver"),
        container.get("currentBranchRefreshCoordinator"),
        container.get("statusRefreshService")
      ),
    currentBranchWorkflowService: (container) =>
      new CurrentBranchWorkflowService(
        container.get("currentBranchService"),
        container.get("currentBranchLinkWorkflowService"),
        container.get("currentBranchCommandMapper"),
        container.get("currentBranchActionExecutor"),
        container.get("commitWatchService")
      ),
    currentBranchStatusBar: (container) =>
      new CurrentBranchStatusBar(container.get("currentBranchService")),
    poller: (container) =>
      new JenkinsStatusPoller(
        container.get("environmentStore"),
        container.get("dataService"),
        container.get("statusRefreshService"),
        container.get("pendingInputCoordinator"),
        container.get("watchStore"),
        container.get("statusNotifier"),
        {
          refreshWatchPresentation: () =>
            container.get("treeDataProvider").refreshWatchPreferences(),
          refreshWatchedJobs: async (environment, changes) => {
            if (isCurrentController(container.get("environmentStore"), environment)) {
              const tree: JenkinsWorkbenchTreeDataProvider = container.get("treeDataProvider");
              await tree.refreshWatchedJobs(environment, changes);
            }
          },
          fullEnvironmentRefresh: () => {
            container.get("refreshHost").fullEnvironmentRefresh({ trigger: "system" });
          }
        },
        options.watchErrorThreshold
      ),
    queuePoller: (container) =>
      new JenkinsQueuePoller(
        {
          refreshQueueOnly: (environment) => {
            container.get("refreshHost").refreshQueueOnly(environment);
          }
        },
        options.queuePollIntervalSeconds
      ),
    refreshHost: (container) =>
      createExtensionRefreshHost(
        container.get("environmentStore"),
        container.get("treeDataProvider"),
        container.get("queuePoller")
      ),
    environmentUrlResolver: (container) =>
      new JenkinsEnvironmentUrlResolver(container.get("environmentStore")),
    buildDeepLinkHandler: (container) =>
      new JenkinsWorkbenchDeepLinkBuildHandler(container.lazy("buildDetailsPanelLauncher")),
    jobDeepLinkHandler: (container) =>
      new JenkinsWorkbenchDeepLinkJobHandler(container.get("treeNavigator")),
    compareDeepLinkHandler: (container) =>
      new JenkinsWorkbenchDeepLinkCompareHandler(
        container.get("environmentUrlResolver"),
        container.lazy("dataService"),
        container.lazy("buildComparePanelLauncher"),
        container.lazy("historyService")
      ),
    uriHandler: (container) =>
      new JenkinsWorkbenchUriHandler(
        container.get("environmentUrlResolver"),
        container.get("buildDeepLinkHandler"),
        container.get("jobDeepLinkHandler"),
        container.lazy("compareDeepLinkHandler")
      ),
    jenkinsfileQuickFixProvider: (container) =>
      new JenkinsfileQuickFixProvider(container.get("jenkinsfileMatcher")),
    // Jenkinsfiles: validation first, then the intelligence hovers (the same instances).
    jenkinsfileHoverProvider: (container) =>
      new JenkinsfileHoverProvider([
        new JenkinsfileValidationHoverProvider(
          container.get("jenkinsfileMatcher"),
          container.get("jenkinsfileValidationCoordinator")
        ),
        ...container.get("jenkinsfileIntelligenceHoverProvider").providers
      ]),
    // Shared library vars files: intelligence hovers only, never validation.
    jenkinsfileIntelligenceHoverProvider: (container) =>
      new JenkinsfileHoverProvider([
        new JenkinsfileStepHoverProvider(
          container.get("jenkinsfileIntelligenceConfigState"),
          container.get("jenkinsfileIntelligenceDocumentScope"),
          container.get("jenkinsfileDocumentCatalogResolver")
        ),
        new JenkinsfileMemberHoverProvider(
          container.get("jenkinsfileIntelligenceConfigState"),
          container.get("jenkinsfileIntelligenceDocumentScope"),
          container.get("jenkinsfileDocumentCatalogResolver")
        ),
        new JenkinsfileLibraryHoverProvider(
          container.get("jenkinsfileIntelligenceConfigState"),
          container.get("jenkinsfileIntelligenceDocumentScope"),
          container.get("jenkinsSharedLibraryIndex")
        )
      ]),
    jenkinsfileCodeLensProvider: (container) =>
      new JenkinsfileValidationCodeLensProvider(
        container.get("jenkinsfileMatcher"),
        container.get("jenkinsfileValidationCoordinator")
      ),
    jenkinsfileCompletionProvider: (container) =>
      new JenkinsfileCompletionProvider(
        container.get("jenkinsfileIntelligenceConfigState"),
        container.get("jenkinsfileIntelligenceDocumentScope"),
        container.get("jenkinsfileDocumentCatalogResolver"),
        container.get("jenkinsSharedLibraryIndex")
      ),
    jenkinsfileSignatureHelpProvider: (container) =>
      new JenkinsfileSignatureHelpProvider(
        container.get("jenkinsfileIntelligenceConfigState"),
        container.get("jenkinsfileIntelligenceDocumentScope"),
        container.get("jenkinsfileDocumentCatalogResolver")
      ),
    jenkinsfileDocumentSymbolProvider: (container) =>
      new JenkinsfileDocumentSymbolProvider(
        container.get("jenkinsfileIntelligenceConfigState"),
        container.get("jenkinsfileIntelligenceDocumentScope")
      ),
    jenkinsfileDefinitionProvider: (container) =>
      new JenkinsfileDefinitionProvider(
        container.get("jenkinsfileIntelligenceConfigState"),
        container.get("jenkinsfileIntelligenceDocumentScope"),
        container.get("jenkinsfileDocumentCatalogResolver")
      )
  } satisfies PartialExtensionProviderCatalog;
}
