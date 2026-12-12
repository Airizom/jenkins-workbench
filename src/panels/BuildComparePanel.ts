import * as vscode from "vscode";
import type { JenkinsEnvironmentRef } from "../jenkins/JenkinsEnvironmentRef";
import type { JenkinsEnvironmentStore } from "../storage/JenkinsEnvironmentStore";
import type { BuildDetailsPanelLauncher } from "./BuildDetailsPanelLauncher";
import type {
  BuildCompareOptions,
  BuildCompareRunExpectations
} from "./buildCompare/BuildCompareOptions";
import {
  BuildComparePanelController,
  type BuildComparePanelLoadResult
} from "./buildCompare/BuildComparePanelController";
import {
  isBuildCompareReadyMessage,
  isOpenBuildDetailsMessage,
  isRefreshBuildCompareMessage,
  isSwapBuildsMessage
} from "./buildCompare/shared/BuildComparePanelMessages";
import {
  type BuildComparePanelSerializedState,
  createBuildComparePanelState,
  isBuildComparePanelState,
  updateBuildComparePanelState
} from "./buildCompare/shared/BuildComparePanelWebviewState";
import type { BuildInspectionBackend as BuildCompareBackend } from "./shared/backend/BuildInspectionBackend";
import { disposePanelResources } from "./shared/PanelRuntimeHelpers";
import { getWebviewAssetsRoot } from "./shared/webview/WebviewAssets";
import {
  assignWebviewPanelManifestErrorHtml,
  createMissingPanelAssetsMessages,
  createPanelRestoreMessages,
  resolveRestoredPanelEnvironment
} from "./shared/webview/WebviewHtml";
import { configureWebviewPanel } from "./shared/webview/WebviewPanelChrome";

interface BuildComparePanelShowOptions {
  backend: BuildCompareBackend;
  buildDetailsPanelLauncher: BuildDetailsPanelLauncher;
  getCompareOptions: () => BuildCompareOptions;
  environment: JenkinsEnvironmentRef;
  expectedRuns?: BuildCompareRunExpectations;
  baselineBuildUrl: string;
  targetBuildUrl: string;
  extensionUri: vscode.Uri;
  label?: string;
}

interface BuildComparePanelReviveOptions {
  backend: BuildCompareBackend;
  buildDetailsPanelLauncher: BuildDetailsPanelLauncher;
  getCompareOptions: () => BuildCompareOptions;
  environmentStore: JenkinsEnvironmentStore;
  extensionUri: vscode.Uri;
}

export class BuildComparePanel {
  private static currentPanel: BuildComparePanel | undefined;
  private static readonly PANEL_TITLE = "Build Compare";
  private readonly controller: BuildComparePanelController;
  private readonly disposables: vscode.Disposable[] = [];
  private serializedState?: BuildComparePanelSerializedState;
  private backend?: BuildCompareBackend;
  private getCompareOptions?: () => BuildCompareOptions;
  private environment?: JenkinsEnvironmentRef;
  private label?: string;
  private expectedRuns: BuildCompareRunExpectations = new Map();

  static async show(options: BuildComparePanelShowOptions): Promise<void> {
    if (!BuildComparePanel.currentPanel) {
      const panel = vscode.window.createWebviewPanel(
        "jenkinsWorkbench.buildCompare",
        BuildComparePanel.PANEL_TITLE,
        vscode.ViewColumn.Active,
        {
          enableScripts: true,
          retainContextWhenHidden: true,
          localResourceRoots: [getWebviewAssetsRoot(options.extensionUri)]
        }
      );
      configureWebviewPanel(panel, options.extensionUri, "terminal");
      BuildComparePanel.currentPanel = new BuildComparePanel(
        panel,
        options.extensionUri,
        options.buildDetailsPanelLauncher
      );
    }

    const activePanel = BuildComparePanel.currentPanel;
    activePanel.panel.reveal(undefined, true);
    activePanel.label = options.label;
    activePanel.expectedRuns = new Map(options.expectedRuns);
    activePanel.environment = options.environment;
    activePanel.backend = options.backend;
    activePanel.getCompareOptions = options.getCompareOptions;
    activePanel.serializedState = createBuildComparePanelState(
      options.environment,
      options.baselineBuildUrl,
      options.targetBuildUrl
    );
    await activePanel.load();
  }

  static async revive(
    panel: vscode.WebviewPanel,
    state: unknown,
    options: BuildComparePanelReviveOptions
  ): Promise<void> {
    configureWebviewPanel(panel, options.extensionUri, "terminal");
    panel.title = BuildComparePanel.PANEL_TITLE;

    const revived = new BuildComparePanel(
      panel,
      options.extensionUri,
      options.buildDetailsPanelLauncher
    );
    BuildComparePanel.currentPanel = revived;
    revived.backend = options.backend;
    revived.getCompareOptions = options.getCompareOptions;

    const restored = await resolveRestoredPanelEnvironment({
      panel: revived.panel,
      extensionUri: revived.extensionUri,
      entryName: "buildCompare",
      state,
      isValidState: isBuildComparePanelState,
      environmentStore: options.environmentStore,
      messages: createPanelRestoreMessages({
        title: BuildComparePanel.PANEL_TITLE,
        viewNoun: "build comparison view",
        reopenHint: "Open the comparison again from Jenkins Workbench to continue."
      })
    });
    if (!restored.ok) {
      return;
    }

    revived.environment = restored.environment;
    revived.serializedState = restored.state;
    await revived.load({ suppressErrors: true });
  }

  /** Closes the panel when it shows the given environment, e.g. after its URL changed. */
  static closeForEnvironment(scope: JenkinsEnvironmentRef["scope"], environmentId: string): void {
    const current = BuildComparePanel.currentPanel;
    if (!current) {
      return;
    }
    const environment = current.environment;
    if (environment?.scope === scope && environment.environmentId === environmentId) {
      current.panel.dispose();
    }
  }

  private constructor(
    private readonly panel: vscode.WebviewPanel,
    private readonly extensionUri: vscode.Uri,
    private readonly buildDetailsPanelLauncher: BuildDetailsPanelLauncher
  ) {
    this.controller = new BuildComparePanelController(panel, extensionUri);
    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);
    this.panel.webview.onDidReceiveMessage(
      (message: unknown) => {
        if (isSwapBuildsMessage(message)) {
          void this.swapBuilds();
          return;
        }
        if (isOpenBuildDetailsMessage(message)) {
          void this.openBuildDetails(message.side);
          return;
        }
        if (isRefreshBuildCompareMessage(message)) {
          void this.refresh();
          return;
        }
        if (isBuildCompareReadyMessage(message)) {
          void this.controller.handleWebviewReady();
        }
      },
      null,
      this.disposables
    );
  }

  private dispose(): void {
    BuildComparePanel.currentPanel = undefined;
    this.controller.dispose();
    disposePanelResources(this.disposables);
  }

  private async load(options?: { suppressErrors?: boolean }): Promise<void> {
    if (!this.backend || !this.getCompareOptions || !this.environment || !this.serializedState) {
      return;
    }

    let result: BuildComparePanelLoadResult;
    try {
      result = await this.controller.load(
        this.backend,
        this.getCompareOptions(),
        this.environment,
        this.serializedState.baselineBuildUrl,
        this.serializedState.targetBuildUrl,
        {
          label: this.label,
          expectedRuns: this.expectedRuns,
          panelState: this.serializedState
        }
      );
    } catch (error) {
      // The controller already rendered an error page with a Retry button.
      if (options?.suppressErrors) {
        return;
      }
      throw error;
    }

    if (result.status === "missingAssets") {
      assignWebviewPanelManifestErrorHtml(this.panel, this.extensionUri, "buildCompare", {
        ...createMissingPanelAssetsMessages({
          title: BuildComparePanel.PANEL_TITLE,
          panelLabel: "Build Compare"
        }),
        panelState: this.serializedState
      });
    }
  }

  /**
   * Re-runs the comparison. Once content is rendered, the update is posted to
   * the webview so its scroll position and UI state survive; failures surface
   * inline there. Before that (initial-load error page), it reloads fully.
   */
  private async refresh(): Promise<void> {
    if (!this.serializedState) {
      return;
    }
    if (!this.controller.canUpdateInPlace) {
      await this.load({ suppressErrors: true });
      return;
    }
    await this.refreshInPlace(this.serializedState);
  }

  private async swapBuilds(): Promise<void> {
    if (!this.serializedState) {
      return;
    }
    const swappedState = updateBuildComparePanelState(
      this.serializedState,
      this.serializedState.targetBuildUrl,
      this.serializedState.baselineBuildUrl
    );
    if (!this.controller.canUpdateInPlace) {
      this.serializedState = swappedState;
      await this.load({ suppressErrors: true });
      return;
    }
    await this.refreshInPlace(swappedState);
  }

  /** Commits the requested build pair only after it loads successfully. */
  private async refreshInPlace(nextState: BuildComparePanelSerializedState): Promise<void> {
    if (!this.backend || !this.getCompareOptions || !this.environment) {
      return;
    }
    try {
      const applied = await this.controller.refresh(
        this.backend,
        this.getCompareOptions(),
        this.environment,
        nextState.baselineBuildUrl,
        nextState.targetBuildUrl,
        { label: this.label, expectedRuns: this.expectedRuns, panelState: nextState }
      );
      if (applied) {
        this.serializedState = nextState;
      }
    } catch {
      // The webview shows the failure inline and keeps the last good comparison.
    }
  }

  private async openBuildDetails(side: "baseline" | "target"): Promise<void> {
    if (!this.environment || !this.serializedState) {
      return;
    }
    const buildUrl =
      side === "baseline"
        ? this.serializedState.baselineBuildUrl
        : this.serializedState.targetBuildUrl;
    await this.buildDetailsPanelLauncher.show({
      environment: this.environment,
      buildUrl,
      selectedRun: this.expectedRuns.get(buildUrl),
      label: side === "baseline" ? "Baseline" : "Target"
    });
  }
}
