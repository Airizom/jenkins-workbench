import type * as vscode from "vscode";
import { comparisonSides } from "../../commands/build/BuildComparisonPair";
import { formatError } from "../../formatters/ErrorFormatters";
import { withoutBrowserSignIn } from "../../jenkins/client/JenkinsAuthenticationScope";
import type { JenkinsEnvironmentRef } from "../../jenkins/JenkinsEnvironmentRef";
import { normalizeJenkinsUrlForComparison, stripUrlCredentials } from "../../jenkins/urls";
import { forwardAbort } from "../../shared/forwardAbort";
import { createSerialTaskQueue } from "../../storage/SerialTaskQueue";
import type { BuildInspectionBackend as BuildCompareBackend } from "../shared/backend/BuildInspectionBackend";
import { LoadTokenTracker } from "../shared/PanelRuntimeHelpers";
import { createNonce } from "../shared/webview/WebviewNonce";
import type { BuildCompareOptions, BuildCompareRunExpectations } from "./BuildCompareOptions";
import { BuildComparePanelView } from "./BuildComparePanelView";
import { BuildCompareParameterSession } from "./BuildCompareParametersSection";
import { type SourceRuns, sourceRun, sourceRuns } from "./BuildCompareSourceRuns";
import {
  loadBuildCompareConsoleViewModel,
  loadBuildCompareViewModel
} from "./BuildCompareViewModel";
import { SourceChangesCoordinator } from "./SourceChangesCoordinator";
import type {
  BuildCompareConsoleSectionViewModel,
  BuildCompareViewModel
} from "./shared/BuildCompareContracts";
import type {
  BuildCompareOutgoingMessage,
  UpdateBuildCompareMessage
} from "./shared/BuildComparePanelMessages";
import type { BuildComparePanelSerializedState } from "./shared/BuildComparePanelWebviewState";
import type { SourceActionMessage } from "./shared/SourceChanges";

export interface BuildComparePanelLoadOptions {
  refreshDefinitions?: boolean;
  getCompareOptions?: () => BuildCompareOptions;
  label?: string;
  expectedRuns?: BuildCompareRunExpectations;
  panelState?: BuildComparePanelSerializedState;
  historyJobUrl?: string;
  authorizeHistoryOwner?: (owner: string) => Promise<boolean>;
  isCurrent?: () => boolean;
  signal?: AbortSignal;
}

export type BuildComparePanelLoadResult = { status: "ok" } | { status: "missingAssets" };

export interface BuildComparePanelRefreshOptions extends BuildComparePanelLoadOptions {
  external?: boolean;
  commit?: (state: BuildComparePanelSerializedState) => void;
  panelState: BuildComparePanelSerializedState;
}

interface LoadedComparison {
  parameters: BuildCompareParameterSession;
  model: BuildCompareViewModel;
  source: SourceChangesCoordinator;
}

function persistedPair(
  environment: JenkinsEnvironmentRef,
  state: BuildComparePanelSerializedState,
  expectedRuns?: BuildCompareRunExpectations
) {
  if (!expectedRuns) return state;
  const baseline = expectedRuns.get(state.baselineBuildUrl);
  const target = expectedRuns.get(state.targetBuildUrl);
  return {
    ...state,
    controllerUrl: stripUrlCredentials(normalizeJenkinsUrlForComparison(environment.url)),
    baselineQueueId: baseline?.queueId,
    targetQueueId: target?.queueId,
    baselineResult: baseline?.completion?.result ?? baseline?.savedResult,
    targetResult: target?.completion?.result ?? target?.savedResult
  };
}

export class BuildComparePanelController {
  private displayedParameters?: BuildCompareParameterSession;
  private parameterRead?: AbortController;
  private readonly view: BuildComparePanelView;
  // Never queue the Jenkins reads. Only serialize the visible transition, so a
  // later failure or busy message is stamped with the last delivered revision.
  private readonly deliver = createSerialTaskQueue();
  private disposed = false;
  private readonly loadTokenTracker = new LoadTokenTracker();
  private consoleLoadToken?: number;
  private consoleRead?: AbortController;
  private loadedConsoleSection?: BuildCompareConsoleSectionViewModel;
  private hasRenderedComparison = false;
  private initialParameters?: Pick<BuildCompareViewModel, "parameters">;
  private committedUpdate?: UpdateBuildCompareMessage;
  private pendingNotice?: BuildCompareOutgoingMessage;
  private ready = false;
  private source?: SourceChangesCoordinator;
  private preferredRepository?: string;
  private sourcePair?: readonly string[];

  private pairMatches(baseline: string, target: string) {
    return this.sourcePair?.includes(baseline) && this.sourcePair.includes(target);
  }

  handleSourceAction(message: SourceActionMessage) {
    this.source?.handle(message);
  }

  private commitSource(source: SourceChangesCoordinator, preserve = false) {
    this.preferredRepository = preserve ? this.source?.repository : undefined;
    this.source?.dispose();
    this.source = source;
    if (this.ready) source.ready(this.preferredRepository);
  }

  constructor(
    private readonly panel: vscode.WebviewPanel,
    extensionUri: vscode.Uri
  ) {
    this.view = new BuildComparePanelView(panel, extensionUri);
  }

  /** Invalidates in-flight loads so they stop posting to a disposed webview. */
  dispose(): void {
    this.disposed = true;
    this.resetComparison();
  }

  private resetComparison() {
    this.displayedParameters?.dispose();
    this.displayedParameters = undefined;
    this.parameterRead?.abort();
    const token = this.loadTokenTracker.next();
    this.consoleRead?.abort();
    this.source?.dispose();
    this.source = undefined;
    this.consoleLoadToken = undefined;
    this.loadedConsoleSection = undefined;
    this.hasRenderedComparison = false;
    this.ready = false;
    this.initialParameters = undefined;
    this.committedUpdate = undefined;
    this.pendingNotice = undefined;
    return token;
  }

  get revision() {
    return this.consoleLoadToken;
  }

  /** True once the React app shows a comparison that refresh/swap can update in place. */
  get canUpdateInPlace(): boolean {
    return this.hasRenderedComparison;
  }

  /**
   * Re-sends the console section when the webview signals it is ready; the
   * initial updateConsoleSection message is dropped if it arrives before the
   * React app attaches its window message listener.
   */
  handleWebviewReady(): Promise<void> {
    return this.deliver(async () => {
      if (this.disposed) return;
      this.ready = true;
      const replacement = this.committedUpdate;
      if (replacement) {
        this.displayedParameters?.check(replacement.model);
        await this.post(replacement);
      } else if (this.initialParameters && this.revision !== undefined) {
        const revision = this.revision;
        await this.sendInitialParameters(this.initialParameters, revision);
        if (this.disposed || this.revision !== revision) return;
      }
      const notice = this.pendingNotice;
      if (notice && (await this.post(notice))) this.pendingNotice = undefined;
      this.source?.ready(this.preferredRepository);
      if (this.loadedConsoleSection)
        await this.post({
          type: "updateConsoleSection",
          revision: this.revision,
          console: this.loadedConsoleSection
        });
    });
  }

  private async sendInitialParameters(
    initial: Pick<BuildCompareViewModel, "parameters">,
    revision: number
  ) {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (this.disposed || this.revision !== revision) return;
      this.displayedParameters?.check(initial);
      if (
        await this.post({
          type: "updateParameterSection",
          revision,
          parameters: initial.parameters
        })
      )
        return;
    }
  }

  private async post(message: BuildCompareOutgoingMessage) {
    if (this.disposed) return false;
    try {
      return await this.view.postMessage(message);
    } catch {
      return false;
    }
  }

  private async notify(message: BuildCompareOutgoingMessage) {
    const sent = await this.post(message);
    this.pendingNotice = sent && this.ready ? undefined : message;
  }

  async load(
    backend: BuildCompareBackend,
    compareOptions: BuildCompareOptions,
    environment: JenkinsEnvironmentRef,
    baselineBuildUrl: string,
    targetBuildUrl: string,
    options?: BuildComparePanelLoadOptions
  ): Promise<BuildComparePanelLoadResult> {
    const token = this.resetComparison();
    const nonce = createNonce();
    // A window may be reloaded while waiting for verification or after a
    // rejected load. Keep the accepted identities even on temporary pages.
    const panelState =
      options?.panelState && persistedPair(environment, options.panelState, options.expectedRuns);
    const assets = this.view.resolveAssetsAndRenderLoading({
      nonce,
      panelState
    });
    if (!assets) {
      return { status: "missingAssets" };
    }

    let comparison: LoadedComparison;
    try {
      comparison = await this.loadModel(
        token,
        backend,
        compareOptions,
        environment,
        baselineBuildUrl,
        targetBuildUrl,
        options
      );
    } catch (error) {
      if (!this.loadTokenTracker.isCurrent(token)) {
        return { status: "ok" };
      }
      this.view.setTitle(options?.label);
      this.view.renderError(`Build comparison could not be loaded. ${formatError(error)}`, {
        nonce,
        panelState: panelState && persistedPair(environment, panelState, options?.expectedRuns)
      });
      throw error;
    }
    const { parameters, model, source } = comparison;
    if (!this.loadTokenTracker.isCurrent(token)) {
      parameters.dispose();
      return { status: "ok" };
    }

    this.view.setTitle(
      options?.label ?? `${model.baseline.displayName} vs ${model.target.displayName}`
    );
    this.displayedParameters = parameters;
    parameters.check(model);
    // VS Code can recreate a document from this HTML after the policy or
    // sensitivity evidence changes. Recheck parameter rows at each handshake.
    if (model.parameters.items.length || model.parameters.unchangedCount) {
      this.initialParameters = { parameters: model.parameters };
      model.parameters = {
        // Leave Refresh and Swap usable even if VS Code drops both posts.
        status: "unavailable",
        summaryLabel: "Refresh the comparison if parameters do not appear.",
        items: [],
        unchangedCount: 0
      };
    }
    this.view.renderModel(model, assets, {
      nonce,
      panelState:
        options?.panelState && persistedPair(environment, options.panelState, options.expectedRuns)
    });
    this.hasRenderedComparison = true;
    this.consoleLoadToken = token;
    this.commitSource(source);
    this.sourcePair = [baselineBuildUrl, targetBuildUrl];
    void this.loadConsoleSection(
      token,
      backend,
      compareOptions,
      environment,
      baselineBuildUrl,
      targetBuildUrl
    );
    return { status: "ok" };
  }

  /**
   * Reloads the comparison and posts it to the already-rendered webview. On
   * failure the webview keeps its last good content and shows the error inline.
   * Resolves to false when a newer load superseded this one.
   */
  async refresh(
    backend: BuildCompareBackend,
    compareOptions: BuildCompareOptions,
    environment: JenkinsEnvironmentRef,
    baselineBuildUrl: string,
    targetBuildUrl: string,
    options: BuildComparePanelRefreshOptions
  ): Promise<boolean> {
    this.parameterRead?.abort();
    const token = this.loadTokenTracker.next();

    this.source?.cancelAction();
    const active = () =>
      !this.disposed && !options.signal?.aborted && this.loadTokenTracker.isCurrent(token);
    if (options.external) {
      await this.deliver(async () => {
        if (active() && this.revision !== undefined)
          await this.notify({
            type: "replacementStarted",
            revision: this.revision
          } satisfies BuildCompareOutgoingMessage);
      });
      if (!active()) return false;
    }
    let comparison: LoadedComparison;
    try {
      comparison = await this.loadModel(
        token,
        backend,
        compareOptions,
        environment,
        baselineBuildUrl,
        targetBuildUrl,
        options
      );
    } catch (error) {
      return this.deliver(async () => {
        if (!active()) return false;
        const message = options.external
          ? `Open the requested builds again to retry. ${formatError(error)}`
          : `Build comparison could not be refreshed. ${formatError(error)}`;
        await this.notify({
          type: "buildCompareRefreshFailed",
          revision: this.revision,
          message,
          ...(options.external && { external: true })
        } satisfies BuildCompareOutgoingMessage);
        throw error;
      });
    }
    const { parameters, model, source } = comparison;
    return this.deliver(async () => {
      if (!active()) return false;
      parameters.check(model);
      const update: UpdateBuildCompareMessage = {
        type: "updateBuildCompare",
        model,
        ...(options.external && { external: true }),
        panelState: persistedPair(environment, options.panelState, options.expectedRuns)
      };
      const current = () => options.isCurrent?.() ?? true;
      const delivered = current() && (await this.post(update));
      // Once sent, this revision can be visible even if a newer request has
      // started. Commit before releasing the queue to the next delivery.
      if (this.disposed) return false;
      if (!delivered) {
        await this.notify({
          type: "buildCompareRefreshFailed",
          revision: this.revision,
          ...(options.external && { external: true }),
          message: current()
            ? "VS Code could not display the new comparison. Open the requested builds again."
            : "The Jenkins environment changed. Reopen the comparison."
        });
        return false;
      }
      // A controller invalidated while VS Code was accepting the message
      // cannot own a visible model. Close it before starting any console reads.
      if (!current()) {
        this.panel.dispose();
        return false;
      }
      this.pendingNotice = undefined;
      this.displayedParameters?.dispose();
      this.displayedParameters = parameters;
      this.initialParameters = undefined;
      this.committedUpdate = update;
      this.consoleRead?.abort();
      this.consoleLoadToken = token;
      this.loadedConsoleSection = undefined;
      options.commit?.(update.panelState);
      this.commitSource(
        source,
        !options.external && this.pairMatches(baselineBuildUrl, targetBuildUrl)
      );
      this.sourcePair = [baselineBuildUrl, targetBuildUrl];
      this.view.setTitle(
        options.label ?? `${model.baseline.displayName} vs ${model.target.displayName}`
      );
      void this.loadConsoleSection(
        token,
        backend,
        compareOptions,
        environment,
        baselineBuildUrl,
        targetBuildUrl
      );
      return true;
    }).finally(() => {
      if (this.displayedParameters !== parameters) parameters.dispose();
    });
  }

  endAction() {
    return this.deliver(async () => {
      if (!this.disposed && this.revision !== undefined)
        await this.notify({
          type: "comparisonActionEnded",
          revision: this.revision
        } satisfies BuildCompareOutgoingMessage);
    });
  }

  private async loadModel(
    token: number,
    backend: BuildCompareBackend,
    compareOptions: BuildCompareOptions,
    environment: JenkinsEnvironmentRef,
    baselineBuildUrl: string,
    targetBuildUrl: string,
    options?: BuildComparePanelLoadOptions
  ): Promise<LoadedComparison> {
    const parameters = new BuildCompareParameterSession(
      () => (options?.getCompareOptions?.() ?? compareOptions).parameterRedaction
    );
    try {
      const expectedRuns = options?.expectedRuns;
      const isCurrent = () =>
        this.loadTokenTracker.isCurrent(token) &&
        !options?.signal?.aborted &&
        (options?.isCurrent?.() ?? true);
      let runs: SourceRuns | undefined;
      const read = new AbortController();
      this.parameterRead = read;
      const unlink = forwardAbort(options?.signal, read);
      const model = await withoutBrowserSignIn(() =>
        loadBuildCompareViewModel(backend, {
          parameterSession: parameters,
          signal: read.signal,
          refreshDefinitions: this.hasRenderedComparison || options?.refreshDefinitions === true,
          getCompareOptions: options?.getCompareOptions,
          expectedRuns,
          onVerifiedPair: (baseline, target) => {
            try {
              runs = sourceRuns(
                sourceRun(
                  backend,
                  environment,
                  baselineBuildUrl,
                  baseline,
                  expectedRuns?.get(baselineBuildUrl)
                ),
                sourceRun(
                  backend,
                  environment,
                  targetBuildUrl,
                  target,
                  expectedRuns?.get(targetBuildUrl)
                )
              );
            } catch {
              // Invalid SCM metadata must never block the Jenkins comparison.
            }
          },
          historyJobUrl: options?.historyJobUrl,
          authorizeHistoryOwner: options?.authorizeHistoryOwner,
          isCurrent,
          compareOptions,
          environment,
          baselineBuildUrl,
          targetBuildUrl
        })
      ).finally(unlink);
      if (!isCurrent()) throw new Error("The Jenkins environment changed. Reopen the comparison.");
      model.revision = token;
      model.access = "readOnly";
      if (options?.historyJobUrl) model.access = "history";
      else if (expectedRuns) {
        try {
          comparisonSides({ environment, expectedRuns, baselineBuildUrl, targetBuildUrl });
          model.access = "sameJob";
        } catch {
          // Unknown or unverified pairs never enable the ad hoc selection actions.
        }
      }
      const source = new SourceChangesCoordinator(
        token,
        runs,
        () => !this.disposed && this.revision === token && (options?.isCurrent?.() ?? true),
        (message) => {
          void this.post(message);
        }
      );
      return { parameters, model, source };
    } catch (error) {
      parameters.dispose();
      throw error;
    }
  }

  private async loadConsoleSection(
    token: number,
    backend: BuildCompareBackend,
    compareOptions: BuildCompareOptions,
    environment: JenkinsEnvironmentRef,
    baselineBuildUrl: string,
    targetBuildUrl: string
  ): Promise<void> {
    if (this.consoleLoadToken !== token) return;
    const read = new AbortController();
    this.consoleRead = read;
    const console = await withoutBrowserSignIn(() =>
      loadBuildCompareConsoleViewModel(backend, {
        compareOptions,
        environment,
        baselineBuildUrl,
        targetBuildUrl,
        signal: read.signal
      })
    );
    // If one reader failed early, cancel its sibling as well.
    if (console.status === "error") read.abort();
    if (this.consoleRead === read) this.consoleRead = undefined;
    if (this.consoleLoadToken !== token) {
      return;
    }
    this.loadedConsoleSection = console;
    await this.post({
      type: "updateConsoleSection",
      revision: token,
      console
    } satisfies BuildCompareOutgoingMessage);
  }
}
