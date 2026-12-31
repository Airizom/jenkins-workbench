import * as vscode from "vscode";
import { resolveBuildResultClass } from "../formatters/BuildStatusFormatters";
import { formatCompletionStatus } from "../formatters/CompletionFormatters";
import { resolveTrustedJenkinsUrl } from "../jenkins/client/JenkinsTrustedUrl";
import { formatEnvironmentDisplayName } from "../jenkins/EnvironmentLabels";
import type { JenkinsDataService } from "../jenkins/JenkinsDataService";
import {
  type JenkinsEnvironmentRef,
  toJenkinsEnvironmentRef
} from "../jenkins/JenkinsEnvironmentRef";
import { corroboratesBuildUrl } from "../jenkins/ReportedBuildUrl";
import type { EnvironmentDiagnosticsPanelLauncher } from "../panels/EnvironmentDiagnosticsPanel";
import type { FollowedBuildActions } from "../services/buildFollow/BuildFollowTypes";
import {
  isBuildQueueId,
  isBuildTimestamp,
  matchesBuildActionRun
} from "../shared/build/BuildCompletionEvidence";
import type { JenkinsEnvironmentStore } from "../storage/JenkinsEnvironmentStore";
import type { JenkinsWatchStore } from "../storage/JenkinsWatchStore";
import { isWatchMuted, readWatchPreferences } from "../storage/WatchPreferences";
import { openExternalHttpUrlWithWarning } from "../ui/OpenExternalUrl";
import type {
  StatusNotifier,
  WatchBuildNotification,
  WatchContext,
  WatchNotification
} from "../watch/StatusNotifier";
import type { WatchNotificationOptions } from "./ExtensionConfig";

interface WatchActionDependencies {
  watches?: Pick<JenkinsWatchStore, "currentWatch">;
  store: Pick<JenkinsEnvironmentStore, "getEnvironments" | "isCurrentController">;
  dataService: Pick<JenkinsDataService, "getBuildDetails">;
  actions: FollowedBuildActions;
  diagnostics: Pick<EnvironmentDiagnosticsPanelLauncher, "show">;
}

const DETAILS = "View Build Details";
const LOG = "Preview Log";
const BROWSER = "Open in Jenkins";
const DIAGNOSE = "Test Connection";

// Jenkins-supplied labels and input prompts can themselves contain a pasted
// HTTP header or credential-bearing URL. Never include such text in a toast.
function displayText(text: string) {
  return /(?:authorization|cookie|x-api-key)\s*:|https?:\/\/[^\s/]*@|[?&](?:token|access_token|password|api_key)=/i.test(
    text
  )
    ? "[redacted]"
    : text;
}

function buildLabel(notification: WatchBuildNotification) {
  const { buildNumber } = notification;
  const jobLabel = displayText(notification.jobLabel);
  return buildNumber === undefined ? jobLabel : `${jobLabel} #${buildNumber}`;
}

function present(notification: WatchNotification) {
  const environment = displayText(
    formatEnvironmentDisplayName(notification.environment) || "Jenkins"
  );
  if (notification.kind === "watchError") {
    const jobLabel = displayText(notification.jobLabel);
    if (notification.reason === "missing") {
      return vscode.window.showWarningMessage(
        `${jobLabel} is unavailable in ${environment}. Keeping the watch and retrying.`
      );
    }
    return vscode.window.showWarningMessage(
      `Unable to poll ${jobLabel} in ${environment} after ${notification.attempts} attempts. Keeping the watch. Check connectivity or credentials.`,
      DIAGNOSE
    );
  }

  const label = buildLabel(notification);
  const actions = notification.target ? [DETAILS, LOG, BROWSER] : [];
  switch (notification.kind) {
    case "unstable":
      return vscode.window.showWarningMessage(
        `${label} became unstable in ${environment}.`,
        ...actions
      );
    case "failure":
      return vscode.window.showErrorMessage(`${label} failed in ${environment}.`, ...actions);
    case "recovery":
      return vscode.window.showInformationMessage(
        `${label} recovered in ${environment}.`,
        ...actions
      );
    case "completion": {
      const status = formatCompletionStatus(notification.result, notification.color);
      const message = `${label} completed (${status.label}) in ${environment}.`;
      return status.severity === "warning"
        ? vscode.window.showWarningMessage(message, ...actions)
        : vscode.window.showInformationMessage(message, ...actions);
    }
    case "pendingInput": {
      const prompt = notification.inputMessage
        ? ` Prompt: ${displayText(notification.inputMessage)}`
        : "";
      return vscode.window.showInformationMessage(
        `${label} is awaiting input in ${environment}.${prompt}`,
        ...(notification.target ? [DETAILS, BROWSER] : [])
      );
    }
  }
}

function notificationCategory(notification: WatchNotification) {
  if (notification.kind !== "completion") return notification.kind;
  const result = resolveBuildResultClass(notification.result);
  return result === "success" || result === "failure" || result === "unstable" ? result : "other";
}

export class VscodeStatusNotifier implements StatusNotifier, vscode.Disposable {
  private disposed = false;

  constructor(
    private readonly getOptions: () => WatchNotificationOptions,
    private readonly deps: WatchActionDependencies
  ) {}

  dispose(): void {
    this.disposed = true;
  }

  notify(notification: WatchNotification): void {
    if (this.disposed) return;
    const options = this.getOptions();
    if (!options.enabled) return;
    const { scope, environmentId } = notification.environment;
    const watch = this.deps.watches?.currentWatch(
      scope,
      environmentId,
      notification.storedJobUrl ?? notification.jobUrl
    );
    if (this.deps.watches && !watch) return;
    const preferences = readWatchPreferences(watch?.notifications);
    if (isWatchMuted(preferences)) return;
    if (preferences.categories) {
      if (!preferences.categories.includes(notificationCategory(notification))) return;
    } else if (!options[notification.kind]) return;
    // Each toast owns its snapshot. Neither selection nor a UI failure can hold up polling.
    void this.handleNotification(notification).catch(() => {
      if (!this.disposed) console.warn("Unable to display a Jenkins watch notification.");
    });
  }

  private async currentEnvironment({ scope, environmentId, url }: WatchContext["environment"]) {
    const { store } = this.deps;
    const saved = (await store.getEnvironments(scope)).find((entry) => entry.id === environmentId);
    if (!saved || !store.isCurrentController(scope, environmentId, url)) return;
    return toJenkinsEnvironmentRef({ ...saved, scope });
  }

  private async handleNotification(notification: WatchNotification) {
    const selection = await present(notification);
    if (!selection || this.disposed) return;
    try {
      const environment = await this.currentEnvironment(notification.environment);
      if (this.disposed) return;
      if (!environment) {
        await vscode.window.showWarningMessage(
          "The watched Jenkins environment has changed or is no longer available."
        );
        return;
      }
      if (notification.kind === "watchError") {
        if (notification.reason === "polling" && selection === DIAGNOSE)
          await this.deps.diagnostics.show(environment);
        return;
      }

      await this.handleBuildAction(notification, environment, selection);
    } catch {
      if (!this.disposed)
        await vscode.window.showWarningMessage(
          notification.kind === "watchError"
            ? "Unable to open environment diagnostics."
            : "Unable to open the watched build. Check that it still exists and you have access to Jenkins."
        );
    }
  }

  private async handleBuildAction(
    notification: WatchBuildNotification,
    environment: JenkinsEnvironmentRef,
    selection: string
  ) {
    const { target } = notification;
    if (!target) return;
    const buildUrl = resolveTrustedJenkinsUrl(environment.url, target.buildUrl, environment.url);
    const status = await this.deps.dataService.getBuildDetails(environment, buildUrl, {
      statusOnly: true,
      bypassCache: true
    });
    if (this.disposed) return;
    const current = await this.currentEnvironment(notification.environment);
    if (this.disposed) return;
    const label = buildLabel(notification);
    if (
      !current ||
      !matchesBuildActionRun(target, status) ||
      !corroboratesBuildUrl(current.url, target, status.url)
    ) {
      await vscode.window.showWarningMessage(
        `Jenkins could not confirm the original run for ${label}.`
      );
      return;
    }

    const build = {
      ...target,
      ...(isBuildTimestamp(status.timestamp) ? { timestamp: status.timestamp } : {}),
      environment: current,
      label,
      ...(isBuildQueueId(status.queueId) && { queueId: status.queueId, requireQueueId: true }),
      ...(status.building === false && {
        completion: { result: status.result ?? target.completion?.result }
      })
    };
    switch (selection) {
      case DETAILS:
        await this.deps.actions.showBuildDetails(build);
        break;
      case LOG:
        if (notification.kind !== "pendingInput") await this.deps.actions.previewLog(build);
        break;
      case BROWSER:
        await this.openInBrowser(buildUrl);
        break;
    }
  }

  private async openInBrowser(buildUrl: string) {
    const result = await openExternalHttpUrlWithWarning(buildUrl, {
      targetLabel: "Jenkins build URL",
      sourceLabel: "notification"
    });
    if (result.ok && !result.opened && !this.disposed)
      await vscode.window.showWarningMessage("Unable to open the Jenkins build in your browser.");
  }
}
