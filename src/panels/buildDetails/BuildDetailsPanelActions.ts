import * as vscode from "vscode";
import type { BuildActionTarget } from "../../commands/build/BuildCommandTargets";
import type { BuildDetailsActionService } from "../../commands/build/BuildDetailsActionService";
import type { EnvironmentScopedRefreshHost } from "../../extension/ExtensionRefreshHost";
import { formatActionError } from "../../formatters/ErrorFormatters";
import type { JenkinsBuildDetails } from "../../jenkins/types";
import { buildPendingInputBrowserUrl } from "../../jenkins/urls";
import type { BuildConsoleExporter } from "../../services/BuildConsoleExporter";
import type { BuildCompletionTracker } from "../../services/buildFollow/BuildCompletionTracker";
import type { BuildFollowUpService } from "../../services/buildFollow/BuildFollowUpService";
import type { TestSourceNavigationUiService } from "../../services/TestSourceNavigationUiService";
import { buildTestSourceNavigationContext } from "../../services/TestSourceResolver";
import {
  type BuildActionGuard,
  type BuildSourceEvidence,
  observeBuildSource
} from "../../shared/build/BuildCompletionEvidence";
import type { ArtifactActionHandler } from "../../ui/ArtifactActionHandler";
import { openExternalHttpUrlWithWarning } from "../../ui/OpenExternalUrl";
import { handlePendingInputAction } from "../../ui/PendingInputActions";
import { availableBuildActions } from "./BuildDetailsActionTarget";
import { MAX_CONSOLE_CHARS } from "./BuildDetailsConfig";
import type { BuildDetailsPanelControllerAccess } from "./BuildDetailsPanelController";
import { resolveDisplayedRun } from "./BuildDetailsRunIdentity";
import { isPipelineRestartEligible } from "./PipelineRestartEligibility";
import type { PipelineLogTargetViewModel } from "./shared/BuildDetailsContracts";
import type {
  ApproveInputMessage,
  RejectInputMessage,
  RunBuildActionMessage,
  SetBuildFollowingMessage
} from "./shared/BuildDetailsPanelMessages";

interface BuildDetailsPanelActionsOptions {
  controller: BuildDetailsPanelControllerAccess;
  getArtifactActionHandler: () => ArtifactActionHandler | undefined;
  getConsoleExporter: () => BuildConsoleExporter;
  getRefreshHost: () => EnvironmentScopedRefreshHost | undefined;
  getTestSourceNavigationUiService: () => TestSourceNavigationUiService | undefined;
  getBuildActions: () => BuildDetailsActionService | undefined;
  isCurrentController: (environment: BuildActionTarget["environment"]) => boolean;
  canStartAction: () => boolean;
  completionTracker: Pick<
    BuildCompletionTracker,
    | "followObservedBuild"
    | "getObservedBuildState"
    | "isFollowingQueueItem"
    | "stopFollowingObservedBuild"
    | "observeRunningBuild"
  >;
  getBuildFollowUp?: () => BuildFollowUpService | undefined;
}

interface PendingInputContext {
  pendingInputService: NonNullable<
    ReturnType<BuildDetailsPanelControllerAccess["getBackend"]>
  >["pendingInputs"];
  environment: NonNullable<ReturnType<BuildDetailsPanelControllerAccess["getEnvironment"]>>;
  buildUrl: string;
  environmentId: string;
  label: string;
}

export class BuildDetailsPanelActions {
  private readonly controller: BuildDetailsPanelControllerAccess;
  private readonly getArtifactActionHandler: () => ArtifactActionHandler | undefined;
  private readonly getConsoleExporter: () => BuildConsoleExporter;
  private readonly getRefreshHost: () => EnvironmentScopedRefreshHost | undefined;
  private readonly getTestSourceNavigationUiService: () =>
    | TestSourceNavigationUiService
    | undefined;
  private readonly completionTracker: BuildDetailsPanelActionsOptions["completionTracker"];
  private readonly getBuildFollowUp: () => BuildFollowUpService | undefined;

  private publishedFollowTarget?: { token: number; buildUrl: string };

  private accepted?: { loadToken: number; targetToken: number; requestIds: Set<string> };
  private pendingAction?: {
    request: RunBuildActionMessage;
    controller: AbortController;
    guard?: BuildActionGuard;
  };

  constructor(private readonly options: BuildDetailsPanelActionsOptions) {
    this.controller = options.controller;
    this.completionTracker = options.completionTracker;
    this.getArtifactActionHandler = options.getArtifactActionHandler;
    this.getConsoleExporter = options.getConsoleExporter;
    this.getRefreshHost = options.getRefreshHost;
    this.getTestSourceNavigationUiService = options.getTestSourceNavigationUiService;
    this.getBuildFollowUp = options.getBuildFollowUp ?? (() => undefined);
  }

  postBuildFollowState(source: "details" | "tracker" = "tracker"): void {
    let target = this.controller.getRunningFollowTarget();
    if (
      source === "tracker" &&
      target?.queueId !== undefined &&
      this.completionTracker.isFollowingQueueItem(target.environment, target.queueId)
    ) {
      this.completionTracker.observeRunningBuild(target, false);
      target = this.controller.getRunningFollowTarget();
    }
    const state = target && this.completionTracker.getObservedBuildState(target);
    const displayed = state === "conflict" ? undefined : target;
    const followTargetToken = this.controller.getFollowTargetToken();
    this.publishedFollowTarget = displayed
      ? { token: followTargetToken, buildUrl: displayed.buildUrl }
      : undefined;
    this.controller.postMessage({
      type: "buildFollowingChanged",
      followTargetToken,
      loadToken: this.controller.getLoadToken(),
      buildNumber: displayed?.buildNumber ?? null,
      ...(displayed?.queueId !== undefined && { queueId: displayed.queueId }),
      following: state === "following"
    });
  }

  handleSetBuildFollowing(message: SetBuildFollowingMessage): void {
    if (message.loadToken !== this.controller.getLoadToken()) {
      return;
    }
    const target = this.controller.getRunningFollowTarget();
    if (
      !target ||
      !this.publishedFollowTarget ||
      this.publishedFollowTarget.token !== message.followTargetToken ||
      this.publishedFollowTarget.buildUrl !== target.buildUrl ||
      this.controller.getFollowTargetToken() !== message.followTargetToken ||
      target.buildNumber !== message.buildNumber ||
      target.queueId !== message.queueId
    ) {
      return;
    }
    if (message.following) {
      this.completionTracker.followObservedBuild(target);
    } else {
      this.completionTracker.stopFollowingObservedBuild(target);
    }
  }

  cancelBuildAction(): void {
    this.pendingAction?.controller.abort();
  }

  cancelStaleBuildAction(): void {
    if (!this.pendingAction) return;
    if (!this.matchesPanel(this.pendingAction.request)) this.cancelBuildAction();
    // A POST may still be settling. Keep its evidence current even if the
    // panel is closed before the operation hands off to a background workflow.
    else this.pendingAction.guard?.();
  }

  private matchesPanel(request: RunBuildActionMessage) {
    return (
      request.loadToken === this.controller.getLoadToken() &&
      request.targetToken === this.controller.getActionTargetToken()
    );
  }

  private getActionReceipts(loadToken: number, targetToken: number) {
    if (this.accepted?.loadToken !== loadToken || this.accepted.targetToken !== targetToken) {
      this.accepted = { loadToken, targetToken, requestIds: new Set() };
    }
    return this.accepted.requestIds;
  }

  private getActionContext() {
    if (!this.options.canStartAction()) return;
    const target = this.controller.getBuildActionTarget();
    const service = this.options.getBuildActions();
    if (!target || !service) {
      void vscode.window.showErrorMessage("Build details are not ready.");
      return;
    }
    if (!this.options.isCurrentController(target.environment)) {
      void vscode.window.showWarningMessage(
        "The Jenkins environment changed. Reopen the build to continue."
      );
      return;
    }
    return { target, service };
  }

  private createActionGuard(
    request: RunBuildActionMessage,
    signal: AbortSignal,
    target: BuildActionTarget
  ): BuildActionGuard {
    const active: BuildActionGuard = (observed) => {
      if (
        signal.aborted ||
        !this.matchesPanel(request) ||
        !this.options.isCurrentController(target.environment)
      )
        return false;
      const current = this.controller.getBuildActionTarget();
      if (!current) return false;
      const evidence = currentActionEvidence(active.evidence ?? target, current);
      if (!evidence) return false;
      active.evidence = evidence;
      if (
        !availableBuildActions(current, !!this.controller.getCurrentDetails()?.keepLog).includes(
          request.action
        )
      )
        return false;
      if (observed) {
        const verified = observeBuildSource(evidence, observed);
        if (!verified) return false;
        active.evidence = verified;
        if (verified.queueId !== undefined) this.controller.retainActionQueueId(verified.queueId);
      }
      return true;
    };
    return active;
  }

  async handleBuildAction(request: RunBuildActionMessage): Promise<void> {
    if (!this.matchesPanel(request)) return;
    const { action, loadToken, targetToken, requestId } = request;
    const complete = () => {
      if (this.matchesPanel(request)) {
        this.controller.postMessage({
          type: "buildActionComplete",
          loadToken,
          targetToken,
          requestId
        });
      }
    };
    const requestIds = this.getActionReceipts(loadToken, targetToken);
    // A retransmission can arrive after the workflow has already completed.
    if (requestIds.has(requestId)) return;
    const pending = this.pendingAction;
    if (pending && this.matchesPanel(pending.request)) {
      if (pending.request.requestId !== requestId) complete();
      return;
    }
    pending?.controller.abort();
    const controller = new AbortController();
    this.pendingAction = { request, controller };
    try {
      const context = this.getActionContext();
      if (!context) return;
      const { target, service } = context;
      const active = this.createActionGuard(request, controller.signal, target);
      this.pendingAction.guard = active;
      if (!active()) return;
      // Keep every admitted ID until the load or run changes. Rejected
      // messages must never evict a receipt for an earlier submission.
      requestIds.add(requestId);
      const refresh = async () => {
        if (active()) await this.controller.refreshBuildStatus(loadToken);
      };
      if (await service.execute(action, target, active, controller.signal, refresh))
        await refresh();
    } catch (error) {
      if (!controller.signal.aborted && this.matchesPanel(request)) {
        void vscode.window.showErrorMessage(`Build action failed: ${formatActionError(error)}`);
      }
    } finally {
      if (this.pendingAction?.controller === controller) this.pendingAction = undefined;
      complete();
    }
  }

  async handleApproveInput(message: ApproveInputMessage): Promise<void> {
    await this.handlePendingInput(message, "approve", "approval");
  }

  async handleRejectInput(message: RejectInputMessage): Promise<void> {
    await this.handlePendingInput(message, "reject", "rejection");
  }

  /**
   * Opens the build's Jenkins input page for inputs whose values can't be entered in VS Code.
   * The URL comes from the panel's build, never from the webview.
   */
  async handleOpenPendingInputInJenkins(_message: { inputId: string }): Promise<void> {
    const buildUrl = this.controller.getBuildUrl();
    if (!buildUrl || this.controller.hasPendingSelection()) {
      void vscode.window.showErrorMessage("Build details are not ready for input approval.");
      return;
    }
    await openExternalHttpUrlWithWarning(buildPendingInputBrowserUrl(buildUrl), {
      targetLabel: "Jenkins input page",
      sourceLabel: "Build Details"
    });
  }

  private async handlePendingInput(
    message: ApproveInputMessage | RejectInputMessage,
    action: "approve" | "reject",
    readinessAction: "approval" | "rejection"
  ): Promise<void> {
    try {
      const context = this.getPendingInputContext();
      const run = this.controller.getBuildActionTarget();
      const inputs = this.controller
        .getCurrentPendingInputs()
        .filter((input) => input.id === message.inputId);
      if (
        !context ||
        !run ||
        inputs.length !== 1 ||
        message.loadToken !== this.controller.getLoadToken() ||
        message.targetToken !== this.controller.getActionTargetToken()
      ) {
        void vscode.window.showErrorMessage(
          `Build details are not ready for input ${readinessAction}.`
        );
        return;
      }
      if (message.inputRevision !== this.controller.getInputRevision()) {
        void vscode.window.showErrorMessage(
          "The pending input changed. Review the current input and try again."
        );
        return;
      }
      const { loadToken: token, targetToken: actionToken } = message;
      await handlePendingInputAction({
        expectedAction: inputs[0],
        run,
        isCurrent: () =>
          this.controller.getLoadToken() === token &&
          this.controller.getActionTargetToken() === actionToken &&
          this.controller.getInputRevision() === message.inputRevision &&
          !this.controller.hasPendingSelection() &&
          this.options.isCurrentController(context.environment) &&
          this.controller.getBuildUrl() === context.buildUrl,
        dataService: context.pendingInputService,
        environment: context.environment,
        buildUrl: run.buildUrl,
        label: context.label,
        inputId: message.inputId,
        action,
        onRefresh: () => this.refreshAfterPendingInputAction(context.environmentId)
      });
    } finally {
      // The webview keeps the input's buttons disabled until this arrives, so a
      // parameter prompt or confirmation left open cannot lead to a double submit.
      this.controller.postMessage({
        type: "pendingInputActionComplete",
        inputId: message.inputId
      });
    }
  }

  private async refreshAfterPendingInputAction(environmentId: string): Promise<void> {
    await this.controller.refreshPendingInputs();
    await this.controller.refreshBuildStatus(this.controller.getLoadToken());
    this.getRefreshHost()?.fullEnvironmentRefresh({ environmentId });
  }

  private getPendingInputContext(): PendingInputContext | undefined {
    const pendingInputService = this.controller.getBackend()?.pendingInputs;
    const environment = this.controller.getEnvironment();
    const buildUrl = this.controller.getBuildUrl();
    if (
      !pendingInputService ||
      !environment ||
      !buildUrl ||
      this.controller.hasPendingSelection()
    ) {
      return undefined;
    }
    const details = this.controller.getCurrentDetails();
    return {
      pendingInputService,
      environment,
      buildUrl,
      environmentId: environment.environmentId,
      label: details?.fullDisplayName ?? details?.displayName ?? "build"
    };
  }

  async handleRestartPipelineFromStage(message: { stageName: string }): Promise<void> {
    const restartBackend = this.controller.getBackend()?.restart;
    const environment = this.controller.getEnvironment();
    const buildUrl = this.controller.getBuildUrl();
    const details = this.controller.getCurrentDetails();
    if (!restartBackend || !environment || !buildUrl) {
      void vscode.window.showErrorMessage(
        "Build details are not ready to restart a pipeline from stage."
      );
      return;
    }
    if (!details) {
      void vscode.window.showErrorMessage(
        "Build details are still loading. Try restarting from stage again."
      );
      return;
    }
    const stageName = message.stageName;
    if (!this.canRestartStage(details, stageName)) return;

    const run = resolveDisplayedRun(environment, buildUrl, details);
    if (!run) {
      void vscode.window.showErrorMessage(
        "Could not identify the build to restart. Open its numbered build link and try again."
      );
      return;
    }
    const environmentId = environment.environmentId;
    const label = details.fullDisplayName ?? details.displayName ?? `#${details.number}`;
    if (!(await confirmRestartFromStage(label, stageName))) {
      return;
    }
    const loadingRequest = this.controller.beginLoading();
    try {
      const buildFollowUp = run.buildNumber > 0 ? this.getBuildFollowUp() : undefined;
      // Read the next build number before submitting so the new build can be told apart.
      const prepared = await buildFollowUp?.prepare({
        kind: "cause",
        environment,
        sourceBuildUrl: run.buildUrl,
        sourceUrlKind: "configured",
        sourceBuildNumber: run.buildNumber,
        cause: "restart",
        stageName
      });
      await restartBackend.restartPipelineFromStage(environment, run.buildUrl, stageName);
      const requestedMessage = `Requested restart from stage "${stageName}" for ${label}`;
      const refresh = () =>
        this.getRefreshHost()?.fullEnvironmentRefresh({ environmentId: environmentId });
      if (buildFollowUp && prepared) {
        buildFollowUp.announceAndFollow(prepared, { requestedMessage, refresh });
      } else {
        void vscode.window.showInformationMessage(`${requestedMessage}.`);
        refresh();
      }
    } catch (error) {
      void vscode.window.showErrorMessage(
        `Failed to restart ${label} from stage "${stageName}": ${formatActionError(error)}`
      );
    } finally {
      this.controller.endLoading(loadingRequest);
    }
  }

  private canRestartStage(details: JenkinsBuildDetails, stageName: string): boolean {
    if (details.building) {
      void vscode.window.showInformationMessage(
        "This build is still running. Restart from stage is available after it completes."
      );
      return false;
    }
    if (!isPipelineRestartEligible(details)) {
      void vscode.window.showInformationMessage(
        "Restart from stage is only available for failed or unstable completed builds."
      );
      return false;
    }
    if (this.controller.getPipelineRestartAvailability() === "unsupported") {
      void vscode.window.showInformationMessage(
        "Restart from stage is not available on this Jenkins instance."
      );
      return false;
    }
    const isRestartable =
      this.controller.getPipelineRestartEnabled() &&
      this.controller.getPipelineRestartableStages().includes(stageName);
    if (!isRestartable) {
      void vscode.window.showErrorMessage(
        `Stage "${stageName}" is not restartable for this build. Refresh pipeline details and try again.`
      );
      return false;
    }

    return true;
  }

  handleSelectPipelineLogNode(message: { target: PipelineLogTargetViewModel }): void {
    this.controller.selectPipelineLogTarget(message.target);
  }

  handleClearPipelineLogNode(): void {
    this.controller.clearPipelineLogTarget();
  }

  async handleDownloadAllArtifacts(): Promise<void> {
    await this.handleArtifactRequest({ action: "downloadAll" });
  }

  async handleArtifactAction(message: {
    action: "preview" | "download";
    relativePath: string;
    fileName?: string;
  }): Promise<void> {
    const fileName =
      typeof message.fileName === "string" && message.fileName.length > 0
        ? message.fileName
        : undefined;
    await this.handleArtifactRequest({
      action: message.action,
      relativePath: message.relativePath,
      fileName
    });
  }

  private async handleArtifactRequest(
    request:
      | { action: "downloadAll" }
      | { action: "preview" | "download"; relativePath: string; fileName?: string }
  ): Promise<void> {
    const artifactActionHandler = this.getArtifactActionHandler();
    const environment = this.controller.getEnvironment();
    const buildUrl = this.controller.getBuildUrl();
    const details = this.controller.getCurrentDetails();
    if (!artifactActionHandler || !environment || !buildUrl) {
      return;
    }
    await artifactActionHandler.handle({
      ...request,
      environment,
      buildUrl,
      buildNumber: details?.number,
      jobNameHint: details?.fullDisplayName?.trim() || details?.displayName?.trim() || undefined
    });
  }

  async handleReloadTestReport(message: { includeCaseLogs?: boolean }): Promise<void> {
    const details = this.controller.getCurrentDetails();
    if (!details || details.building) {
      return;
    }

    await this.controller.refreshTestReport(this.controller.getLoadToken(), {
      includeCaseLogs: message.includeCaseLogs,
      showLoading: true
    });
  }

  async handleOpenTestSource(message: {
    testName: string;
    className?: string;
    suiteName?: string;
  }): Promise<void> {
    const environment = this.controller.getEnvironment();
    const buildUrl = this.controller.getBuildUrl();
    const service = this.getTestSourceNavigationUiService();
    if (!environment || !buildUrl || !service) {
      void vscode.window.showInformationMessage(
        "Test source navigation is unavailable for this workspace."
      );
      return;
    }
    await service.openTestSource(buildTestSourceNavigationContext(environment, buildUrl), {
      testName: message.testName,
      className: message.className,
      suiteName: message.suiteName
    });
  }

  async handleExportConsole(): Promise<void> {
    const environment = this.controller.getEnvironment();
    const buildUrl = this.controller.getBuildUrl();
    const details = this.controller.getCurrentDetails();
    if (!environment || !buildUrl) {
      void vscode.window.showErrorMessage("Build details are not ready to export console output.");
      return;
    }

    const consoleExporter = this.getConsoleExporter();
    const targetUri = await promptLogSaveTarget(
      "Export Jenkins Console Output",
      "Export Logs",
      consoleExporter.getDefaultFileName(details)
    );

    if (!targetUri) {
      return;
    }
    if (!targetUri.fsPath) {
      void vscode.window.showErrorMessage("Export logs requires a file system path.");
      return;
    }

    try {
      const result = await consoleExporter.exportToFile({
        environment,
        buildUrl,
        targetPath: targetUri.fsPath
      });
      if (result.mode === "tail" || result.truncated) {
        void vscode.window.showWarningMessage(
          `Saved last ${MAX_CONSOLE_CHARS.toLocaleString()} characters of console output to ${
            targetUri.fsPath
          }.`
        );
        return;
      }
      void vscode.window.showInformationMessage(`Saved console output to ${targetUri.fsPath}.`);
    } catch (error) {
      void vscode.window.showErrorMessage(
        `Failed to export console output: ${formatActionError(error)}`
      );
    }
  }

  async handleExportPipelineNodeLog(): Promise<void> {
    const log = this.controller.getCurrentPipelineNodeLog();
    const target = log?.target;
    if (!target) {
      void vscode.window.showErrorMessage("Select a pipeline stage or step log before exporting.");
      return;
    }
    if (!log.text.trim()) {
      void vscode.window.showErrorMessage("The selected pipeline log is empty.");
      return;
    }

    const targetUri = await promptLogSaveTarget(
      "Export Pipeline Node Log",
      "Export Log",
      `jenkins-${sanitizeFilePart(target.name)}-${target.kind}-log.txt`
    );
    if (!targetUri) {
      return;
    }
    try {
      await vscode.workspace.fs.writeFile(targetUri, Buffer.from(log.text, "utf8"));
      void vscode.window.showInformationMessage(`Saved ${target.name} log to ${targetUri.fsPath}.`);
    } catch (error) {
      void vscode.window.showErrorMessage(
        `Failed to export ${target.name} log: ${formatActionError(error)}`
      );
    }
  }

  async openExternalUrl(url: string): Promise<void> {
    await openExternalHttpUrlWithWarning(url, {
      targetLabel: "Jenkins URL",
      sourceLabel: "Build Details"
    });
  }
}

const RESTART_CONFIRM_LABEL = "Restart";

async function confirmRestartFromStage(label: string, stageName: string): Promise<boolean> {
  const choice = await vscode.window.showWarningMessage(
    `Restart ${label} from stage “${stageName}”? This starts a new build.`,
    { modal: true },
    RESTART_CONFIRM_LABEL
  );
  return choice === RESTART_CONFIRM_LABEL;
}

function promptLogSaveTarget(
  title: string,
  saveLabel: string,
  defaultFileName: string
): Thenable<vscode.Uri | undefined> {
  const workspaceUri = vscode.workspace.workspaceFolders?.[0]?.uri;
  const defaultUri = workspaceUri ? vscode.Uri.joinPath(workspaceUri, defaultFileName) : undefined;
  return vscode.window.showSaveDialog({
    title,
    saveLabel,
    defaultUri,
    filters: {
      "Log files": ["log", "txt"]
    }
  });
}

function sanitizeFilePart(value: string): string {
  const sanitized = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return sanitized || "pipeline-node";
}

function currentActionEvidence(
  prior: BuildSourceEvidence,
  current: BuildActionTarget
): BuildSourceEvidence | undefined {
  let evidence = prior;
  // A transition to completed keeps the token. Check later reads against
  // that outcome even if preparation started while the build was running.
  if (current.queueId !== undefined) {
    if (evidence.queueId !== undefined && evidence.queueId !== current.queueId) return undefined;
    evidence = { ...evidence, queueId: current.queueId };
  }
  if (current.isBuilding === false) {
    return observeBuildSource(evidence, {
      number: current.buildNumber,
      queueId: current.queueId,
      building: false,
      result: current.result
    });
  }
  return evidence;
}
