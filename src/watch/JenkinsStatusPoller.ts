import * as vscode from "vscode";
import type { WatchedJobChange } from "../jenkins/data/WatchedJobChanges";
import { EnvironmentSignInRequiredError } from "../jenkins/errors";
import type { JenkinsDataService, PendingInputSummary } from "../jenkins/JenkinsDataService";
import {
  type JenkinsEnvironmentRef,
  toJenkinsEnvironmentRef
} from "../jenkins/JenkinsEnvironmentRef";
import { classifyJenkinsJob } from "../jenkins/JenkinsJobKind";
import type { JenkinsJob } from "../jenkins/types";
import type { JenkinsStatusRefreshService } from "../services/JenkinsStatusRefreshService";
import type { PendingInputRefreshCoordinator } from "../services/PendingInputRefreshCoordinator";
import { createPollBackoff, isNotFoundError } from "../services/polling/Polling";
import { isDeclaredEnvironmentId } from "../storage/DeclaredEnvironmentView";
import type {
  EnvironmentRecordsCopy,
  EnvironmentRecordsRef
} from "../storage/EnvironmentRecordCopy";
import type { EnvironmentScope, JenkinsEnvironmentStore } from "../storage/JenkinsEnvironmentStore";
import type { JenkinsWatchStore, WatchedJobEntry } from "../storage/JenkinsWatchStore";
import { JenkinsJobStatusEvaluator, type JobStatusEvaluation } from "./JenkinsJobStatusEvaluator";
import type { StatusNotifier } from "./StatusNotifier";
import {
  watchBuildContext,
  watchContext,
  watchStatusNotification
} from "./WatchNotificationTarget";
import { WatchRuntimeStateStore } from "./WatchRuntimeStateStore";

export interface JenkinsStatusPollerHost {
  fullEnvironmentRefresh(): void;
  refreshWatchPresentation?(): void;
  refreshWatchedJobs(
    environment: JenkinsEnvironmentRef,
    changes: WatchedJobChange[]
  ): Promise<void>;
}

const DEFAULT_MAX_CONSECUTIVE_ERRORS = 3;

function watchStatusUpdate(
  entry: WatchedJobEntry,
  jobName: string,
  evaluation: JobStatusEvaluation
) {
  if (
    jobName === entry.jobName &&
    !evaluation.shouldUpdateStatus &&
    !evaluation.shouldUpdateCompletion &&
    !evaluation.shouldUpdateBuilding
  )
    return;

  return {
    lastStatus: evaluation.shouldUpdateStatus ? evaluation.nextStatus : undefined,
    lastCompletedBuildNumber: evaluation.shouldUpdateCompletion
      ? evaluation.currentCompletedBuildNumber
      : undefined,
    lastCompletedTimestamp: evaluation.shouldUpdateCompletion
      ? evaluation.currentCompletedTimestamp
      : undefined,
    lastCompletedQueueId: evaluation.shouldUpdateCompletion
      ? evaluation.currentCompletedQueueId
      : undefined,
    lastIsBuilding: evaluation.shouldUpdateBuilding ? evaluation.currentIsBuilding : undefined,
    jobName
  };
}

export interface StatusPollerStartOptions {
  /** Delay before the first poll; later polls follow the shared status tick. */
  initialDelayMs?: number;
}

export class JenkinsStatusPoller implements vscode.Disposable {
  private tickSubscription: vscode.Disposable | undefined;
  private initialPollHandle: ReturnType<typeof setTimeout> | undefined;
  private isPolling = false;
  private hasPendingPoll = false;
  private readonly environmentPolls = new Map<string, Promise<void>>();
  private readonly pendingEnvironments = new Set<string>();
  private disposed = false;
  private readonly _onDidChangeWatchErrorCount = new vscode.EventEmitter<number>();
  private readonly evaluator: JenkinsJobStatusEvaluator;
  private readonly watchStates = new WatchRuntimeStateStore();
  private maxConsecutiveErrors: number;
  private watchErrorCount = 0;

  readonly onDidChangeWatchErrorCount = this._onDidChangeWatchErrorCount.event;

  constructor(
    private readonly store: JenkinsEnvironmentStore,
    private readonly dataService: JenkinsDataService,
    private readonly statusRefreshService: JenkinsStatusRefreshService,
    private readonly pendingInputCoordinator: PendingInputRefreshCoordinator,
    private readonly watchStore: JenkinsWatchStore,
    private readonly notifier: StatusNotifier,
    private readonly host: JenkinsStatusPollerHost,
    maxConsecutiveErrors = DEFAULT_MAX_CONSECUTIVE_ERRORS
  ) {
    this.maxConsecutiveErrors = this.normalizeMaxConsecutiveErrors(maxConsecutiveErrors);
    this.evaluator = new JenkinsJobStatusEvaluator();
  }

  /** Latest status for the Watched tree, without another job or input request. */
  getWatchObservation(entry: WatchedJobEntry) {
    const state = this.watchStates.get(entry);
    if (!state) return;
    if (state.missing || state.failureCount >= this.maxConsecutiveErrors)
      return { unavailable: true };
    return state.job
      ? { ...state.job, pendingInput: !!state.pendingInput, unavailable: false }
      : undefined;
  }

  invalidatePresentation(environmentId?: string) {
    this.watchStates.invalidatePresentation(environmentId);
  }

  updateMaxConsecutiveErrors(maxConsecutiveErrors: number): void {
    if (this.disposed) {
      return;
    }
    const next = this.normalizeMaxConsecutiveErrors(maxConsecutiveErrors);

    if (next === this.maxConsecutiveErrors) {
      return;
    }

    this.maxConsecutiveErrors = next;
    this.watchStates.resetFailureCounts();
    this.host.refreshWatchPresentation?.();
    this.synchronizeWatchErrorCount();
  }

  /**
   * Copies in-memory watch state (failure counts, notified pending inputs) to another
   * environment id or scope when an environment is linked to a shared definition.
   */
  // fallow-ignore-next-line unused-class-member -- called through the lazy poller record adapter in CoreProviders
  copyWatchRuntimeState(
    from: EnvironmentRecordsRef,
    to: EnvironmentRecordsRef
  ): EnvironmentRecordsCopy {
    const copy = this.watchStates.copyEnvironmentRecords(from, to);
    if (copy.copied > 0) {
      this.synchronizeWatchErrorCount();
    }
    return copy;
  }

  /** Drops an environment's in-memory watch state once it is removed or hidden. */
  // fallow-ignore-next-line unused-class-member -- called through the lazy poller record adapter in CoreProviders
  removeWatchRuntimeState(ref: EnvironmentRecordsRef): void {
    this.watchStates.clearEnvironment(ref.scope, ref.environmentId);
    this.synchronizeWatchErrorCount();
  }

  start(options: StatusPollerStartOptions = {}): void {
    if (this.disposed || this.tickSubscription) {
      return;
    }

    this.tickSubscription = this.statusRefreshService.onDidTick(() => {
      this.clearInitialPoll();
      void this.poll();
    });
    const initialDelayMs = options.initialDelayMs ?? 0;
    if (initialDelayMs <= 0) {
      void this.poll();
      return;
    }
    this.initialPollHandle = setTimeout(() => {
      this.initialPollHandle = undefined;
      void this.poll();
    }, initialDelayMs);
  }

  private clearInitialPoll(): void {
    if (this.initialPollHandle) {
      clearTimeout(this.initialPollHandle);
      this.initialPollHandle = undefined;
    }
  }

  private normalizeMaxConsecutiveErrors(maxConsecutiveErrors: number): number {
    return Number.isFinite(maxConsecutiveErrors)
      ? Math.max(1, Math.floor(maxConsecutiveErrors))
      : DEFAULT_MAX_CONSECUTIVE_ERRORS;
  }

  dispose(): void {
    this.disposed = true;
    this.hasPendingPoll = false;
    this.pendingEnvironments.clear();
    this.watchStates.clear();
    this.clearInitialPoll();
    if (this.tickSubscription) {
      this.tickSubscription.dispose();
      this.tickSubscription = undefined;
    }
    this._onDidChangeWatchErrorCount.dispose();
  }

  private async poll(): Promise<void> {
    if (this.disposed) {
      return;
    }
    if (this.isPolling) {
      this.hasPendingPoll = true;
      return;
    }

    this.isPolling = true;
    const environmentPolls: Promise<void>[] = [];
    try {
      do {
        this.hasPendingPoll = false;
        // eslint-disable-next-line react-doctor/async-await-in-loop -- Coalesce each poll while its discovery pass is in flight.
        await this.discoverWatchedJobs(environmentPolls);
        if (this.disposed) return;
      } while (this.hasPendingPoll && !this.disposed);
    } catch (error) {
      if (!this.disposed) {
        console.warn("Failed to poll watched Jenkins jobs.", error);
      }
    } finally {
      this.isPolling = false;
    }
    // Only discovery is shared; Jenkins requests must not hold the scheduling lock.
    await Promise.all(environmentPolls);
  }

  private async discoverWatchedJobs(environmentPolls: Promise<void>[]): Promise<void> {
    const watched = await this.watchStore.listWatchedJobs();
    if (this.disposed) {
      return;
    }
    if (watched.length === 0) {
      if (this.watchStates.clear()) {
        this.synchronizeWatchErrorCount();
      }
    } else if ((await this.checkWatchedJobs(watched, environmentPolls)) && !this.disposed) {
      this.host.fullEnvironmentRefresh();
    }
  }

  private async checkWatchedJobs(
    watched: WatchedJobEntry[],
    environmentPolls: Promise<void>[]
  ): Promise<boolean> {
    const environments = await this.store.listEnvironmentsWithScope();
    if (this.disposed) {
      return false;
    }
    const environmentMap = new Map(
      environments.map((environment) => [
        `${environment.scope}:${environment.id}`,
        toJenkinsEnvironmentRef(environment)
      ])
    );

    const staleByScope = new Map<EnvironmentScope, Set<string>>();
    const watchesByEnvironment = new Map<JenkinsEnvironmentRef, WatchedJobEntry[]>();
    const storedIdsByScope = new Map<EnvironmentScope, Set<string>>();

    for (const entry of watched) {
      const environment = environmentMap.get(`${entry.scope}:${entry.environmentId}`);
      if (!environment) {
        // Hidden or suppressed environments are only out of view; poll them later, never prune.
        // eslint-disable-next-line react-doctor/async-await-in-loop -- Cache stored IDs once per scope and stop on disposal before processing more watches.
        if (await this.isEnvironmentGone(entry, storedIdsByScope)) {
          this.trackStaleEnvironment(staleByScope, entry);
        }
        if (this.disposed) {
          return false;
        }
        continue;
      }
      const entries = watchesByEnvironment.get(environment) ?? [];
      entries.push(entry);
      watchesByEnvironment.set(environment, entries);
    }

    // Environments are independent servers, so one slow Jenkins must not delay the others.
    // Jobs within an environment stay sequential to keep per-server load flat.
    for (const [environment, entries] of watchesByEnvironment) {
      environmentPolls.push(this.scheduleEnvironmentPoll(environment, entries));
    }
    this.watchStates.pruneInactive(watched);
    this.synchronizeWatchErrorCount();
    return this.removeStaleWatches(staleByScope);
  }

  private scheduleEnvironmentPoll(environment: JenkinsEnvironmentRef, entries: WatchedJobEntry[]) {
    const key = `${environment.scope}:${environment.environmentId}`;
    let poll = this.environmentPolls.get(key);
    if (poll) {
      this.pendingEnvironments.add(key);
    } else {
      poll = this.pollEnvironment(environment, entries, key).finally(() => {
        this.environmentPolls.delete(key);
        this.pendingEnvironments.delete(key);
      });
      this.environmentPolls.set(key, poll);
    }
    return poll;
  }

  private async removeStaleWatches(staleByScope: Map<EnvironmentScope, Set<string>>) {
    let didChange = false;
    for (const [scope, environmentIds] of staleByScope) {
      for (const environmentId of environmentIds) {
        if (this.disposed) {
          return false;
        }
        // eslint-disable-next-line react-doctor/async-await-in-loop -- Remove watches serially and stop pruning as soon as the poller is disposed.
        await this.watchStore.removeWatchesForEnvironment(scope, environmentId);
        if (this.disposed) {
          return false;
        }
        this.watchStates.clearEnvironment(scope, environmentId);
        this.synchronizeWatchErrorCount();
        didChange = true;
      }
    }

    return didChange;
  }

  private async pollEnvironment(
    initialEnvironment: JenkinsEnvironmentRef,
    initialEntries: WatchedJobEntry[],
    key: string
  ): Promise<void> {
    let environment = initialEnvironment;
    let entries = initialEntries;
    try {
      while (!this.disposed) {
        this.pendingEnvironments.delete(key);
        const signInRequired = await this.pollEntries(environment, entries);
        if (signInRequired || this.disposed || !this.pendingEnvironments.delete(key)) {
          return;
        }
        // Reload after completion so queued ticks use the status just persisted.
        const watched = await this.watchStore.listWatchedJobs();
        const environments = await this.store.listEnvironmentsWithScope();
        const current = environments.find(
          (candidate) =>
            candidate.scope === environment.scope && candidate.id === environment.environmentId
        );
        if (!current || this.disposed) {
          return;
        }
        environment = toJenkinsEnvironmentRef(current);
        entries = watched.filter(
          (entry) =>
            entry.scope === environment.scope && entry.environmentId === environment.environmentId
        );
      }
    } catch (error) {
      if (!this.disposed) {
        console.warn("Failed to poll watched Jenkins jobs.", error);
      }
    }
  }

  private async pollEntries(environment: JenkinsEnvironmentRef, entries: WatchedJobEntry[]) {
    const changed: WatchedJobChange[] = [];
    let signInRequired = false;
    let firstObservation = false;
    for (const entry of entries) {
      if (this.disposed) {
        return;
      }
      const cold = !this.watchStates.get(entry)?.job;
      const result = await this.checkWatchedJob(environment, entry);
      if (cold && this.watchStates.get(entry)?.job) firstObservation = true;
      if (result === "sign-in-required") {
        // Not an error: the user has not signed in yet. Skip the environment quietly
        // until a later tick finds it signed in.
        this.clearFailureCounts(entries);
        signInRequired = true;
        break;
      }
      if (result === "presentation") {
        firstObservation = true;
        continue;
      }
      if (result) {
        changed.push(result);
      }
    }
    // Watches checked before a sign-in stop may already have persisted a new status.
    if (this.disposed) return;
    if (changed.length) {
      await this.host.refreshWatchedJobs(environment, changed);
    } else if (firstObservation) {
      this.host.refreshWatchPresentation?.();
    }
    return signInRequired;
  }

  /**
   * Whether a watch's environment no longer exists at all. Stored records hidden in this
   * workspace (linked to a shared definition) still exist, and a settings declaration can be
   * missing only for a while (another branch, a hidden or suppressed entry), so declared ids are
   * never pruned here.
   */
  private async isEnvironmentGone(
    entry: WatchedJobEntry,
    storedIdsByScope: Map<EnvironmentScope, Set<string>>
  ): Promise<boolean> {
    if (isDeclaredEnvironmentId(entry.environmentId)) {
      return false;
    }
    let storedIds = storedIdsByScope.get(entry.scope);
    if (!storedIds) {
      const stored = await this.store.getStoredEnvironments(entry.scope);
      storedIds = new Set(stored.map((environment) => environment.id));
      storedIdsByScope.set(entry.scope, storedIds);
    }
    return !storedIds.has(entry.environmentId);
  }

  private trackStaleEnvironment(
    staleByScope: Map<EnvironmentScope, Set<string>>,
    entry: WatchedJobEntry
  ): void {
    const scoped = staleByScope.get(entry.scope) ?? new Set<string>();
    scoped.add(entry.environmentId);
    staleByScope.set(entry.scope, scoped);
  }

  private clearFailureCounts(entries: readonly WatchedJobEntry[]): void {
    let changed = false;
    for (const entry of entries) {
      changed = this.watchStates.resetFailureCount(entry, this.maxConsecutiveErrors) || changed;
    }
    if (changed) {
      this.synchronizeWatchErrorCount();
    }
  }

  /** Whether the watch changed, or that the environment needs sign-in before it can be polled. */
  private async checkWatchedJob(
    environment: JenkinsEnvironmentRef,
    entry: WatchedJobEntry
  ): Promise<WatchedJobChange | false | "presentation" | "sign-in-required"> {
    const previous = this.watchStates.get(entry);
    if (previous?.missing && previous.missing.skipTicks > 0) {
      previous.missing.skipTicks--;
      return false;
    }
    try {
      const job = await this.dataService.getJob(environment, entry.jobUrl);
      if (this.disposed) {
        return false;
      }
      return await this.processWatchedJob(environment, entry, job, previous);
    } catch (error) {
      if (error instanceof EnvironmentSignInRequiredError) {
        return "sign-in-required";
      }
      if (!this.handlePollingError(entry, environment, error)) return false;
      return isNotFoundError(error) ? { jobUrl: entry.jobUrl } : "presentation";
    }
  }

  private async processWatchedJob(
    environment: JenkinsEnvironmentRef,
    entry: WatchedJobEntry,
    job: JenkinsJob,
    previous: ReturnType<WatchRuntimeStateStore["get"]>
  ): Promise<WatchedJobChange | false> {
    const afterMissing = !!previous?.pendingBaseline;
    const kind = classifyJenkinsJob(job);
    const recovered = this.watchStates.resetFailureCount(entry, this.maxConsecutiveErrors);
    if (recovered) {
      this.synchronizeWatchErrorCount();
    }
    const evaluation = this.evaluator.evaluate(entry, job, afterMissing, previous?.resetCandidate);
    const notification = watchStatusNotification(environment, entry, job, evaluation.notification);
    const pendingBefore = previous?.pendingInput;
    await this.checkPendingInputs(environment, entry, job);
    if (this.disposed) {
      return false;
    }

    const update = watchStatusUpdate(entry, job.name, evaluation);
    if (update) {
      const changed = await this.watchStore.updateWatchStatus(
        entry.scope,
        entry.environmentId,
        entry.jobUrl,
        update,
        entry
      );
      if (this.disposed) return false;
      if (changed === false) {
        return this.discardStaleUpdate(entry, evaluation);
      }
    }

    if (notification) this.notifier.notify(notification);
    const state = this.watchStates.getOrCreate(entry);
    state.resetCandidate = evaluation.resetCandidate;
    if (evaluation.shouldUpdateCompletion) state.pendingBaseline = false;
    const refresh =
      update ||
      recovered ||
      pendingBefore !== state.pendingInput ||
      (state.job &&
        (state.job.kind !== kind ||
          state.job.color !== job.color ||
          state.job.buildable !== job.buildable));
    state.job = { kind, color: job.color, buildable: job.buildable };
    return refresh ? { jobUrl: entry.jobUrl, name: job.name, color: job.color } : false;
  }

  private discardStaleUpdate(
    entry: WatchedJobEntry,
    evaluation: JobStatusEvaluation
  ): WatchedJobChange | false {
    // Another window may already have advanced a Global watch. Discard
    // this event but invalidate the local row and expanded history.
    if (!this.watchStore.currentWatch(entry.scope, entry.environmentId, entry.jobUrl)) return false;
    const state = this.watchStates.getOrCreate(entry);
    state.job = undefined;
    state.resetCandidate = undefined;
    if (evaluation.shouldUpdateCompletion) state.pendingBaseline = false;
    return { jobUrl: entry.jobUrl };
  }

  private handlePollingError(
    entry: WatchedJobEntry,
    environment: JenkinsEnvironmentRef,
    error: unknown
  ): boolean {
    if (this.disposed) return false;
    const state = this.watchStates.getOrCreate(entry);
    const newlyMissing = !state.missing && isNotFoundError(error);
    const wasUnavailable = !!state.missing || state.failureCount >= this.maxConsecutiveErrors;
    state.failureCount++;
    // Jenkins may mask a permission failure as a 404. Retain the watch and its
    // preferences and retry at most every eighth shared tick without another timer.
    if (isNotFoundError(error)) {
      state.pendingBaseline = true;
      const backoff = state.missing?.backoff ?? createPollBackoff(2, 8);
      state.missing = { backoff, skipTicks: backoff.next() - 1 };
    }
    if (wasUnavailable) return newlyMissing;
    if (!state.missing && state.failureCount < this.maxConsecutiveErrors) return false;
    this.notifier.notify({
      ...watchContext(environment, entry),
      kind: "watchError",
      ...(state.missing
        ? { reason: "missing" as const }
        : { reason: "polling" as const, attempts: this.maxConsecutiveErrors })
    });
    this.synchronizeWatchErrorCount();
    return true;
  }

  private synchronizeWatchErrorCount(): void {
    const nextCount = this.watchStates.countErrors(this.maxConsecutiveErrors);

    if (nextCount === this.watchErrorCount) {
      return;
    }

    this.watchErrorCount = nextCount;
    this._onDidChangeWatchErrorCount.fire(this.watchErrorCount);
  }

  private async checkPendingInputs(
    environment: JenkinsEnvironmentRef,
    entry: WatchedJobEntry,
    job: JenkinsJob
  ): Promise<void> {
    const buildUrl = job.lastBuild?.url;
    if (!buildUrl || !job.lastBuild?.building) {
      this.watchStates.clearPendingInput(entry);
      return;
    }

    const state = this.watchStates.get(entry);
    if (state?.pendingInput && state.pendingInput.buildUrl !== buildUrl) {
      state.pendingInput = undefined;
    }

    try {
      const summary = await this.pendingInputCoordinator.getSummary(environment, buildUrl, {
        maxAgeMs: this.statusRefreshService.getRefreshIntervalMs(),
        notify: false
      });
      if (this.disposed) {
        return;
      }
      this.handlePendingInputSummary(summary, entry, environment, buildUrl, job);
    } catch {
      if (!this.disposed) console.warn("Failed to check pending inputs for a watched Jenkins job.");
    }
  }

  private handlePendingInputSummary(
    summary: PendingInputSummary,
    entry: WatchedJobEntry,
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    job: JenkinsJob
  ): void {
    if (!summary.awaitingInput || !summary.signature) {
      this.watchStates.clearPendingInput(entry);
      return;
    }
    const runtimeState = this.watchStates.getOrCreate(entry);
    const previous = runtimeState.pendingInput;
    if (previous?.buildUrl !== buildUrl || previous.signature !== summary.signature) {
      runtimeState.pendingInput = { buildUrl, signature: summary.signature };
      this.notifier.notify({
        ...watchBuildContext(environment, entry, job, "pendingInput"),
        kind: "pendingInput",
        inputCount: summary.count,
        inputMessage: summary.message
      });
    }
  }
}
