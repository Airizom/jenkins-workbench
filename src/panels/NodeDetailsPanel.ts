import * as vscode from "vscode";
import { formatActionError } from "../formatters/ErrorFormatters";
import { formatEnvironmentDisplayName } from "../jenkins/EnvironmentLabels";
import type { JenkinsDataService } from "../jenkins/JenkinsDataService";
import type { JenkinsEnvironmentRef } from "../jenkins/JenkinsEnvironmentRef";
import { canonicalNodeUrl } from "../jenkins/NodeIdentity";
import type { JenkinsNodeDetails } from "../jenkins/types";
import { NodeActionService } from "../services/NodeActionService";
import { NodeAgentLogController } from "../services/NodeAgentLogController";
import { NodeQueuedWorkService } from "../services/NodeQueuedWorkService";
import type { JenkinsEnvironmentStore } from "../storage/JenkinsEnvironmentStore";
import { openJenkinsWorkbenchUrl } from "../ui/OpenExternalUrl";
import { routeNodeDetailsMessage } from "./nodeDetails/NodeDetailsMessageRouter";
import { renderLoadingHtml, renderNodeDetailsHtml } from "./nodeDetails/NodeDetailsRenderer";
import { buildNodeDetailsViewModel } from "./nodeDetails/NodeDetailsViewModel";
import type {
  NodeDetailsOutgoingMessage,
  NodeManagementAction
} from "./nodeDetails/shared/NodeDetailsPanelMessages";
import {
  createNodeDetailsPanelState,
  isNodeDetailsPanelState
} from "./nodeDetails/shared/NodeDetailsPanelWebviewState";
import { NODE_DETAILS_TABS, type NodeDetailsTab } from "./nodeDetails/shared/NodeDetailsTabs";
import type { EnvironmentPanelRefreshHost } from "./shared/PanelRuntimeHelpers";
import {
  attachPanelLifecycle,
  bindEnvironmentRefresh,
  closePanelForEnvironment,
  createPanelLoadingTracker,
  disposeEnvironmentScopedPanel,
  LoadTokenTracker,
  type PanelLoadTracker,
  shouldRefreshVisibleEnvironmentPanel
} from "./shared/PanelRuntimeHelpers";
import { resolvePanelAssetsAndRenderLoading } from "./shared/webview/PanelViewHelpers";
import { getWebviewAssetsRoot } from "./shared/webview/WebviewAssets";
import {
  createMissingPanelAssetsMessages,
  createPanelRestoreMessages,
  resolveRestoredPanelEnvironment
} from "./shared/webview/WebviewHtml";
import { createNonce } from "./shared/webview/WebviewNonce";
import { configureWebviewPanel } from "./shared/webview/WebviewPanelChrome";

type NodeDetailsRefreshHost = EnvironmentPanelRefreshHost;
type NodeQueuedWork = Awaited<ReturnType<NodeQueuedWorkService["getQueuedWorkForNode"]>>;

interface NodeDetailsPanelShowOptions {
  dataService: JenkinsDataService;
  environment: JenkinsEnvironmentRef;
  nodeUrl: string;
  extensionUri: vscode.Uri;
  label?: string;
  initialTab?: NodeDetailsTab;
  refreshHost?: NodeDetailsRefreshHost;
}

interface NodeDetailsPanelReviveOptions {
  dataService: JenkinsDataService;
  environmentStore: JenkinsEnvironmentStore;
  extensionUri: vscode.Uri;
  refreshHost?: NodeDetailsRefreshHost;
}

export class NodeDetailsPanel {
  private static currentPanel: NodeDetailsPanel | undefined;
  private readonly panel: vscode.WebviewPanel;
  private readonly extensionUri: vscode.Uri;
  private readonly disposables: vscode.Disposable[] = [];
  private refreshSubscription?: vscode.Disposable;
  private refreshHost?: NodeDetailsRefreshHost;
  private dataService?: JenkinsDataService;
  private nodeActionService?: NodeActionService;
  private nodeQueuedWorkService?: NodeQueuedWorkService;
  private environment?: JenkinsEnvironmentRef;
  private nodeUrl?: string;
  private lastDetails?: JenkinsNodeDetails;
  /** Time and queued work of the last successful load, reused when a refresh fails. */
  private lastUpdatedAt?: string;
  private lastQueuedWork?: NodeQueuedWork;
  private readonly loadTokenTracker = new LoadTokenTracker();
  private readonly loadTracker: PanelLoadTracker;
  private hasRendered = false;
  private disposed = false;
  private nonce = createNonce();
  private advancedLoaded = false;
  private advancedRequested = false;
  private advancedLoad?: Promise<void>;
  private logController?: NodeAgentLogController;
  private activeTab: NodeDetailsTab = NODE_DETAILS_TABS.OVERVIEW;
  private logFollowing = true;
  private managementPending = false;

  static activeTarget() {
    const current = NodeDetailsPanel.currentPanel;
    if (
      !current?.environment ||
      !current.nodeUrl ||
      !current.lastDetails ||
      current.disposed ||
      !current.hasRendered ||
      !current.panel.active ||
      !current.panel.visible
    )
      return;
    return {
      environment: current.environment,
      nodeUrl: current.nodeUrl,
      label: current.lastDetails.displayName,
      busyExecutors: current.lastDetails.busyExecutors
    };
  }

  static async show(options: NodeDetailsPanelShowOptions): Promise<void> {
    const { dataService, environment, nodeUrl, extensionUri, label, refreshHost } = options;

    if (!NodeDetailsPanel.currentPanel) {
      const panel = vscode.window.createWebviewPanel(
        "jenkinsWorkbench.nodeDetails",
        "Node Details",
        vscode.ViewColumn.Active,
        {
          enableScripts: true,
          retainContextWhenHidden: true,
          localResourceRoots: [getWebviewAssetsRoot(extensionUri)]
        }
      );
      configureWebviewPanel(panel, extensionUri, "server");
      NodeDetailsPanel.currentPanel = new NodeDetailsPanel(panel, extensionUri);
    }

    const activePanel = NodeDetailsPanel.currentPanel;
    activePanel.activeTab = options.initialTab ?? NODE_DETAILS_TABS.OVERVIEW;
    activePanel.logFollowing = true;
    activePanel.dataService = dataService;
    activePanel.nodeActionService = new NodeActionService(dataService);
    activePanel.nodeQueuedWorkService = new NodeQueuedWorkService(dataService);
    activePanel.environment = environment;
    activePanel.nodeUrl = nodeUrl;
    activePanel.setRefreshHost(refreshHost);
    activePanel.panel.title = label ? `Node Details: ${label}` : "Node Details";
    activePanel.panel.reveal(undefined, true);
    await activePanel.load();
  }

  static async revive(
    panel: vscode.WebviewPanel,
    state: unknown,
    options: NodeDetailsPanelReviveOptions
  ): Promise<void> {
    configureWebviewPanel(panel, options.extensionUri, "server");
    panel.title = "Node Details";

    const revived = new NodeDetailsPanel(panel, options.extensionUri);
    NodeDetailsPanel.currentPanel = revived;
    revived.dataService = options.dataService;
    revived.nodeActionService = new NodeActionService(options.dataService);
    revived.nodeQueuedWorkService = new NodeQueuedWorkService(options.dataService);
    revived.setRefreshHost(options.refreshHost);

    const restored = await resolveRestoredPanelEnvironment({
      panel: revived.panel,
      extensionUri: revived.extensionUri,
      entryName: "nodeDetails",
      state,
      isValidState: isNodeDetailsPanelState,
      environmentStore: options.environmentStore,
      messages: createPanelRestoreMessages({
        title: "Node Details",
        viewNoun: "node details view",
        reopenHint: "Open the node again from Jenkins Workbench to continue."
      })
    });
    if (!restored.ok) {
      return;
    }

    revived.environment = restored.environment;
    revived.nodeUrl = restored.state.nodeUrl;
    revived.activeTab = restored.state.activeTab ?? NODE_DETAILS_TABS.OVERVIEW;
    revived.logFollowing = restored.state.logFollowing ?? true;
    await revived.load();
  }

  /** Closes the panel when it shows the given environment, e.g. after its URL changed. */
  static closeForEnvironment(scope: JenkinsEnvironmentRef["scope"], environmentId: string): void {
    const current = NodeDetailsPanel.currentPanel;
    closePanelForEnvironment(current?.panel, current?.environment, scope, environmentId);
  }

  static closeForNode(environment: JenkinsEnvironmentRef, nodeUrl: string): void {
    const current = NodeDetailsPanel.currentPanel;
    if (
      current?.environment?.environmentId === environment.environmentId &&
      current.environment.scope === environment.scope &&
      current.environment.url === environment.url &&
      current.nodeUrl !== undefined &&
      canonicalNodeUrl(current.nodeUrl) === canonicalNodeUrl(nodeUrl)
    ) {
      current.panel.dispose();
    }
  }

  private constructor(panel: vscode.WebviewPanel, extensionUri: vscode.Uri) {
    this.panel = panel;
    this.extensionUri = extensionUri;
    this.loadTracker = createPanelLoadingTracker((message: NodeDetailsOutgoingMessage) =>
      this.postMessage(message)
    );
    this.logController = new NodeAgentLogController((payload) => {
      this.logFollowing = payload.following;
      this.postMessage({ type: "updateNodeAgentLog", payload });
    });
    this.attachLifecycle();
    this.panel.webview.onDidReceiveMessage(
      (message: unknown) =>
        routeNodeDetailsMessage(message, {
          refresh: () => this.refreshDetails(),
          manageNode: (action) => this.handleManagementAction(action),
          selectTab: (tab) => this.selectTab(tab),
          setLogFollowing: (following) => this.logController?.setFollowing(following),
          refreshLog: () => this.logController?.refresh(),
          copyLog: () => this.copyLog(),
          loadAdvanced: () => this.loadAdvancedDetails(),
          performAction: (action) => this.handleNodeAction(action),
          openExternal: (url) => this.openExternalUrl(url),
          copyJson: (content) => this.copyJson(content)
        }),
      null,
      this.disposables
    );
  }

  private attachLifecycle(): void {
    this.panel.onDidChangeViewState(
      () => {
        this.logController?.setVisible(this.panel.visible);
      },
      null,
      this.disposables
    );
    attachPanelLifecycle(this.panel, this.disposables, {
      onDispose: () => this.dispose(),
      onVisible: () => {
        void this.handlePanelVisible();
      }
    });
  }

  private dispose(): void {
    this.disposed = true;
    this.loadTokenTracker.next();
    this.logController?.dispose();
    disposeEnvironmentScopedPanel({
      clearSingleton: () => {
        NodeDetailsPanel.currentPanel = undefined;
      },
      onDispose: () => {
        this.refreshSubscription = undefined;
      },
      refreshSubscription: this.refreshSubscription,
      disposables: this.disposables
    });
  }

  private async load(): Promise<void> {
    const token = this.loadTokenTracker.next();
    const dataService = this.dataService;
    const environment = this.environment;
    const nodeUrl = this.nodeUrl;
    this.logController?.reset(
      dataService && environment && nodeUrl
        ? (options) => dataService.getNodeAgentLog(environment, nodeUrl, options)
        : undefined,
      this.logFollowing
    );
    this.logController?.setVisible(this.panel.visible);
    this.hasRendered = false;
    this.nonce = createNonce();
    this.lastDetails = undefined;
    this.lastUpdatedAt = undefined;
    this.lastQueuedWork = undefined;
    this.advancedLoaded = false;
    this.advancedRequested = false;
    this.advancedLoad = undefined;
    this.loadTracker.resetLoadingRequests();
    const panelState =
      this.environment && this.nodeUrl
        ? createNodeDetailsPanelState(this.environment, this.nodeUrl, {
            activeTab: this.activeTab,
            logFollowing: this.logFollowing
          })
        : undefined;

    const assets = resolvePanelAssetsAndRenderLoading({
      panel: this.panel,
      extensionUri: this.extensionUri,
      entryName: "nodeDetails",
      nonce: this.nonce,
      panelState,
      errorOptions: createMissingPanelAssetsMessages({
        title: "Node Details",
        panelLabel: "Node details"
      }),
      renderLoadingHtml
    });
    if (!assets) {
      return;
    }
    const { scriptUri, styleUris } = assets;

    const model = await this.fetchNodeDetails(token, "basic");
    if (!model || !this.loadTokenTracker.isCurrent(token)) {
      return;
    }

    this.panel.webview.html = renderNodeDetailsHtml(model, {
      cspSource: this.panel.webview.cspSource,
      nonce: this.nonce,
      scriptUri,
      styleUris,
      panelState
    });
    this.hasRendered = true;
    // The webview selects its initial tab after installing message listeners.
    // Starting here can lose a fast initial response before those listeners exist.
  }

  private async refreshDetails(): Promise<void> {
    if (!this.hasRendered) {
      await this.load();
      return;
    }
    await this.refreshDetailsWith(this.currentDetailLevel);
  }

  private loadAdvancedDetails(): Promise<void> {
    if (this.advancedLoaded) {
      return Promise.resolve();
    }
    // Share the in-flight request: revisiting the Diagnostics tab mid-load
    // must not start another full-depth node fetch.
    if (!this.advancedLoad) {
      this.advancedRequested = true;
      const request = this.refreshDetailsWith("advanced").finally(() => {
        if (this.advancedLoad === request) {
          this.advancedLoad = undefined;
        }
      });
      this.advancedLoad = request;
    }
    return this.advancedLoad;
  }

  private async refreshDetailsWith(
    detailLevel: "basic" | "advanced",
    options?: { skipLoading?: boolean }
  ): Promise<void> {
    const token = this.loadTokenTracker.next();
    const shouldToggleLoading = !options?.skipLoading;
    const loadingRequest = shouldToggleLoading ? this.loadTracker.beginLoading() : undefined;
    try {
      const model = await this.fetchNodeDetails(token, detailLevel);
      if (!model || !this.loadTokenTracker.isCurrent(token)) {
        return;
      }
      this.postMessage({ type: "updateNodeDetails", payload: model });
    } finally {
      if (loadingRequest !== undefined) {
        this.loadTracker.endLoading(loadingRequest);
      }
    }
  }

  private async handleNodeAction(
    action: "takeNodeOffline" | "bringNodeOnline" | "launchNodeAgent"
  ): Promise<void> {
    if (!this.nodeActionService || !this.environment || !this.nodeUrl) {
      return;
    }
    const label = this.lastDetails?.displayName ?? this.lastDetails?.name ?? "node";
    const target = {
      environment: this.environment,
      nodeUrl: this.nodeUrl,
      label,
      busyExecutors: this.lastDetails?.busyExecutors
    };
    const { nodeActionService, refreshHost } = this;
    const isCurrentTarget = () =>
      !this.disposed && this.environment === target.environment && this.nodeUrl === target.nodeUrl;
    // Collect the offline reason before showing progress: a spinner and disabled
    // buttons while the input box is open would suggest work already started,
    // and cancelling must leave the panel untouched.
    let offlineReason: { reason?: string } | undefined;
    if (action === "takeNodeOffline") {
      offlineReason = await nodeActionService.promptOfflineReason(label, target.busyExecutors);
      if (!offlineReason || !isCurrentTarget()) {
        return;
      }
    }
    const loadingRequest = this.loadTracker.beginLoading();
    try {
      try {
        switch (action) {
          case "takeNodeOffline":
            await nodeActionService.takeNodeOffline(target, refreshHost, offlineReason);
            break;
          case "bringNodeOnline":
            await nodeActionService.bringNodeOnline(target, refreshHost);
            break;
          case "launchNodeAgent":
            await nodeActionService.launchNodeAgent(target, refreshHost);
            break;
        }
      } catch (error) {
        void vscode.window.showErrorMessage(formatActionError(error));
      }
      // Refresh even when the action was a no-op ("already online", "not
      // launchable"): those results mean the panel was showing stale state.
      if (isCurrentTarget()) {
        await this.refreshDetailsWith(this.currentDetailLevel, { skipLoading: true });
      }
    } finally {
      this.loadTracker.endLoading(loadingRequest);
    }
  }

  private selectTab(tab: NodeDetailsTab): void {
    if (!this.hasRendered) {
      return;
    }
    this.activeTab = tab;
    this.logController?.setActive(tab === NODE_DETAILS_TABS.AGENT_LOG);
    if (tab === NODE_DETAILS_TABS.DIAGNOSTICS) {
      void this.loadAdvancedDetails();
    }
  }

  private async copyLog(): Promise<void> {
    try {
      await vscode.env.clipboard.writeText(this.logController?.text ?? "");
      this.postMessage({ type: "copyNodeAgentLogResult", success: true });
    } catch (error) {
      this.postMessage({ type: "copyNodeAgentLogResult", success: false });
      void vscode.window.showErrorMessage(`Failed to copy agent log: ${formatActionError(error)}`);
    }
  }

  private async handleManagementAction(action: NodeManagementAction): Promise<void> {
    if (
      !this.hasRendered ||
      this.managementPending ||
      !this.nodeActionService ||
      !this.environment ||
      !this.nodeUrl
    ) {
      return;
    }
    const target = {
      environment: this.environment,
      nodeUrl: this.nodeUrl,
      label: this.lastDetails?.displayName ?? this.lastDetails?.name ?? "node",
      busyExecutors: this.lastDetails?.busyExecutors
    };
    this.managementPending = true;
    try {
      const changed = await this.nodeActionService[action](target, this.refreshHost);
      if (action === "deleteNode" && changed) {
        NodeDetailsPanel.closeForNode(target.environment, target.nodeUrl);
        return;
      }
      if (
        !this.disposed &&
        this.environment === target.environment &&
        this.nodeUrl === target.nodeUrl
      ) {
        await this.refreshDetailsWith(this.currentDetailLevel, { skipLoading: true });
      }
    } catch (error) {
      void vscode.window.showErrorMessage(formatActionError(error));
    } finally {
      this.managementPending = false;
    }
  }

  private async fetchNodeDetails(
    token: number,
    detailLevel: "basic" | "advanced"
  ): Promise<ReturnType<typeof buildNodeDetailsViewModel> | undefined> {
    if (!this.dataService || !this.environment || !this.nodeUrl) {
      return undefined;
    }
    try {
      const details = await this.dataService.getNodeDetails(this.environment, this.nodeUrl, {
        mode: "refresh",
        detailLevel
      });
      if (!this.loadTokenTracker.isCurrent(token)) {
        return undefined;
      }
      const advancedLoaded = this.advancedLoaded || detailLevel === "advanced";
      const errors: string[] = [];
      let queuedWork: NodeQueuedWork | undefined;
      if (this.nodeQueuedWorkService) {
        try {
          queuedWork = await this.nodeQueuedWorkService.getQueuedWorkForNode(
            this.environment,
            details
          );
        } catch (error) {
          errors.push(`Unable to load queued work: ${formatActionError(error)}`);
        }
      }
      if (!this.loadTokenTracker.isCurrent(token)) {
        return undefined;
      }
      const updatedAt = new Date().toISOString();
      this.lastDetails = details;
      this.lastUpdatedAt = updatedAt;
      this.lastQueuedWork = queuedWork;
      this.advancedLoaded = advancedLoaded;
      return buildNodeDetailsViewModel({
        details,
        errors,
        updatedAt,
        environmentLabel: this.environmentLabel,
        fallbackUrl: this.nodeUrl,
        advancedLoaded,
        queuedWork,
        nowMs: Date.now()
      });
    } catch (error) {
      if (!this.loadTokenTracker.isCurrent(token)) {
        return undefined;
      }
      const message = formatActionError(error);
      // Keep the last successful load time and queue so the Stale badge and
      // relative time stay truthful instead of presenting old data as fresh.
      const hasLastDetails = this.lastDetails !== undefined;
      return buildNodeDetailsViewModel({
        details: this.lastDetails,
        errors: [message],
        updatedAt: (hasLastDetails ? this.lastUpdatedAt : undefined) ?? new Date().toISOString(),
        refreshFailed: hasLastDetails,
        environmentLabel: this.environmentLabel,
        fallbackUrl: this.nodeUrl,
        advancedLoaded: this.advancedLoaded,
        queuedWork: hasLastDetails ? this.lastQueuedWork : undefined,
        nowMs: Date.now()
      });
    }
  }

  private postMessage(message: NodeDetailsOutgoingMessage): void {
    if (this.disposed) {
      return;
    }
    void this.panel.webview.postMessage(message);
  }

  private async openExternalUrl(url: string): Promise<void> {
    await openJenkinsWorkbenchUrl(url, "Node Details");
  }

  private async copyJson(content: string): Promise<void> {
    try {
      await vscode.env.clipboard.writeText(content);
      this.postMessage({ type: "copyNodeJsonResult", success: true });
    } catch (error) {
      this.postMessage({ type: "copyNodeJsonResult", success: false });
      void vscode.window.showErrorMessage(
        `Failed to copy node details: ${error instanceof Error ? error.message : "Unknown error"}`
      );
    }
  }

  private get environmentLabel(): string | undefined {
    return this.environment ? formatEnvironmentDisplayName(this.environment) : undefined;
  }

  private get currentDetailLevel(): "basic" | "advanced" {
    return this.advancedRequested || this.advancedLoaded ? "advanced" : "basic";
  }

  private setRefreshHost(refreshHost?: NodeDetailsRefreshHost): void {
    this.refreshHost = refreshHost;
    this.refreshSubscription = bindEnvironmentRefresh(
      this.refreshSubscription,
      refreshHost,
      this.handleEnvironmentRefresh.bind(this)
    );
  }

  private async handleEnvironmentRefresh(environmentId?: string): Promise<void> {
    if (
      !this.nodeUrl ||
      !shouldRefreshVisibleEnvironmentPanel({
        environment: this.environment,
        environmentId,
        hasRendered: this.hasRendered,
        panel: this.panel
      })
    ) {
      return;
    }
    await this.refreshDetailsWith(this.currentDetailLevel, { skipLoading: true });
  }

  private async handlePanelVisible(): Promise<void> {
    if (!this.environment || !this.nodeUrl) {
      return;
    }
    if (!this.hasRendered) {
      await this.load();
      return;
    }
    await this.refreshDetailsWith(this.currentDetailLevel);
  }
}
