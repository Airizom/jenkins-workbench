import * as vscode from "vscode";
import type { EnvironmentScopedRefreshHost } from "../../extension/ExtensionRefreshHost";
import { formatActionError } from "../../formatters/ErrorFormatters";
import { CancellationError } from "../../jenkins/errors";
import type {
  BuildStopEscalationResult,
  JenkinsDataService
} from "../../jenkins/JenkinsDataService";
import { stripUrlCredentials } from "../../jenkins/urls";
import {
  type BuildActionGuard,
  type BuildSourceEvidence,
  isBuildQueueId,
  matchesStopRun
} from "../../shared/build/BuildCompletionEvidence";
import { createLazyOutputChannel } from "../../shared/LazyOutputChannel";
import type { JenkinsPinStore } from "../../storage/JenkinsPinStore";
import type { JenkinsWatchStore } from "../../storage/JenkinsWatchStore";

import type { BuildActionTarget } from "../build/BuildCommandTargets";
import { getTreeItemLabel } from "../CommandUtils";
import {
  BuildStopEscalation,
  type BuildStopEscalationDependencies,
  type BuildStopEscalationStage
} from "./BuildStopEscalation";
import {
  type BulkAction,
  type BulkActionTarget,
  type BulkItem,
  type BulkReportItem,
  resolveBulkActionTargets,
  resolveStopTarget
} from "./BulkActionTargets";

interface JobChange {
  target: Extract<BulkActionTarget, { kind: "job" }>;
  watching: boolean;
  refresh: Set<string>;
  assertCurrent: () => void;
}

interface BulkActionDependencies {
  isCurrentController?: BuildStopEscalationDependencies["isCurrentController"];
  dataService: JenkinsDataService;
  watchStore: JenkinsWatchStore;
  pinStore: JenkinsPinStore;
  refreshHost: EnvironmentScopedRefreshHost;
  /** Replaces the post-Stop/Terminate follow-up; tests use it to observe or disable escalation. */
  createStopEscalation?: (
    dependencies: BuildStopEscalationDependencies
  ) => Pick<BuildStopEscalation, "followUp" | "dispose">;
}

export interface BulkActionRunOptions {
  /** Skips the Terminate modal when the user already accepted a Terminate prompt. Ignored for Kill. */
  confirmed?: boolean;
}

class StaleSelectionError extends Error {}

type Outcome =
  | "succeeded"
  | "unchanged"
  | "failed"
  | "unattempted"
  | "incompatible"
  | "duplicate"
  | "unsupported";
interface Result {
  item: BulkReportItem;
  outcome: Outcome;
  error?: unknown;
}

const titles: Record<BulkAction, string> = {
  stop: "Stop builds",
  terminate: "Terminate builds",
  kill: "Kill builds",
  cancel: "Cancel queue items",
  watch: "Watch jobs",
  unwatch: "Unwatch jobs",
  pin: "Pin jobs",
  unpin: "Unpin jobs"
};

const REMOTE_ACTIONS: ReadonlySet<BulkAction> = new Set(["stop", "terminate", "kill", "cancel"]);

const CONFIRM_LABELS: Partial<Record<BulkAction, string>> = {
  stop: "Stop Builds",
  terminate: "Terminate Builds",
  kill: "Kill Builds",
  cancel: "Cancel Queue Items"
};

const CONFIRM_NOTES: Partial<Record<BulkAction, string>> = {
  terminate:
    "Terminate forcibly ends the running Pipeline steps. Only Pipeline runs support it; other builds are skipped.",
  kill: [
    "Kill hard-stops the entire Pipeline run without further cleanup:",
    "post and finally blocks will not run, and agents, locks, or workspaces may be left behind.",
    "Use it only when Stop and Terminate did not end the build. Only Pipeline runs support it; other builds are skipped."
  ].join(" ")
};

const ESCALATION_OUTCOMES: Record<Extract<BuildStopEscalationResult, string>, Outcome> = {
  cancelled: "unattempted",
  "not-running": "unchanged",
  unsupported: "unsupported"
};

function environmentLabel(item: Result["item"]): string {
  return "environment" in item
    ? (item.environment.name ?? item.environment.environmentId)
    : "Other tree items";
}

function itemLabel(item: Result["item"]): string {
  const label = getTreeItemLabel(item);
  if ("buildUrl" in item) {
    return `${label} (${stripUrlCredentials(item.buildUrl)})`;
  }
  if ("queueId" in item) {
    return `${label} (queue #${item.queueId})`;
  }
  if ("jobUrl" in item) {
    return `${label} (${stripUrlCredentials(item.jobUrl)})`;
  }
  return label;
}

function groupResults(results: readonly Result[]): Map<string, Result[]> {
  const groups = new Map<string, Result[]>();
  for (const result of results) {
    const item = result.item;
    const key =
      "environment" in item
        ? `${environmentLabel(item)} [${item.environment.scope}/${item.environment.environmentId}]`
        : environmentLabel(item);
    const group = groups.get(key) ?? [];
    group.push(result);
    groups.set(key, group);
  }
  return groups;
}

export class BulkActionService implements vscode.Disposable {
  private readonly output = createLazyOutputChannel("Jenkins Bulk Actions");
  private readonly stopEscalation: Pick<BuildStopEscalation, "followUp" | "dispose">;
  private disposed = false;

  constructor(private readonly dependencies: BulkActionDependencies) {
    const escalationDependencies: BuildStopEscalationDependencies = {
      isCurrentController: dependencies.isCurrentController,
      dataService: dependencies.dataService,
      refreshHost: dependencies.refreshHost,
      runAction: async (action, items, options) => {
        const targets = items.flatMap((item) => resolveStopTarget(item)?.target ?? []);
        await this.runResolved(action, targets, [], options);
      },
      log: (lines) => {
        for (const line of lines) {
          this.output.appendLine(line);
        }
      },
      showLog: () => this.output.show(true)
    };
    this.stopEscalation =
      dependencies.createStopEscalation?.(escalationDependencies) ??
      new BuildStopEscalation(escalationDependencies);
  }

  dispose(): void {
    this.disposed = true;
    this.stopEscalation.dispose();
    this.output.dispose();
  }

  async run(
    action: BulkAction,
    items: readonly BulkItem[],
    options: BulkActionRunOptions = {}
  ): Promise<void> {
    const { targets, incompatible, duplicates } = resolveBulkActionTargets(action, [...items]);
    const results: Result[] = [
      ...incompatible.map((item): Result => ({ item, outcome: "incompatible" })),
      ...duplicates.map((item): Result => ({ item, outcome: "duplicate" }))
    ];
    await this.runResolved(action, targets, results, options);
  }

  /** A panel acts only on its captured run, independently of any tree selection. */
  async runForBuild(
    action: "stop" | "terminate" | "kill",
    item: BuildActionTarget,
    isCurrent: BuildActionGuard,
    refreshPanel?: () => Promise<void>
  ): Promise<boolean> {
    if (this.disposed || !isCurrent() || (action !== "stop" && item.pipeline === false))
      return false;
    const resolved = resolveStopTarget(item);
    if (!resolved) return false;
    return this.runResolved(action, [resolved.target], [], {}, isCurrent, refreshPanel);
  }

  private async runResolved(
    action: BulkAction,
    targets: readonly BulkActionTarget[],
    results: Result[],
    options: BulkActionRunOptions,
    isCurrent?: BuildActionGuard,
    refreshPanel?: () => Promise<void>
  ): Promise<boolean> {
    if (targets.length === 0) {
      await this.report(action, results, "No eligible items selected");
      return false;
    }
    const remote = REMOTE_ACTIONS.has(action);
    const preconfirmed = action === "terminate" && options.confirmed === true;
    if (remote && !preconfirmed && !(await this.confirm(action, targets, results.length))) {
      return false;
    }
    if (isCurrent && !isCurrent()) return false;

    const stopped: BuildActionTarget[] = [];
    const refresh = new Set<string>();
    let next = 0;
    let completed = 0;
    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: titles[action], cancellable: true },
      async (progress, token) => {
        const attempt = async (
          target: BulkActionTarget
        ): Promise<Pick<Result, "outcome" | "error">> => {
          try {
            const result = await this.execute(action, target, refresh, token, isCurrent);
            if (typeof result === "string") return { outcome: result };
            stopped.push(result);
            return { outcome: "succeeded" };
          } catch (error) {
            return error instanceof CancellationError
              ? { outcome: "unattempted" }
              : { outcome: "failed", error };
          }
        };
        const worker = async (): Promise<void> => {
          while (next < targets.length && !token.isCancellationRequested && !this.disposed) {
            if (isCurrent && !isCurrent()) return;
            const target = targets[next++];
            const { outcome, error } = await attempt(target);
            if (remote && outcome !== "unattempted") {
              refresh.add(target.item.environment.environmentId);
            }
            results.push({ item: target.item, outcome, error });
            completed++;
            progress.report({
              increment: 100 / targets.length,
              message: `${completed} of ${targets.length}`
            });
          }
        };
        await Promise.all(Array.from({ length: remote ? Math.min(3, targets.length) : 1 }, worker));
        for (const target of targets.slice(next)) {
          results.push({ item: target.item, outcome: "unattempted" });
        }
      }
    );
    for (const environmentId of refresh) {
      this.dependencies.refreshHost.fullEnvironmentRefresh({ environmentId });
    }
    if (isCurrent && !isCurrent() && results.every((r) => r.outcome === "unattempted"))
      return false;
    const reporting = this.report(action, results);
    const refreshed = this.followStoppedBuilds(action, stopped, isCurrent, refreshPanel);
    // A panel should be usable while the non-modal result toast is still visible.
    if (isCurrent) {
      void reporting.catch((error) => console.warn("Unable to report Jenkins build action", error));
    } else {
      await reporting;
    }
    await refreshed;
    return stopped.length > 0;
  }

  private followStoppedBuilds(
    action: BulkAction,
    stopped: BuildActionTarget[],
    isCurrent?: BuildActionGuard,
    refreshPanel?: () => Promise<void>
  ) {
    if (!stopped.length) return;
    const refreshed = refreshPanel
      ? Promise.resolve()
          .then(refreshPanel)
          .catch((error) => console.warn("Unable to refresh build after stop", error))
          .then(() => {
            isCurrent?.();
            return isCurrent?.evidence;
          })
      : undefined;
    if ((action === "stop" || action === "terminate") && !this.disposed) {
      const evidence = isCurrent?.evidence;
      if (evidence?.isBuilding !== false) {
        const queueId = evidence?.queueId;
        this.startStopEscalation(
          action,
          queueId === undefined ? stopped : [{ ...stopped[0], queueId }],
          refreshed
        );
      }
    }
    return refreshed;
  }

  private startStopEscalation(
    stage: BuildStopEscalationStage,
    stopped: readonly BuildActionTarget[],
    refreshed?: Promise<BuildSourceEvidence | undefined>
  ): void {
    if (stopped.length === 0) {
      return;
    }
    void this.stopEscalation
      .followUp(stage, stopped, ...(refreshed ? [refreshed] : []))
      .catch((error: unknown) => {
        this.output.appendLine(`Stop follow-up failed: ${formatActionError(error)}`);
      });
  }

  private async execute(
    action: BulkAction,
    target: BulkActionTarget,
    refresh: Set<string>,
    token: vscode.CancellationToken,
    isCurrent?: BuildActionGuard
  ): Promise<Outcome | BuildActionTarget> {
    const { dataService } = this.dependencies;
    const { environment } = target.item;
    if (target.kind === "build") {
      return this.stopBuildTarget(action, target, token, isCurrent);
    }
    if (target.kind === "queue") {
      const current = () =>
        !this.disposed &&
        !token.isCancellationRequested &&
        this.dependencies.isCurrentController?.(environment) !== false;
      if (!current()) return "unattempted";
      const observed = await dataService.getQueueItem(environment, target.item.queueId);
      if (!current()) return "unattempted";
      const { taskUrl, inQueueSince, queueId } = target.item;
      if (
        observed.id !== queueId ||
        observed.cancelled ||
        observed.executable ||
        (taskUrl !== undefined && taskUrl !== observed.task?.url) ||
        (inQueueSince !== undefined && inQueueSince !== observed.inQueueSince)
      )
        throw new StaleSelectionError("The selected item changed or is no longer queued.");
      await dataService.cancelQueueItem(environment, target.item.queueId, current);
      return "succeeded";
    }
    if (this.dependencies.isCurrentController?.(environment) === false) return "unattempted";
    // The store serializes changes. A controller may be removed or rebased
    // between the presence check and this target's turn in that queue.
    const assertCurrent = () => {
      if (
        this.disposed ||
        token.isCancellationRequested ||
        this.dependencies.isCurrentController?.(environment) === false
      )
        throw new CancellationError();
    };
    const watching = action === "watch" || action === "unwatch";
    const change = { target, watching, refresh, assertCurrent };
    return action === "watch" || action === "pin"
      ? this.addJobTarget(change)
      : this.removeJobTarget(change);
  }

  private async stopBuildTarget(
    action: BulkAction,
    target: Extract<BulkActionTarget, { kind: "build" }>,
    token: vscode.CancellationToken,
    isCurrent?: BuildActionGuard
  ): Promise<Outcome | BuildActionTarget> {
    const { dataService } = this.dependencies;
    const { environment } = target.item;
    const active: BuildActionGuard = (observed) =>
      !this.disposed &&
      !token.isCancellationRequested &&
      this.dependencies.isCurrentController?.(environment) !== false &&
      (isCurrent?.(observed) ?? true);
    if (!active()) return "unattempted";
    if (action === "terminate" || action === "kill") {
      const result = await dataService.escalateBuildStop(
        environment,
        target.url,
        action === "terminate" ? "term" : "kill",
        active,
        { buildNumber: target.item.buildNumber, queueId: target.item.queueId }
      );
      if (typeof result === "string") return ESCALATION_OUTCOMES[result];
      return isBuildQueueId(result.queueId)
        ? { ...target.item, queueId: result.queueId }
        : target.item;
    }
    const checked = await this.checkStop(target, active, !!isCurrent);
    if (typeof checked === "string") return checked;
    const { queueId } = checked;
    await dataService.stopBuild(environment, target.url, active);
    return isBuildQueueId(queueId) ? { ...target.item, queueId } : target.item;
  }

  private async checkStop(
    target: Extract<BulkActionTarget, { kind: "build" }>,
    active: BuildActionGuard,
    isPanel: boolean
  ) {
    // A numbered endpoint can be reused while the modal is open.
    const state = await this.dependencies.dataService.getBuildStopState(
      target.item.environment,
      target.url
    );
    if (!active()) return "unattempted";
    if (!matchesStopRun(target.item, state))
      throw new StaleSelectionError("The Jenkins build changed. Reopen the build to stop it.");
    if (state.building !== true) {
      if (!isPanel) throw new StaleSelectionError("The selected build is no longer running.");
      return "unchanged";
    }
    if (!active({ ...state, number: state.number ?? target.item.buildNumber }))
      return "unattempted";
    return state;
  }

  private async addJobTarget({
    target,
    watching,
    refresh,
    assertCurrent
  }: JobChange): Promise<Outcome> {
    const { watchStore, pinStore } = this.dependencies;
    const { environment } = target.item;
    const present = await Promise.all(
      target.aliases.map((url) =>
        watching
          ? watchStore.isWatched(environment.scope, environment.environmentId, url)
          : pinStore.isPinned(environment.scope, environment.environmentId, url)
      )
    );
    assertCurrent();
    if (present.some(Boolean)) {
      return "unchanged";
    }
    const entry = {
      environmentId: environment.environmentId,
      jobUrl: target.url,
      jobName: target.item.label,
      jobKind: target.item.jobKind
    };
    if (watching) {
      await watchStore.addWatch(environment.scope, entry, assertCurrent);
    } else {
      await pinStore.addPin(environment.scope, entry, assertCurrent);
    }
    refresh.add(environment.environmentId);
    return "succeeded";
  }

  private async removeJobTarget({
    target,
    watching,
    refresh,
    assertCurrent
  }: JobChange): Promise<Outcome> {
    const { watchStore, pinStore } = this.dependencies;
    const { environment } = target.item;
    const remove = (url: string) =>
      watching
        ? watchStore.removeWatch(environment.scope, environment.environmentId, url, assertCurrent)
        : pinStore.removePin(environment.scope, environment.environmentId, url, assertCurrent);
    const removals = await Promise.allSettled(target.aliases.map(remove));
    const removed = removals.some((result) => result.status === "fulfilled" && result.value);
    if (removed) {
      refresh.add(environment.environmentId);
    }
    const errors = removals.flatMap((result) =>
      result.status === "rejected" ? [result.reason] : []
    );
    if (errors.length && errors.every((error) => error instanceof CancellationError))
      return removed ? "succeeded" : "unattempted";
    if (errors.length > 0) {
      throw new Error(
        `Failed to remove ${watching ? "watch" : "pin"} aliases: ${errors.map(formatActionError).join("; ")}`
      );
    }
    return removed ? "succeeded" : "unchanged";
  }

  private async confirm(
    action: BulkAction,
    targets: readonly BulkActionTarget[],
    skipped: number
  ): Promise<boolean> {
    const preview = targets
      .slice(0, 20)
      .map((target): Result => ({ item: target.item, outcome: "unattempted" }));
    const lines: string[] = [];
    for (const [environment, group] of groupResults(preview)) {
      lines.push(environment, ...group.map((result) => `  ${itemLabel(result.item)}`));
    }
    if (targets.length > preview.length) {
      lines.push(`…and ${targets.length - preview.length} more.`);
    }
    if (skipped > 0) {
      lines.push(`${skipped} incompatible or duplicate selected row(s) will be skipped.`);
    }
    const note = CONFIRM_NOTES[action];
    if (note) {
      lines.unshift(note, "");
    }
    const label = CONFIRM_LABELS[action] ?? titles[action];
    const choice = await vscode.window.showWarningMessage(
      `${label}: ${targets.length} eligible item(s)?`,
      { modal: true, detail: lines.join("\n") },
      label
    );
    return choice === label;
  }

  private async report(
    action: BulkAction,
    results: readonly Result[],
    message?: string
  ): Promise<void> {
    const counts = new Map<Outcome, number>();
    for (const result of results) {
      counts.set(result.outcome, (counts.get(result.outcome) ?? 0) + 1);
    }
    const detail =
      results.length === 1 && results[0].error instanceof StaleSelectionError
        ? ` ${results[0].error.message}`
        : "";
    const summary = `${titles[action]}: ${message ?? [...counts].map(([outcome, count]) => `${count} ${outcome}`).join(", ")}.${detail}`;
    this.output.appendLine(`\n${new Date().toISOString()} — ${summary}`);
    this.logResults(results);
    const errors = counts.get("failed") ?? 0;
    const succeeded = counts.get("succeeded") ?? 0;
    const unsupported = counts.get("unsupported") ?? 0;
    let choice: string | undefined;
    if (errors > 0 && succeeded === 0) {
      choice = await vscode.window.showErrorMessage(summary, "Show Details");
    } else if (errors > 0 || unsupported > 0) {
      choice = await vscode.window.showWarningMessage(summary, "Show Details");
    } else {
      choice = await vscode.window.showInformationMessage(summary, "Show Details");
    }
    if (choice === "Show Details") {
      this.output.show(true);
    }
  }

  private logResults(results: readonly Result[]): void {
    for (const [environment, group] of groupResults(results)) {
      this.output.appendLine(environment);
      for (const result of group) {
        this.output.appendLine(
          `  ${result.outcome}: ${itemLabel(result.item)}${result.error === undefined ? "" : ` — ${formatActionError(result.error)}`}`
        );
      }
    }
  }
}
