import * as vscode from "vscode";
import { comparisonSides } from "../commands/build/BuildComparisonPair";
import type { JenkinsEnvironmentRef } from "../jenkins/JenkinsEnvironmentRef";
import { normalizeJenkinsUrlForComparison, stripUrlCredentials } from "../jenkins/urls";
import { selectionError } from "../ui/PickerFlow";
import type {
  BuildComparePanelLauncherOptions as Dependencies,
  BuildComparePanelLaunchRequest as Pair
} from "./BuildComparePanelLauncher";
import { BuildComparePanelController } from "./buildCompare/BuildComparePanelController";
import { authorizeHistoryOwner, restoreComparison } from "./buildCompare/BuildCompareRestore";
import {
  type BuildCompareOutgoingMessage,
  type ComparisonAction,
  isBuildCompareReadyMessage,
  isComparisonActionMessage,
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
import { isSourceAction } from "./buildCompare/shared/SourceChanges";
import { disposePanelResources } from "./shared/PanelRuntimeHelpers";
import { getWebviewAssetsRoot } from "./shared/webview/WebviewAssets";
import {
  assignWebviewPanelManifestErrorHtml,
  createMissingPanelAssetsMessages,
  createPanelRestoreMessages,
  resolveRestoredPanelEnvironment
} from "./shared/webview/WebviewHtml";
import { configureWebviewPanel } from "./shared/webview/WebviewPanelChrome";

type PanelAction = ComparisonAction | "refresh" | "swap";

export class BuildComparePanel {
  private static currentPanel: BuildComparePanel | undefined;
  private static readonly PANEL_TITLE = "Build Compare";
  private readonly controller: BuildComparePanelController;
  private readonly disposables: vscode.Disposable[] = [];
  private serializedState?: BuildComparePanelSerializedState;
  private pair?: Pair;
  private operation?: AbortController;
  /** A retry must verify the same numbered runs, even for moving shortcuts. */
  private retryCandidate?: { revision: number; action: PanelAction; pair: Pair };
  private readonly staged = new Set<{ environment: JenkinsEnvironmentRef; invalid: boolean }>();

  static async show(options: Dependencies & Pair): Promise<void> {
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
      BuildComparePanel.currentPanel = new BuildComparePanel(panel, options.extensionUri, options);
    }
    const active = BuildComparePanel.currentPanel;
    active.panel.reveal(undefined, true);
    active.operation?.abort();
    active.retryCandidate = undefined;
    const loading = options.beginSelection?.() ?? new AbortController();
    active.operation = loading;
    const { environment, baselineBuildUrl, targetBuildUrl, expectedRuns, label, historyJobUrl } =
      options;
    const next = {
      environment,
      baselineBuildUrl,
      targetBuildUrl,
      expectedRuns: new Map(expectedRuns),
      label,
      historyJobUrl
    };
    try {
      if (active.controller.canUpdateInPlace) {
        await active.refreshInPlace(next, loading.signal, true);
        return;
      }
      active.pair = next;
      active.serializedState = createBuildComparePanelState(
        environment,
        baselineBuildUrl,
        targetBuildUrl
      );
      await active.load();
    } finally {
      if (active.operation === loading) {
        active.operation = undefined;
        if (loading.signal.aborted) await active.controller.endAction();
      }
    }
  }

  static async revive(
    panel: vscode.WebviewPanel,
    state: unknown,
    options: Dependencies
  ): Promise<void> {
    configureWebviewPanel(panel, options.extensionUri, "terminal");
    panel.title = BuildComparePanel.PANEL_TITLE;

    const revived = new BuildComparePanel(panel, options.extensionUri, options);
    BuildComparePanel.currentPanel = revived;
    const operation = new AbortController();
    revived.operation = operation;
    const messages = createPanelRestoreMessages({
      title: BuildComparePanel.PANEL_TITLE,
      viewNoun: "build comparison view",
      reopenHint: "Open the comparison again from Jenkins Workbench to continue."
    });
    try {
      const restored = await resolveRestoredPanelEnvironment({
        panel,
        extensionUri: options.extensionUri,
        entryName: "buildCompare",
        state,
        isValidState: isBuildComparePanelState,
        environmentStore: options.environmentStore,
        messages
      });
      if (!restored.ok || operation.signal.aborted) return;
      const pair = await restoreComparison(
        restored.environment,
        restored.state,
        options.resolveHistoryJob,
        () => !operation.signal.aborted && revived.current(restored.environment),
        options.verifyHistoryOwner
      );
      if (operation.signal.aborted) return;
      if (!pair)
        throw new Error("The saved builds or their Job History baseline could not be verified.");
      revived.pair = pair;
      revived.serializedState = updateBuildComparePanelState(
        restored.state,
        pair.baselineBuildUrl,
        pair.targetBuildUrl
      );
      await revived.load(true);
    } catch (error) {
      if (!operation.signal.aborted) {
        assignWebviewPanelManifestErrorHtml(panel, options.extensionUri, "buildCompare", {
          title: messages.title,
          message: selectionError(error),
          hint: messages.hint
        });
      }
    } finally {
      if (revived.operation === operation) revived.operation = undefined;
    }
  }

  static closeForEnvironment(scope: JenkinsEnvironmentRef["scope"], environmentId: string): void {
    const current = BuildComparePanel.currentPanel;
    for (const stage of current?.staged ?? []) {
      if (stage.environment.scope === scope && stage.environment.environmentId === environmentId)
        stage.invalid = true;
    }
    const environment = current?.pair?.environment;
    if (environment?.scope === scope && environment.environmentId === environmentId) {
      current?.panel.dispose();
    }
  }

  private constructor(
    private readonly panel: vscode.WebviewPanel,
    private readonly extensionUri: vscode.Uri,
    private readonly dependencies: Dependencies
  ) {
    this.controller = new BuildComparePanelController(panel, extensionUri);
    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);
    this.panel.webview.onDidReceiveMessage(
      (message: unknown) => {
        if (isBuildCompareReadyMessage(message)) {
          void this.controller.handleWebviewReady();
          return;
        }
        if (this.operation || !this.pair) return;
        const revision = this.controller.revision;
        if (isRefreshBuildCompareMessage(message) && message.revision === revision) {
          void this.run("refresh");
        } else if (revision !== undefined) {
          if (
            isSourceAction(message) &&
            message.revision === revision &&
            this.current(this.pair.environment)
          ) {
            this.controller.handleSourceAction(message);
          } else if (isSwapBuildsMessage(message) && message.revision === revision) {
            void this.swapBuilds();
          } else if (isOpenBuildDetailsMessage(message) && message.revision === revision) {
            void this.openBuildDetails(message.side);
          } else if (isComparisonActionMessage(message) && message.revision === revision) {
            void this.run(message.action, message.retry);
          }
        }
      },
      null,
      this.disposables
    );
  }

  private current(environment: JenkinsEnvironmentRef) {
    return this.dependencies.environmentStore.isCurrentController(
      environment.scope,
      environment.environmentId,
      environment.url
    );
  }

  private dispose(): void {
    if (BuildComparePanel.currentPanel === this) BuildComparePanel.currentPanel = undefined;
    this.operation?.abort();
    this.pair = undefined;
    this.retryCandidate = undefined;
    this.controller.dispose();
    disposePanelResources(this.disposables);
  }

  private async load(suppressErrors = false, refreshDefinitions = false): Promise<void> {
    const pair = this.pair;
    const panelState = this.serializedState;
    if (!pair || !panelState || !this.current(pair.environment)) return;
    const { backend, getCompareOptions, resolveHistoryJob } = this.dependencies;
    const current = () => this.pair === pair && this.current(pair.environment);
    try {
      const result = await this.controller.load(
        backend,
        getCompareOptions(),
        pair.environment,
        pair.baselineBuildUrl,
        pair.targetBuildUrl,
        {
          ...pair,
          refreshDefinitions,
          getCompareOptions,
          panelState: this.stateForPair(panelState, pair),
          isCurrent: current,
          authorizeHistoryOwner: (owner) =>
            authorizeHistoryOwner(pair, owner, resolveHistoryJob, current)
        }
      );
      if (result.status === "missingAssets" && pair === this.pair) {
        assignWebviewPanelManifestErrorHtml(this.panel, this.extensionUri, "buildCompare", {
          ...createMissingPanelAssetsMessages(BuildComparePanel.PANEL_TITLE),
          panelState
        });
      }
    } catch (error) {
      // The controller already rendered the initial-load error with a Retry button.
      if (!suppressErrors) throw error;
    }
  }

  private stateForPair(state: BuildComparePanelSerializedState, pair: Pair) {
    return pair.historyJobUrl
      ? {
          ...state,
          historyJobUrl: stripUrlCredentials(
            normalizeJenkinsUrlForComparison(pair.historyJobUrl, pair.environment.url)
          )
        }
      : state;
  }

  private swapBuilds() {
    return this.run("swap");
  }

  private async run(action: PanelAction, retry = false): Promise<void> {
    const pair = this.pair;
    if (!pair || this.operation) return;
    const operation = this.dependencies.beginSelection?.() ?? new AbortController();
    this.operation = operation;
    const { signal } = operation;
    const revision = this.controller.revision;
    // Refresh and Swap always refer to the committed revision. Repeating
    // either must retain evidence learned during its last failed load.
    const pinned = this.retryCandidate;
    this.retryCandidate = undefined;
    try {
      this.requireCurrent(pair.environment);
      if (revision === undefined) {
        if (action === "refresh") await this.load(true, true);
        return;
      }
      const next = await this.resolveAction(pair, action, revision, signal, retry, pinned);
      if (signal.aborted) return;
      if (next) {
        this.requireCurrent(pair.environment);
        await this.refreshInPlace(next, signal, false, { action, revision });
      } else {
        await this.panel.webview.postMessage({
          type: "comparisonActionEnded",
          revision
        } satisfies BuildCompareOutgoingMessage);
      }
    } catch (error) {
      if (!signal.aborted && revision !== undefined) {
        await this.panel.webview.postMessage({
          type: "buildCompareRefreshFailed",
          revision,
          message: selectionError(error)
        } satisfies BuildCompareOutgoingMessage);
      }
    } finally {
      this.finishAction(operation, revision);
    }
  }

  private requireCurrent(environment: JenkinsEnvironmentRef) {
    if (!this.current(environment))
      throw new Error("The Jenkins environment changed. Reopen the comparison.");
  }

  private finishAction(operation: AbortController, revision: number | undefined) {
    if (this.operation !== operation) return;
    this.operation = undefined;
    if (operation.signal.aborted && revision !== undefined && this.controller.revision === revision)
      void this.panel.webview.postMessage({
        type: "comparisonActionEnded",
        revision
      } satisfies BuildCompareOutgoingMessage);
  }

  private async resolveAction(
    pair: Pair,
    action: PanelAction,
    revision: number,
    signal: AbortSignal,
    retry: boolean,
    pinned: BuildComparePanel["retryCandidate"]
  ): Promise<Pair | undefined> {
    if (
      (retry || action === "swap" || action === "refresh") &&
      pinned?.action === action &&
      pinned.revision === revision
    )
      return pinned.pair;
    if (action === "swap") {
      return {
        ...pair,
        label: undefined,
        baselineBuildUrl: pair.targetBuildUrl,
        targetBuildUrl: pair.baselineBuildUrl
      };
    }
    if (action === "refresh") return pair;
    const { workflow, openHistory } = this.dependencies;
    if (action === "history") {
      if (pair.historyJobUrl) await openHistory?.(pair.environment, pair.historyJobUrl);
      return;
    }
    // Recheck authority in the host even for actions hidden by the menu.
    if (pair.historyJobUrl) return;
    comparisonSides(pair);
    if (action === "copy") await workflow.copy(pair, signal);
    else if (!retry || !pinned) return workflow.change(pair, action, signal);
    return undefined;
  }

  /** Stage evidence and serialized state independently of the visible pair. */
  private async refreshInPlace(
    next: Pair,
    signal: AbortSignal,
    external = false,
    retry?: { action: PanelAction; revision: number }
  ): Promise<void> {
    if (!this.serializedState) return;
    const { backend, getCompareOptions } = this.dependencies;
    const candidate = { ...next, expectedRuns: new Map(next.expectedRuns) };
    if (retry) this.retryCandidate = { ...retry, pair: candidate };
    const panelState = external
      ? createBuildComparePanelState(next.environment, next.baselineBuildUrl, next.targetBuildUrl)
      : updateBuildComparePanelState(
          this.serializedState,
          next.baselineBuildUrl,
          next.targetBuildUrl
        );
    const stage = { environment: next.environment, invalid: false };
    this.staged.add(stage);
    await this.controller
      .refresh(
        backend,
        getCompareOptions(),
        next.environment,
        next.baselineBuildUrl,
        next.targetBuildUrl,
        {
          ...candidate,
          getCompareOptions,
          external,
          commit: (state) => {
            this.retryCandidate = undefined;
            this.pair = candidate;
            this.serializedState = state;
          },
          panelState: this.stateForPair(panelState, candidate),
          signal,
          isCurrent: () => !stage.invalid && this.current(next.environment)
        }
      )
      .catch(() => false) // The controller reports model load errors inline.
      .finally(() => this.staged.delete(stage));
  }

  private async openBuildDetails(side: "baseline" | "target"): Promise<void> {
    const pair = this.pair;
    if (!pair || !this.current(pair.environment)) return;
    const buildUrl = side === "baseline" ? pair.baselineBuildUrl : pair.targetBuildUrl;
    try {
      await this.dependencies.buildDetailsPanelLauncher.show({
        environment: pair.environment,
        buildUrl,
        selectedRun: pair.expectedRuns?.get(buildUrl),
        label: side === "baseline" ? "Baseline" : "Target"
      });
    } catch (error) {
      if (pair === this.pair) void vscode.window.showErrorMessage(selectionError(error));
    }
  }
}
