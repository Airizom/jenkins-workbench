import { copyBuildSummary } from "../../jenkins/BuildSummaryProvenance";
import type {
  JenkinsCoverageOverview,
  JenkinsModifiedCoverageFile
} from "../../jenkins/coverage/JenkinsCoverageTypes";
import type { PendingInputAction } from "../../jenkins/JenkinsDataService";
import type { JenkinsEnvironmentRef } from "../../jenkins/JenkinsEnvironmentRef";
import type { PipelineRun } from "../../jenkins/pipeline/PipelineTypes";
import {
  isJenkinsBuildPermalink,
  type JenkinsBuildDetails,
  type JenkinsTestReport
} from "../../jenkins/types";
import {
  normalizeJenkinsUrlForComparison,
  resolveBuildIdentityForEnvironment
} from "../../jenkins/urls";
import {
  nextBuildObservationOrder,
  rememberRunReceipt
} from "../../services/buildFollow/BuildFollowObservationOrder";
import type {
  FollowedBuild,
  FollowedBuildCompletion
} from "../../services/buildFollow/BuildFollowTypes";
import { areStringArraysEqual } from "../../shared/arrays";
import {
  buildResultsCompatible,
  isBuildQueueId,
  isBuildTimestamp,
  observeBuildSource,
  requestStartedAfterNotice
} from "../../shared/build/BuildCompletionEvidence";
import type {
  BuildDetailsInitialState,
  BuildDetailsStatusChange
} from "./BuildDetailsPollingController";
import {
  BuildRunConflictError,
  corroboratesPanelUrl,
  INCOMPLETE_SUMMARY_WARNING,
  incompleteSummary,
  markIncompleteSummary,
  matchesPanelSelection,
  mergeLiveTestCounts,
  mismatchedPanelRunUrl,
  type PanelRunSelection,
  type PanelRunTarget,
  requestedPanelRun,
  resolveDisplayedRun,
  resolvePanelRunTarget
} from "./BuildDetailsRunIdentity";
import type { PipelineNodeLogViewModel } from "./shared/BuildDetailsContracts";
import { pipelineLogRun } from "./shared/PipelineLogTargetResolution";

export type PipelineRestartAvailability = "unknown" | "supported" | "unsupported";

interface ProvisionalCompletion {
  urls: Set<string>;
  result?: string;
  noticeOrder: number;
  verifiedRunningQueueId?: number;
}

// A backend can return the same cached object to multiple requests. Give each panel
// response its own snapshot so a delayed callback keeps the order of its original read.
const requestOrders = new WeakMap<JenkinsBuildDetails, number>();

export function getPanelBuildRequestOrder(details: JenkinsBuildDetails): number | undefined {
  return requestOrders.get(details);
}

function verifyPanelRunUrl(
  environment: JenkinsEnvironmentRef | undefined,
  url: string | undefined,
  details: JenkinsBuildDetails
): void {
  if (!environment) return;
  const pinned = resolvePanelRunTarget(environment, url, details);
  if (pinned && !corroboratesPanelUrl(environment.url, pinned, details.url))
    throw new BuildRunConflictError();
}

export async function readPanelBuildDetails(
  read: () => Promise<JenkinsBuildDetails>,
  order = nextBuildObservationOrder()
): Promise<JenkinsBuildDetails> {
  const result = await read();
  const details = copyBuildSummary(result);
  requestOrders.set(details, order);
  return details;
}

export function resolveDisplayedFollowTarget(
  environment: JenkinsEnvironmentRef | undefined,
  panelUrl: string | undefined,
  details: JenkinsBuildDetails | undefined,
  purpose: "request" | "comparison" = "request"
): FollowedBuild | undefined {
  if (!environment || !panelUrl || !details || details.number <= 0) return undefined;
  const identity = resolveDisplayedRun(environment, panelUrl, details, purpose);
  if (!identity) return undefined;
  const requestOrder = requestOrders.get(details);
  return {
    environment,
    ...identity,
    ...(isBuildTimestamp(details.timestamp) && { timestamp: details.timestamp }),
    observedUrl: normalizeJenkinsUrlForComparison(panelUrl, environment.url),
    ...(requestOrder !== undefined && { requestOrder }),
    label: details.fullDisplayName ?? details.displayName ?? identity.label
  };
}

const managementFields = ["description", "keepLog", "displayName", "fullDisplayName"] as const;

export class BuildDetailsPanelState {
  constructor(
    private readonly onStatusRejected?: () => void,
    private readonly onLinkedRunChanged?: () => void
  ) {}

  getInspection?: () => import("./inspection/InspectionCoordinator").Preview | undefined;
  get inspectionPreview() {
    if (!this.getInspection) return undefined;
    // A rejected selection cannot supply authorized controls. Never
    // reconstruct the raw legacy collections for a coordinator-backed panel.
    return (
      this.getInspection() ?? {
        artifacts: [],
        artifactsOverflow: 0,
        changelogItems: [],
        changelogOverflow: 0
      }
    );
  }

  private environmentValue: JenkinsEnvironmentRef | undefined;
  private currentBuildUrlValue: string | undefined;
  private summaryKey: object = {};
  private managementOrders = new Map<(typeof managementFields)[number], number>();
  private collectionKey: object = {};
  // Run evidence survives reauthorization of the same selected run.
  get inspectionRun() {
    return this.collectionKey;
  }

  /** Shared by lightweight copies only. A new full summary replaces its indexes. */
  get inspectionSummary() {
    return this.summaryKey;
  }

  private readonly liveSources = new WeakMap<
    JenkinsBuildDetails,
    { previous: JenkinsBuildDetails; live: JenkinsBuildDetails }
  >();
  private currentDetailsValue: JenkinsBuildDetails | undefined;
  private actionTargetTokenValue = 1;
  // Selection identity is a constraint for actions, never fresh evidence
  // for completion tracking. Jenkins may omit it in individual responses.
  private actionRunValue?: PanelRunTarget & {
    completed: boolean;
    timestamp?: number;
    inspectionRevoked?: boolean;
  };
  private initialSelection?: PanelRunSelection;
  // Confirmation releases initialSelection. A linked log must still corroborate
  // its originating run on subsequent status reads, including panel reveal.
  private linkedRun?: PanelRunSelection;
  private incomingPipelineLink = false;

  get hasPipelineLink() {
    return this.incomingPipelineLink || !!this.linkedRun;
  }

  get linkedPipelineRun() {
    return this.linkedRun;
  }

  private retainLinkedIdentity(): void {
    const linked = this.linkedRun;
    const action = this.actionRunValue;
    if (!action || !this.hasPipelineLink) return;
    if (!linked) {
      // Workbench URIs can arrive before the host has a numbered run.
      this.linkedRun = pipelineLogRun({
        buildNumber: action.buildNumber,
        queueId: action.queueId,
        timestamp: action.timestamp,
        completion: action.completed ? { result: action.result } : undefined
      });
      if (this.linkedRun) this.onLinkedRunChanged?.();
      return;
    }
    if (action.buildNumber !== linked.buildNumber) return;
    const queueId = linked.queueId ?? (isBuildQueueId(action.queueId) ? action.queueId : undefined);
    const timestamp =
      linked.timestamp ?? (isBuildTimestamp(action.timestamp) ? action.timestamp : undefined);
    if (queueId === linked.queueId && timestamp === linked.timestamp) return;
    this.linkedRun = { ...linked, queueId, timestamp, requireQueueId: queueId !== undefined };
    this.onLinkedRunChanged?.();
  }

  private statusConflict = false;
  private lastConflictOrder = 0;

  get verificationOrder() {
    return this.lastConflictOrder;
  }
  get awaitingVerification() {
    return !!this.initialSelection || this.statusConflict;
  }

  rejectStatus(order = nextBuildObservationOrder()) {
    const displayed = this.currentDetailsValue && requestOrders.get(this.currentDetailsValue);
    if (order < Math.max(this.lastConflictOrder, displayed ?? 0)) return;
    this.lastConflictOrder = order;
    if (!this.statusConflict) this.actionTargetTokenValue++;
    this.statusConflict = true;
    this.revokeInspection();
    this.setPendingInputs([]);
    this.onStatusRejected?.();
  }

  private followTargetTokenValue = 1;
  private followTargetUrl?: string;
  private followTargetQueueId?: number;
  private runTargetValue: PanelRunTarget | undefined;
  private completionTransition?: {
    first: JenkinsBuildDetails;
    confirmation?: JenkinsBuildDetails;
  };
  private currentTestReportValue: JenkinsTestReport | undefined;
  private currentCoverageOverviewValue: JenkinsCoverageOverview | undefined;
  private currentModifiedCoverageFilesValue: JenkinsModifiedCoverageFile[] | undefined;
  private currentCoverageActionPathValue: string | undefined;
  private currentCoverageErrorValue: string | undefined;
  private currentPipelineRunValue: PipelineRun | undefined;
  private currentErrorsValue: string[] = [];
  private baseErrorsValue: string[] = [];
  private pipelineErrorValue: string | undefined;
  private linkedLogError?: string;
  private inputRevisionValue = 1;
  private currentPendingInputsValue: PendingInputAction[] = [];
  private testReportFetchedValue = false;
  private testReportLogsIncludedValue = false;
  private testResultsLoadingValue = false;
  private coverageFetchedValue = false;
  private coverageLoadingValue = false;
  private pipelineRestartAvailabilityValue: PipelineRestartAvailability = "unknown";
  private pipelineRestartEnabledValue = false;
  private pipelineRestartableStagesValue: string[] = [];
  private followLogValue = true;
  private readonly scopedCompletions = new Map<string, FollowedBuildCompletion[]>();
  private readonly notifiedRuns = new Map<string | number, Map<number, number>>();
  private readonly provisionalCompletions = new Set<ProvisionalCompletion>();
  private readonly notifiedQueueRuns = new Map<string, { result?: string; noticeOrder: number }>();
  private panelResults = new Map<string, number>();
  // At a reused URL, a running response without an ID supersedes only the notices
  // that preceded its request. A later response carrying an ID can still match that exact run.
  private readonly runningRequestOrders = new Map<
    string | number,
    Map<number | undefined, number>
  >();
  private lastObservedQueue:
    | { run: string | number; id: number; terminal: boolean; requestOrder?: number }
    | undefined;
  private currentNonceValue = "";
  private pipelineLoadingValue = false;
  private pipelineNodeLogValue: PipelineNodeLogViewModel = createEmptyPipelineNodeLog();

  get environment(): JenkinsEnvironmentRef | undefined {
    return this.environmentValue;
  }

  get currentBuildUrl(): string | undefined {
    return this.currentBuildUrlValue;
  }

  get currentDetails(): JenkinsBuildDetails | undefined {
    return this.currentDetailsValue;
  }

  // Secondary reads can establish scheduling evidence without producing
  // an ordered status observation. Use it only for presentation.
  get presentationDetails() {
    const details = this.currentDetailsValue;
    const stamp = this.actionRunValue?.timestamp;
    return details &&
      details.timestamp === undefined &&
      stamp !== undefined &&
      this.matchesActionSelection(details)
      ? { ...details, timestamp: stamp }
      : details;
  }

  get terminalRun(): PanelRunTarget | undefined {
    return this.currentDetailsValue?.building === false ? this.runTargetValue : undefined;
  }

  get pendingSelection() {
    return this.initialSelection;
  }

  get actionRun() {
    return this.actionRunValue;
  }

  /** The current action can identify a queue before the next poll does.
   * This constraint is deliberately separate from completion observations. */
  retainActionQueueId(queueId: number): void {
    if (this.actionRunValue && isBuildQueueId(queueId)) {
      this.actionRunValue.queueId ??= queueId;
      this.retainLinkedIdentity();
    }
  }

  revokeInspection(): void {
    if (this.actionRunValue) this.actionRunValue.inspectionRevoked = true;
  }

  retainActionTimestamp(stamp: number | undefined) {
    if (this.actionRunValue && isBuildTimestamp(stamp)) {
      this.actionRunValue.timestamp ??= stamp;
      this.retainLinkedIdentity();
    }
  }

  private confirmSelection(run: PanelRunTarget | undefined) {
    this.collectionKey = {};
    this.actionRunValue = run && {
      timestamp: this.currentDetailsValue?.timestamp ?? this.initialSelection?.timestamp,
      ...run,
      completed:
        this.currentDetailsValue?.building === false || !!this.initialSelection?.completion,
      queueId: run.queueId ?? this.initialSelection?.queueId,
      result: run.result ?? this.initialSelection?.completion?.result
    };
    if (run) this.initialSelection = undefined;
    this.retainLinkedIdentity();
  }

  get actionTargetToken(): number {
    return this.actionTargetTokenValue;
  }

  get runTarget(): PanelRunTarget | undefined {
    return this.runTargetValue;
  }

  get currentTestReport(): JenkinsTestReport | undefined {
    return this.currentTestReportValue;
  }

  get currentCoverageOverview(): JenkinsCoverageOverview | undefined {
    return this.currentCoverageOverviewValue;
  }

  get currentModifiedCoverageFiles(): JenkinsModifiedCoverageFile[] | undefined {
    return this.currentModifiedCoverageFilesValue;
  }

  get currentCoverageError(): string | undefined {
    return this.currentCoverageErrorValue;
  }

  get currentCoverageActionPath(): string | undefined {
    return this.currentCoverageActionPathValue;
  }

  get currentPipelineRun(): PipelineRun | undefined {
    return this.currentPipelineRunValue;
  }

  get currentErrors(): string[] {
    return this.currentErrorsValue;
  }

  get inputRevision() {
    return this.inputRevisionValue;
  }

  get currentPendingInputs(): PendingInputAction[] {
    return this.currentPendingInputsValue;
  }

  get testReportFetched(): boolean {
    return this.testReportFetchedValue;
  }

  get testReportLogsIncluded(): boolean {
    return this.testReportLogsIncludedValue;
  }

  get testResultsLoading(): boolean {
    return this.testResultsLoadingValue;
  }

  get coverageFetched(): boolean {
    return this.coverageFetchedValue;
  }

  get coverageLoading(): boolean {
    return this.coverageLoadingValue;
  }

  get pipelineRestartAvailability(): PipelineRestartAvailability {
    return this.pipelineRestartAvailabilityValue;
  }

  get pipelineRestartEnabled(): boolean {
    return !this.awaitingVerification && this.pipelineRestartEnabledValue;
  }

  get pipelineRestartableStages(): string[] {
    return this.awaitingVerification ? [] : this.pipelineRestartableStagesValue;
  }

  get followLog(): boolean {
    return this.followLogValue;
  }

  get currentNonce(): string {
    return this.currentNonceValue;
  }

  get needsStatusPolling(): boolean {
    return this.currentDetailsValue !== undefined && this.currentDetailsValue.building !== false;
  }

  get pipelineLoading(): boolean {
    return this.pipelineLoadingValue;
  }

  get pipelineNodeLog(): PipelineNodeLogViewModel {
    return this.pipelineNodeLogValue;
  }

  resetForLoad(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    nonce: string,
    selectedRun?: PanelRunSelection,
    incomingPipelineLink = false
  ): void {
    this.incomingPipelineLink = incomingPipelineLink;
    this.statusConflict = false;
    this.lastConflictOrder = 0;
    this.initialSelection = selectedRun;
    this.linkedRun =
      selectedRun?.requireQueueId || selectedRun?.requireTimestamp ? selectedRun : undefined;
    this.environmentValue = environment;
    this.currentBuildUrlValue = buildUrl;
    this.summaryKey = {};
    this.setCurrentDetails(undefined);
    this.runTargetValue = undefined;
    this.actionRunValue = undefined;
    this.completionTransition = undefined;
    this.resetTerminalData();
    this.currentPipelineRunValue = undefined;
    this.currentErrorsValue = [];
    this.linkedLogError = undefined;
    this.baseErrorsValue = [];
    this.pipelineErrorValue = undefined;
    this.currentPendingInputsValue = [];
    this.scopedCompletions.clear();
    this.notifiedRuns.clear();
    this.provisionalCompletions.clear();
    this.notifiedQueueRuns.clear();
    this.panelResults = new Map();
    this.runningRequestOrders.clear();
    this.lastObservedQueue = undefined;
    this.currentNonceValue = nonce;
    this.pipelineLoadingValue = true;
    this.pipelineNodeLogValue = createEmptyPipelineNodeLog();
  }

  applyInitialState(
    initialState: BuildDetailsInitialState,
    pipelineRun: PipelineRun | undefined,
    pipelineError: string | undefined,
    verifiedSelection?: PanelRunSelection
  ): boolean {
    if (
      (this.currentDetailsValue &&
        (!initialState.details || !requestOrders.has(initialState.details))) ||
      (initialState.details && this.hasNewerDisplayedDetails(initialState.details))
    )
      return false;
    this.completionTransition = undefined;
    this.summaryKey = {};
    if (initialState.details) this.statusConflict = false;
    this.setCurrentDetails(initialState.details);
    this.runTargetValue =
      "runTarget" in initialState
        ? initialState.runTarget
        : resolvePanelRunTarget(
            this.environmentValue,
            this.currentBuildUrlValue,
            initialState.details
          );
    if (verifiedSelection) this.initialSelection = verifiedSelection;
    this.confirmSelection(this.runTargetValue);
    if (this.runTargetValue) this.actionTargetTokenValue++;
    this.resetTerminalData();
    this.currentPipelineRunValue = pipelineRun;
    this.baseErrorsValue = initialState.errors;
    this.pipelineErrorValue = pipelineError;
    this.setPendingInputs(initialState.pendingInputs ?? []);
    this.pipelineLoadingValue = false;
    this.currentErrorsValue = composeErrors(
      this.baseErrorsValue,
      this.pipelineErrorValue,
      this.linkedLogError
    );
    return true;
  }

  hasNewerDisplayedDetails(details: JenkinsBuildDetails): boolean {
    const order = requestOrders.get(details);
    const displayed = this.currentDetailsValue && requestOrders.get(this.currentDetailsValue);
    // Conflicting reads also supersede pending status observations. They
    // cannot replace the display, but older reads cannot restore trust.
    return order !== undefined && order < Math.max(displayed ?? 0, this.lastConflictOrder);
  }

  /** A newer terminal read can corroborate an accepted transition while its workflow request settles. */
  confirmedCompletion(details: JenkinsBuildDetails): JenkinsBuildDetails | undefined {
    if (!this.hasNewerDisplayedDetails(details)) return details;
    const transition = this.completionTransition;
    return transition?.first === details ? transition.confirmation : undefined;
  }

  matchesActionSelection(live: JenkinsBuildDetails): boolean {
    const selected = this.actionRunValue;
    if (!selected) return true;
    return (
      !!this.environmentValue &&
      corroboratesPanelUrl(this.environmentValue.url, selected, live.url) &&
      (selected.timestamp === undefined ||
        live.timestamp === undefined ||
        live.timestamp === selected.timestamp) &&
      !!observeBuildSource(
        {
          buildNumber: selected.buildNumber,
          queueId: selected.queueId,
          isBuilding: selected.completed ? false : undefined,
          result: selected.result
        },
        live
      )
    );
  }

  /** A status read may be the only evidence available while hidden, or
   * while the next summary is in flight. Protect already admitted actions
   * before yielding, without publishing a lightweight response as a summary. */
  observePanelIdentity(live: JenkinsBuildDetails): void {
    if (!this.matchesActionSelection(live)) {
      if (
        this.actionRunValue?.buildNumber === live.number ||
        (this.environmentValue &&
          mismatchedPanelRunUrl(this.environmentValue, this.currentBuildUrlValue, live.number))
      ) {
        this.rejectStatus(requestOrders.get(live));
        return;
      }
      this.revokeInspection();
      return;
    }
    if (live.queueId !== undefined) this.retainActionQueueId(live.queueId);
    this.retainActionTimestamp(live.timestamp);
  }

  private conflictsWithLiveRun(
    previous: JenkinsBuildDetails,
    live: JenkinsBuildDetails,
    run: PanelRunTarget,
    observed: PanelRunTarget,
    completionFallback: boolean
  ) {
    return (
      (observed.queueId !== undefined &&
        run.queueId !== undefined &&
        observed.queueId !== run.queueId) ||
      (previous.timestamp !== undefined &&
        live.timestamp !== undefined &&
        live.timestamp !== previous.timestamp) ||
      (!completionFallback && live.building === undefined && observed.queueId !== run.queueId) ||
      (!completionFallback &&
        live.building !== undefined &&
        (live.building === false) !== (previous.building === false)) ||
      (previous.building === false && !buildResultsCompatible(previous.result, live.result))
    );
  }

  /** Reuse static fields only while both observations describe the same run and phase. */
  mergeLiveDetails(
    live: JenkinsBuildDetails,
    completionFallback = false
  ): JenkinsBuildDetails | undefined {
    const previous = this.currentDetailsValue;
    const run = this.runTargetValue;
    const observed = resolvePanelRunTarget(this.environmentValue, this.currentBuildUrlValue, live);
    if (this.statusConflict || !this.matchesActionSelection(live)) return undefined;
    if (
      !previous ||
      !run ||
      !observed ||
      observed.buildUrl !== run.buildUrl ||
      observed.buildNumber !== run.buildNumber ||
      !this.environmentValue ||
      !corroboratesPanelUrl(this.environmentValue.url, run, live.url) ||
      !corroboratesPanelUrl(this.environmentValue.url, run, previous.url) ||
      this.conflictsWithLiveRun(previous, live, run, observed, completionFallback)
    )
      return undefined;

    // Never inherit a queue ID, result or running flag as fresh evidence.
    const merged: JenkinsBuildDetails = {
      ...previous,
      ...live,
      queueId: live.queueId,
      result: live.result,
      building: live.building
    };
    merged.actions = mergeLiveTestCounts(previous.actions, live.actions);
    this.liveSources.set(merged, { previous, live });
    if (merged.timestamp === undefined && previous.timestamp !== undefined)
      merged.timestamp = previous.timestamp;
    if (!completionFallback && incompleteSummary(previous)) markIncompleteSummary(merged);
    const order = requestOrders.get(live);
    if (order !== undefined) requestOrders.set(merged, order);
    return merged;
  }

  // A slower management refresh may be overtaken by any number of live
  // observations, including reduced projections. Inherited fields don't
  // count as new evidence. Keep the live order and expire staged copies.
  adoptManagementFields(details: JenkinsBuildDetails) {
    const current = this.currentDetailsValue;
    const order = requestOrders.get(details);
    const displayed = current && requestOrders.get(current);
    if (
      !current ||
      !order ||
      !displayed ||
      order >= displayed ||
      this.awaitingVerification ||
      this.actionRunValue?.inspectionRevoked ||
      !this.matchesActionSelection(details) ||
      (details.building !== undefined && details.building !== current.building)
    )
      return false;
    const updated = { ...current };
    let changed = false;
    for (const key of managementFields) {
      if (details[key] === undefined || order <= (this.managementOrders.get(key) ?? 0)) continue;
      this.managementOrders.set(key, order);
      Object.assign(updated, { [key]: details[key] });
      changed ||= current[key] !== details[key];
    }
    if (!changed) return false;
    if (incompleteSummary(current)) markIncompleteSummary(updated);
    requestOrders.set(updated, displayed);
    this.currentDetailsValue = updated;
    return true;
  }

  private trackManagementFields(details: JenkinsBuildDetails, raw: JenkinsBuildDetails) {
    const order = requestOrders.get(details);
    if (order) {
      for (const key of managementFields) {
        if (raw[key] !== undefined) this.managementOrders.set(key, order);
      }
    }
  }

  private retainArtifacts(
    details: JenkinsBuildDetails,
    previous: JenkinsBuildDetails | undefined,
    source: JenkinsBuildDetails | undefined
  ) {
    // A lightweight read can wait behind console and inputs. Borrow the
    // newest artifact snapshot from the same run at commit time.
    if (previous && source) {
      if (previous.artifacts !== details.artifacts) {
        details.artifacts = previous.artifacts;
        details.artifactsTruncated = previous.artifactsTruncated;
      }
    } else {
      this.summaryKey = {};
      if (
        details.artifacts === undefined &&
        previous?.artifacts &&
        incompleteSummary(details) &&
        this.actionRunValue &&
        this.matchesActionSelection(details)
      ) {
        details.artifacts = previous.artifacts;
        details.artifactsTruncated = previous.artifactsTruncated ?? details.artifactsTruncated;
      }
    }
  }

  private selectionReplaced(details: JenkinsBuildDetails) {
    const selected = this.actionRunValue;
    const replaced =
      (selected?.timestamp !== undefined &&
        details.timestamp !== undefined &&
        selected.timestamp !== details.timestamp) ||
      (isBuildQueueId(selected?.queueId) &&
        isBuildQueueId(details.queueId) &&
        selected?.queueId !== details.queueId);
    return replaced;
  }

  private superseded(details: JenkinsBuildDetails, source: JenkinsBuildDetails | undefined) {
    return (
      (this.statusConflict &&
        this.environmentValue &&
        mismatchedPanelRunUrl(this.environmentValue, this.currentBuildUrlValue, details.number)) ||
      this.hasNewerDisplayedDetails(details) ||
      (source && (source !== this.currentDetailsValue || this.statusConflict))
    );
  }

  updateDetails(details: JenkinsBuildDetails): BuildDetailsStatusChange {
    const observation = this.liveSources.get(details);
    const source = observation?.previous;
    this.liveSources.delete(details);
    // A poll may have copied the old summary before a concurrent refresh
    // committed a new one. Retry against the new snapshot instead of
    // restoring any of the borrowed fields or reauthorizing revoked IDs.
    if (this.superseded(details, source)) {
      return {
        superseded: true,
        building: this.currentDetailsValue?.building,
        firstTerminal: false,
        completedNow: false
      };
    }
    const raw = observation?.live ?? details;
    this.trackManagementFields(details, raw);
    // A fresh compatible summary can restore the panel after a conflict.
    // Rotate the selection so no previously revoked transfer becomes valid.
    if (this.actionRunValue?.inspectionRevoked && !source && this.matchesActionSelection(details)) {
      this.actionRunValue = { ...this.actionRunValue, inspectionRevoked: false };
      this.actionTargetTokenValue++;
    }
    this.statusConflict = false;
    const previous = this.currentDetailsValue;
    this.retainArtifacts(details, previous, source);
    const prior = this.runTargetValue;
    const priorTerminal = this.terminalRun;
    const replaced = this.selectionReplaced(details);
    if (replaced) this.lastObservedQueue = undefined;
    const lastBuilding =
      !replaced && previous && this.sameDisplayedRun(previous, details)
        ? previous.building
        : undefined;
    this.applyDisplayedDetails(details, lastBuilding);
    const targetChanged = this.updateRunTarget(previous, prior, priorTerminal, replaced);
    const terminal = this.terminalRun;
    const firstTerminal =
      details.building === false && (lastBuilding !== false || terminal !== priorTerminal);
    const completedNow = lastBuilding === true && details.building === false;
    this.updateCompletionTransition(details, terminal, priorTerminal, completedNow);
    return {
      building: this.currentDetailsValue?.building,
      firstTerminal,
      completedNow,
      targetChanged
    };
  }

  private applyDisplayedDetails(
    details: JenkinsBuildDetails,
    lastBuilding: boolean | undefined
  ): void {
    // Keep the last confirmed status in the presentation. Callers still pass the raw
    // response to the tracker, so a partial read supplies no new running evidence.
    if (typeof details.building !== "boolean" && typeof lastBuilding === "boolean") {
      const displayed = { ...details, building: lastBuilding };
      if (incompleteSummary(details)) markIncompleteSummary(displayed);
      const order = requestOrders.get(details);
      if (order !== undefined) requestOrders.set(displayed, order);
      this.setCurrentDetails(displayed);
    } else {
      this.setCurrentDetails(details);
    }
  }

  private compatibleCompletion(observed: PanelRunTarget | undefined) {
    const selected = this.actionRunValue;
    return (
      !selected?.completed ||
      (this.currentDetailsValue?.building !== true &&
        buildResultsCompatible(selected.result, observed?.result))
    );
  }

  private updateRunTarget(
    previous: JenkinsBuildDetails | undefined,
    prior: PanelRunTarget | undefined,
    priorTerminal: PanelRunTarget | undefined,
    replaced: boolean
  ): boolean {
    const observed = resolvePanelRunTarget(
      this.environmentValue,
      this.currentBuildUrlValue,
      this.currentDetailsValue
    );
    const sameRun =
      !replaced &&
      this.compatibleCompletion(observed) &&
      observed &&
      prior &&
      observed.buildUrl === prior.buildUrl &&
      observed.buildNumber === prior.buildNumber &&
      (observed.queueId === undefined || observed.queueId === prior.queueId) &&
      buildResultsCompatible(prior.result, observed.result);
    const samePhase =
      (previous?.building === false) === (this.currentDetailsValue?.building === false);
    if (sameRun && samePhase) prior.result ??= observed.result;
    else this.runTargetValue = observed;
    const targetChanged = prior !== this.runTargetValue;
    this.updateActionRun(observed, targetChanged, replaced);
    const terminal = this.terminalRun;
    this.resetReplacedRun(prior, priorTerminal, terminal, targetChanged, !!sameRun);
    return targetChanged;
  }

  private resetReplacedRun(
    prior: PanelRunTarget | undefined,
    priorTerminal: PanelRunTarget | undefined,
    terminal: PanelRunTarget | undefined,
    targetChanged: boolean,
    sameRun: boolean
  ) {
    if (priorTerminal && terminal !== priorTerminal) this.resetTerminalData();
    if (prior && targetChanged && (!sameRun || priorTerminal)) {
      this.currentPipelineRunValue = undefined;
      this.pipelineLoadingValue = false;
      this.pipelineErrorValue = undefined;
      this.currentErrorsValue = composeErrors(
        this.baseErrorsValue,
        this.pipelineErrorValue,
        this.linkedLogError
      );
    }
  }

  private updateActionRun(
    observed: PanelRunTarget | undefined,
    targetChanged: boolean,
    replaced: boolean
  ): void {
    // Polling can corroborate a selected queue ID for the first time. That
    // changes tracker evidence without replacing the run under an open prompt.
    const actionRun = this.actionRunValue;
    const sameActionRun =
      !replaced &&
      observed &&
      actionRun &&
      observed.buildUrl === actionRun.buildUrl &&
      observed.buildNumber === actionRun.buildNumber &&
      (observed.queueId === undefined ||
        actionRun.queueId === undefined ||
        observed.queueId === actionRun.queueId) &&
      this.compatibleCompletion(observed);
    if (sameActionRun) {
      actionRun.timestamp ??= this.currentDetailsValue?.timestamp;
      actionRun.queueId ??= observed.queueId;
      // Running results are provisional, including UNSTABLE during a Pipeline.
      actionRun.result = observed.result ?? (actionRun.completed ? actionRun.result : undefined);
      actionRun.completed ||= this.currentDetailsValue?.building === false;
      this.retainLinkedIdentity();
    } else if (targetChanged || actionRun) {
      this.setPendingInputs([]);
      this.actionTargetTokenValue++;
      this.confirmSelection(observed);
    }
  }

  private updateCompletionTransition(
    details: JenkinsBuildDetails,
    terminal: PanelRunTarget | undefined,
    priorTerminal: PanelRunTarget | undefined,
    completedNow: boolean
  ): void {
    if (terminal !== priorTerminal) this.completionTransition = undefined;
    if (completedNow && terminal && isBuildQueueId(details.queueId))
      this.completionTransition = { first: details };
    const transition = this.completionTransition;
    if (transition) {
      transition.confirmation =
        details.building === false && details.queueId === transition.first.queueId
          ? details
          : undefined;
    }
  }

  private resetTerminalData(): void {
    this.currentTestReportValue = undefined;
    this.testReportFetchedValue = false;
    this.testReportLogsIncludedValue = false;
    this.testResultsLoadingValue = false;
    this.resetCoverage();
    this.pipelineRestartAvailabilityValue = "unknown";
    this.pipelineRestartEnabledValue = false;
    this.pipelineRestartableStagesValue = [];
  }

  private sameDisplayedRun(previous: JenkinsBuildDetails, current: JenkinsBuildDetails): boolean {
    if (!Number.isSafeInteger(current.number) || previous.number !== current.number) return false;
    const previousKey = this.completionKey(previous);
    const priorId = positiveQueueId(previous.queueId) ?? this.knownQueueId(previousKey);
    if (priorId !== undefined && isBuildQueueId(current.queueId))
      return priorId === current.queueId;
    return previousKey === this.completionKey(current);
  }

  private verifyLinkedRun(linked: PanelRunSelection, details: JenkinsBuildDetails): void {
    // Linked log batches bypass summary publication. Check the link AND
    // any stronger identity acquired since it was opened.
    const queueId = this.actionRunValue?.queueId;
    if (
      !matchesPanelSelection(linked, details) ||
      !this.matchesActionSelection(details) ||
      (isBuildQueueId(queueId) && queueId !== details.queueId)
    )
      throw new BuildRunConflictError();
    this.retainActionTimestamp(details.timestamp);
    if (isBuildQueueId(details.queueId)) this.retainActionQueueId(details.queueId);
  }

  /** Only a running response requested after a notice can disprove that run's completion. */
  async readBuildDetails(
    read: () => Promise<JenkinsBuildDetails>,
    origin?: JenkinsBuildDetails
  ): Promise<JenkinsBuildDetails> {
    const nonce = this.currentNonceValue;
    const environment = this.environmentValue;
    const url = this.currentBuildUrlValue;
    const selection = this.initialSelection;
    const linked = selection ? undefined : this.linkedRun;
    // A numbered hydration belongs to the observation that selected the
    // run. It must not advance a permalink past a later selection.
    const requestOrder = (origin && requestOrders.get(origin)) ?? nextBuildObservationOrder();
    let details: JenkinsBuildDetails;
    try {
      details = await readPanelBuildDetails(read, requestOrder);
      if (linked && nonce === this.currentNonceValue) {
        this.verifyLinkedRun(linked, details);
      }
      verifyPanelRunUrl(environment, url, details);
    } catch (error) {
      // Both a contradictory URL and failed live/summary reconciliation
      // share the same ordering as successful status reads.
      if ((error instanceof BuildRunConflictError || linked) && nonce === this.currentNonceValue)
        this.rejectStatus(requestOrder);
      throw error;
    }
    if (selection && !matchesPanelSelection(selection, details)) {
      throw new Error(
        "Jenkins could not confirm the selected build. Refresh the job and reopen it."
      );
    }
    if (
      !details.building ||
      this.currentNonceValue !== nonce ||
      this.hasNewerDisplayedDetails(details)
    )
      return details;
    const run = resolveDisplayedFollowTarget(environment, url, details, "comparison");
    if (!run) return details;
    this.recordRunningRequest(run.buildUrl, details, requestOrder);
    return details;
  }

  private recordRunningRequest(
    buildUrl: string,
    details: JenkinsBuildDetails,
    requestOrder: number
  ) {
    const id = positiveQueueId(details.queueId);
    let orders = this.runningRequestOrders.get(buildUrl);
    if (!orders) {
      orders = new Map();
      this.runningRequestOrders.set(buildUrl, orders);
    }
    orders.set(id, Math.max(orders.get(id) ?? 0, requestOrder));
  }

  private setCurrentDetails(details: JenkinsBuildDetails | undefined): void {
    this.currentDetailsValue = details;
    if (details) this.rememberDisplayedQueue(details);
    const target = details?.building
      ? resolveDisplayedFollowTarget(this.environmentValue, this.currentBuildUrlValue, details)
      : undefined;
    const queueId = target && positiveQueueId(this.currentDetailsValue?.queueId);
    if (target?.buildUrl !== this.followTargetUrl || queueId !== this.followTargetQueueId) {
      this.followTargetUrl = target?.buildUrl;
      this.followTargetQueueId = queueId;
      this.followTargetTokenValue++;
    }
  }

  get followTargetToken(): number {
    return this.followTargetTokenValue;
  }

  private rememberDisplayedQueue(details: JenkinsBuildDetails): void {
    const id = positiveQueueId(details.queueId);
    const run = this.completionKey(details);
    const prior = this.lastObservedQueue;
    if (id !== undefined) {
      const sameQueue = prior?.run === run && prior.id === id;
      this.lastObservedQueue = {
        run,
        id,
        terminal:
          details.building === false ||
          (details.building === undefined && sameQueue && prior.terminal),
        requestOrder: requestOrders.get(details)
      };
      this.hasCompletionNotice(details);
      return;
    }
    if (prior?.run === run) this.inheritDisplayedQueue(details, run, prior);
  }

  private inheritDisplayedQueue(
    details: JenkinsBuildDetails,
    run: string | number,
    prior: { terminal: boolean }
  ): void {
    if (details.building === false) prior.terminal = true;
    if (details.building !== true) return;
    // A completed Jenkins run cannot start running again. This URL now needs fresh queue evidence.
    if (prior.terminal) {
      this.lastObservedQueue = undefined;
      return;
    }
    const known = this.knownQueueId(run);
    if (known !== undefined) {
      this.currentDetailsValue = { ...details, queueId: known };
      if (incompleteSummary(details)) markIncompleteSummary(this.currentDetailsValue);
      const order = requestOrders.get(details);
      if (order !== undefined) requestOrders.set(this.currentDetailsValue, order);
    }
  }

  setTestReport(
    testReport: JenkinsTestReport | undefined,
    options?: { logsIncluded?: boolean }
  ): void {
    this.currentTestReportValue = testReport;
    this.testReportFetchedValue = true;
    this.testReportLogsIncludedValue = Boolean(options?.logsIncluded);
  }

  markTestReportFetchAttempted(): void {
    this.testReportFetchedValue = true;
  }

  setTestResultsLoading(value: boolean): boolean {
    if (this.testResultsLoadingValue === value) {
      return false;
    }
    this.testResultsLoadingValue = value;
    return true;
  }

  setCoverage(
    overview: JenkinsCoverageOverview | undefined,
    modifiedFiles: JenkinsModifiedCoverageFile[] | undefined
  ): void {
    this.currentCoverageOverviewValue = overview;
    this.currentModifiedCoverageFilesValue = modifiedFiles;
    this.currentCoverageErrorValue = undefined;
    this.coverageFetchedValue = true;
  }

  setCoverageActionPath(actionPath: string | undefined): boolean {
    const normalized = actionPath?.trim() || undefined;
    if (this.currentCoverageActionPathValue === normalized) {
      return false;
    }
    this.currentCoverageActionPathValue = normalized;
    return true;
  }

  setCoverageError(error: string): void {
    this.currentCoverageOverviewValue = undefined;
    this.currentModifiedCoverageFilesValue = undefined;
    this.currentCoverageErrorValue = error;
    this.coverageFetchedValue = true;
  }

  resetCoverage(): void {
    this.currentCoverageOverviewValue = undefined;
    this.currentModifiedCoverageFilesValue = undefined;
    this.currentCoverageActionPathValue = undefined;
    this.currentCoverageErrorValue = undefined;
    this.coverageFetchedValue = false;
    this.coverageLoadingValue = false;
  }

  setCoverageLoading(value: boolean): boolean {
    if (this.coverageLoadingValue === value) {
      return false;
    }
    this.coverageLoadingValue = value;
    return true;
  }

  setPipelineRun(pipelineRun: PipelineRun | undefined): void {
    this.currentPipelineRunValue = pipelineRun;
    this.pipelineErrorValue = undefined;
    this.pipelineLoadingValue = false;
  }

  setLinkedLogError(error?: string): string[] | undefined {
    if (this.linkedLogError === error) return undefined;
    this.linkedLogError = error;
    return this.updateErrors();
  }

  setPipelineError(pipelineError: string | undefined): void {
    if (this.linkedRun && pipelineError) this.currentPipelineRunValue = undefined;
    this.pipelineErrorValue = pipelineError;
    this.pipelineLoadingValue = false;
  }

  setSummaryIncomplete(incomplete: boolean): void {
    this.removeBaseErrors((message) => message === INCOMPLETE_SUMMARY_WARNING);
    if (incomplete) this.baseErrorsValue.push(INCOMPLETE_SUMMARY_WARNING);
  }

  setConsoleReadError(error: string | undefined): void {
    this.removeBaseErrors((message) => message.startsWith("Console output: "));
    if (error) this.baseErrorsValue.push(`Console output: ${error}`);
  }

  setBaseErrors(errors: string[]): void {
    this.baseErrorsValue = errors;
  }

  removeBaseErrors(predicate: (error: string) => boolean): void {
    this.baseErrorsValue = this.baseErrorsValue.filter((error) => !predicate(error));
  }

  setPipelineLoading(value: boolean): boolean {
    if (this.pipelineLoadingValue === value) {
      return false;
    }
    this.pipelineLoadingValue = value;
    return true;
  }

  setPipelineNodeLog(log: PipelineNodeLogViewModel): void {
    this.pipelineNodeLogValue = log;
  }

  clearPipelineNodeLog(): void {
    this.pipelineNodeLogValue = createEmptyPipelineNodeLog();
  }

  setPendingInputs(pendingInputs: PendingInputAction[]): void {
    const next = this.awaitingVerification ? [] : pendingInputs;
    // A Pipeline may reuse an ID for a new approval in the same run. Only the
    // revision travels to the webview, never the raw action or parameter values.
    if (JSON.stringify(next) !== JSON.stringify(this.currentPendingInputsValue))
      this.inputRevisionValue++;
    this.currentPendingInputsValue = next;
  }

  setPipelineRestartInfo(
    restartEnabled: boolean,
    restartableStages: string[],
    availability: PipelineRestartAvailability
  ): boolean {
    const normalizedStages = [...new Set(restartableStages.filter((stage) => stage.trim()))];
    const availabilityChanged = this.pipelineRestartAvailabilityValue !== availability;
    const restartEnabledChanged = this.pipelineRestartEnabledValue !== restartEnabled;
    const stagesChanged = !areStringArraysEqual(
      normalizedStages,
      this.pipelineRestartableStagesValue
    );
    if (!availabilityChanged && !restartEnabledChanged && !stagesChanged) {
      return false;
    }
    this.pipelineRestartAvailabilityValue = availability;
    this.pipelineRestartEnabledValue = restartEnabled;
    this.pipelineRestartableStagesValue = normalizedStages;
    return true;
  }

  setFollowLog(value: boolean): void {
    this.followLogValue = value;
  }

  /** A permalink can start displaying this run after the tracker has already notified. */
  recordFollowedBuildCompletion(
    build: FollowedBuildCompletion,
    verifiedRunningQueueId?: number
  ): void {
    const environment = this.environmentValue;
    if (
      !environment ||
      environment.scope !== build.environment.scope ||
      environment.environmentId !== build.environment.environmentId ||
      normalizeJenkinsUrlForComparison(environment.url) !==
        normalizeJenkinsUrlForComparison(build.environment.url)
    ) {
      return;
    }
    const queueId = positiveQueueId(build.queueId);
    const noticeOrder = build.noticeOrder ?? nextBuildObservationOrder();
    if (!build.scopedToRun && queueId !== undefined)
      this.rememberDisplayedQueueResult(environment, build, queueId, noticeOrder);
    const urls = this.completionUrls(environment, build);
    if (build.scopedToRun) {
      // Keep receipts scoped to verified endpoints when queue IDs may be reused. A later panel
      // load may encounter an unrelated job with the same queue ID.
      for (const url of urls)
        rememberRunReceipt(this.scopedCompletions, url, { ...build, noticeOrder });
      return;
    }
    if (queueId === undefined) {
      if (urls.size > 0)
        this.provisionalCompletions.add({
          urls,
          result: build.result,
          noticeOrder,
          verifiedRunningQueueId
        });
      return;
    }
    for (const url of urls) {
      this.recordNotice(url, build.buildNumber, queueId, build.result, noticeOrder);
      this.matchProvisionalCompletion(url, build.result, build.buildNumber, queueId);
    }
  }

  private completionUrls(environment: JenkinsEnvironmentRef, build: FollowedBuildCompletion) {
    // An unresolved panel can only match the event after details load. Its URLs remain distinct
    // until this load ends; a recognized target admits only completions for its own job or run.
    const urls = new Set<string>();
    for (const url of [build.buildUrl, ...(build.aliases ?? [])]) {
      const requested = requestedPanelRun(
        environment.url,
        this.currentBuildUrlValue,
        build.buildNumber,
        "comparison",
        url
      );
      const completed = resolveBuildIdentityForEnvironment(
        environment.url,
        url,
        "comparison",
        build,
        "configured"
      );
      if (completed && (!requested || requested.buildUrl === completed.buildUrl))
        urls.add(completed.buildUrl);
    }
    return urls;
  }

  private rememberDisplayedQueueResult(
    environment: JenkinsEnvironmentRef,
    build: FollowedBuildCompletion,
    queueId: number,
    noticeOrder: number
  ): void {
    const details = this.currentDetailsValue;
    const selector =
      this.currentBuildUrlValue &&
      normalizeJenkinsUrlForComparison(this.currentBuildUrlValue, environment.url)
        .split("/")
        .at(-2);
    if (
      !details ||
      (selector && isJenkinsBuildPermalink(selector)) ||
      (details.number === build.buildNumber &&
        (details.queueId === undefined || details.queueId === build.queueId))
    ) {
      this.rememberQueueResult(queueId, build.buildNumber, build.result, noticeOrder);
    }
  }

  getRunningFollowTarget(): FollowedBuild | undefined {
    const details = this.currentDetailsValue;
    if (!details?.building || this.hasCompletionNotice(details)) {
      return undefined;
    }
    const target = resolveDisplayedFollowTarget(
      this.environmentValue,
      this.currentBuildUrlValue,
      details
    );
    const id = positiveQueueId(details.queueId);
    if (!target || id === undefined) return target;
    // This may be a newer display snapshot that inherited an ID from an older response.
    // Cached actions can cite only the request that actually supplied that ID.
    if (this.lastObservedQueue?.requestOrder !== undefined)
      target.requestOrder = this.lastObservedQueue.requestOrder;
    else delete target.requestOrder;
    return { ...target, queueId: id };
  }

  private completionKey(details: JenkinsBuildDetails): string | number {
    const run = resolveDisplayedFollowTarget(
      this.environmentValue,
      this.currentBuildUrlValue,
      details,
      "comparison"
    );
    return run?.buildUrl ?? details.number;
  }

  private knownQueueId(key: string | number): number | undefined {
    if (this.lastObservedQueue?.run !== key) return undefined;
    const id = this.lastObservedQueue.id;
    const cutoff = this.runningRequestOrders.get(key)?.get(undefined);
    if (cutoff !== undefined) {
      const confirmed = this.notifiedRuns.get(key)?.get(id);
      if (confirmed !== undefined && confirmed <= cutoff) return undefined;
      if (typeof key === "string") {
        for (const notice of this.provisionalCompletions) {
          if (
            notice.noticeOrder <= cutoff &&
            notice.urls.has(key) &&
            !this.runningAfterNotice(key, id, notice)
          )
            return undefined;
        }
      }
    }
    return id;
  }

  private runningAfterNotice(key: string, id: number, notice: ProvisionalCompletion): boolean {
    return (
      id === notice.verifiedRunningQueueId ||
      requestStartedAfterNotice(this.runningRequestOrders.get(key)?.get(id), notice.noticeOrder)
    );
  }

  private rememberQueueResult(
    queueId: number,
    buildNumber: number,
    result: string | undefined,
    noticeOrder: number
  ): void {
    const key = `${queueId}:${buildNumber}`;
    const prior = this.notifiedQueueRuns.get(key);
    this.notifiedQueueRuns.set(key, {
      result: prior?.result ?? result,
      noticeOrder: Math.min(prior?.noticeOrder ?? noticeOrder, noticeOrder)
    });
  }

  private recordNotice(
    key: string | number,
    buildNumber: number,
    queueId: number,
    result: string | undefined,
    noticeOrder: number
  ): void {
    let ids = this.notifiedRuns.get(key);
    if (!ids) {
      ids = new Map();
      this.notifiedRuns.set(key, ids);
    }
    ids.set(queueId, Math.min(ids.get(queueId) ?? noticeOrder, noticeOrder));
    this.rememberQueueResult(queueId, buildNumber, result, noticeOrder);
  }

  private matchProvisionalCompletion(
    key: string | number,
    result: string | undefined,
    buildNumber: number,
    queueId: number | undefined,
    displayedId = queueId
  ): boolean {
    if (typeof key !== "string" || (queueId !== undefined && result === undefined)) return false;
    const cutoff = this.runningRequestOrders.get(key)?.get(undefined) ?? 0;
    // A provisional URL-only result needs the same outcome to corroborate a later identity.
    for (const notice of this.provisionalCompletions) {
      if (!notice.urls.has(key) || notice.result !== result || notice.noticeOrder <= cutoff)
        continue;
      if (displayedId !== undefined && this.runningAfterNotice(key, displayedId, notice)) continue;
      if (queueId !== undefined) this.confirmProvisionalCompletion(notice, buildNumber, queueId);
      return true;
    }
    return false;
  }

  private confirmProvisionalCompletion(
    notice: ProvisionalCompletion,
    buildNumber: number,
    queueId: number
  ): void {
    this.provisionalCompletions.delete(notice);
    for (const url of notice.urls)
      this.recordNotice(url, buildNumber, queueId, notice.result, notice.noticeOrder);
  }

  hasCompletionNotice(details: JenkinsBuildDetails): boolean {
    if (
      !this.scopedCompletions.size &&
      !this.notifiedRuns.size &&
      !this.notifiedQueueRuns.size &&
      !this.provisionalCompletions.size
    )
      return false;
    const key = this.completionKey(details);
    const reportedId = positiveQueueId(details.queueId);
    const id = reportedId ?? this.knownQueueId(key);
    const cutoff = this.runningRequestOrders.get(key)?.get(undefined) ?? 0;
    const receipts = typeof key === "string" ? this.scopedCompletions.get(key) : undefined;
    if (
      receipts?.some(
        (restored) =>
          (!restored.timestamp || !details.timestamp || restored.timestamp === details.timestamp) &&
          (!restored.queueId || !id || restored.queueId === id) &&
          ((id && id === restored.queueId) || (restored.noticeOrder ?? 0) > cutoff) &&
          buildResultsCompatible(restored.result, details.result)
      )
    )
      return true;
    if (this.hasQueueCompletionNotice(details, key, reportedId, id, cutoff)) return true;
    if (details.building === false) {
      return this.matchProvisionalCompletion(key, details.result, details.number, reportedId, id);
    }
    // Without a queue ID the header still uses its exact numbered URL to hide a stale button.
    if (id === undefined && typeof key === "string") {
      return this.hasProvisionalNotice(key, cutoff);
    }
    return false;
  }

  private hasProvisionalNotice(key: string, cutoff: number) {
    for (const notice of this.provisionalCompletions) {
      if (notice.urls.has(key) && notice.noticeOrder > cutoff) return true;
    }
    return false;
  }

  private hasQueueCompletionNotice(
    details: JenkinsBuildDetails,
    key: string | number,
    reportedId: number | undefined,
    id: number | undefined,
    cutoff: number
  ): boolean {
    const ids = this.notifiedRuns.get(key);
    // Only the response's own queue ID can establish its identity across different outcomes.
    const matchesOutcome = (queueId: number) => {
      const priorResult = this.notifiedQueueRuns.get(`${queueId}:${details.number}`)?.result;
      return (
        reportedId !== undefined ||
        details.building !== false ||
        buildResultsCompatible(priorResult, details.result)
      );
    };
    if (id === undefined && ids) {
      for (const [queueId, noticeOrder] of ids) {
        if (noticeOrder > cutoff && matchesOutcome(queueId)) return true;
      }
    }
    const known =
      id === undefined ? undefined : this.notifiedQueueRuns.get(`${id}:${details.number}`);
    if (id !== undefined && known && matchesOutcome(id)) {
      // Keep the corroborated pair for a later refresh that omits either piece of evidence.
      this.recordNotice(
        key,
        details.number,
        id,
        reportedId !== undefined && details.building === false ? details.result : undefined,
        known.noticeOrder
      );
      return true;
    }
    return false;
  }

  /** Capture this load's receipts before asynchronous arbitration. Only showing a message writes one. */
  completionPresentation(details: JenkinsBuildDetails): {
    previouslyDelivered: boolean;
    presentOnce(
      show: () => Promise<void>
    ): { shown: Promise<void>; noticeOrder: number } | undefined;
  } {
    const loadReceipts = this.panelResults;
    const delivered = this.hasCompletionNotice(details);
    const key = this.completionKey(details);
    const queueId = positiveQueueId(details.queueId);
    // A terminal response without a queue ID may belong to an older run at this URL.
    // Deduplicate the panel message without marking the displayed queue ID as finished.
    const panelResult = JSON.stringify([
      key,
      queueId,
      queueId ?? this.knownQueueId(key),
      details.result
    ]);
    const cutoff = this.runningRequestOrders.get(key)?.get(undefined) ?? 0;
    const wasPresented = () => (loadReceipts.get(panelResult) ?? 0) > cutoff;
    return {
      previouslyDelivered: delivered || wasPresented(),
      presentOnce(show) {
        if (delivered || wasPresented()) return undefined;
        const shown = show();
        const noticeOrder = nextBuildObservationOrder();
        loadReceipts.set(panelResult, noticeOrder);
        return { shown, noticeOrder };
      }
    };
  }

  updateErrors(): string[] | undefined {
    const nextErrors = composeErrors(
      this.baseErrorsValue,
      this.pipelineErrorValue,
      this.linkedLogError
    );
    if (!areStringArraysEqual(nextErrors, this.currentErrorsValue)) {
      this.currentErrorsValue = nextErrors;
      return nextErrors;
    }
    return undefined;
  }
}

function positiveQueueId(id: number | undefined): number | undefined {
  return isBuildQueueId(id) ? id : undefined;
}

function composeErrors(baseErrors: string[], ...errors: (string | undefined)[]): string[] {
  const nextErrors = [...baseErrors];
  for (const error of errors) {
    if (error && !nextErrors.includes(error)) nextErrors.push(error);
  }
  return nextErrors;
}

function createEmptyPipelineNodeLog(): PipelineNodeLogViewModel {
  return {
    text: "",
    truncated: false,
    loading: false
  };
}
