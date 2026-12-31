import { resolveBuildResultClass } from "../formatters/BuildStatusFormatters";

import {
  isRunningJobColor,
  resolveWatchStatusFromJobColor
} from "../formatters/JobColorFormatters";
import type { JenkinsJob } from "../jenkins/types";
import { isBuildQueueId, isBuildTimestamp } from "../shared/build/BuildCompletionEvidence";
import type { WatchedJobEntry, WatchStatusKind } from "../storage/JenkinsWatchStore";
import { completedWatchBuild } from "./WatchNotificationTarget";

/** A lower build number alone may be a stale response from Jenkins. */
export interface WatchResetCandidate {
  priorNumber: number;
  number: number;
  timestamp?: number;
  queueId?: number;
  status: WatchStatusKind;
}

export interface JobStatusEvaluation {
  resetCandidate?: WatchResetCandidate;
  nextStatus: WatchStatusKind;
  shouldUpdateStatus: boolean;
  shouldUpdateCompletion: boolean;
  shouldUpdateBuilding: boolean;
  currentCompletedBuildNumber?: number;
  currentCompletedQueueId?: number;
  currentCompletedTimestamp?: number;
  currentIsBuilding?: boolean;
  notification?: "failure" | "unstable" | "recovery" | "completion";
}

export class JenkinsJobStatusEvaluator {
  evaluate(
    entry: WatchedJobEntry,
    {
      color,
      lastCompletedBuild,
      lastBuild
    }: Pick<JenkinsJob, "color" | "lastCompletedBuild" | "lastBuild">,
    afterMissing = false,
    candidate?: WatchResetCandidate
  ): JobStatusEvaluation {
    const completed = completedWatchBuild({ color, lastCompletedBuild, lastBuild });
    const previous = entry.lastStatus;
    const previousNumber = entry.lastCompletedBuildNumber;
    const currentIsBuilding =
      lastBuild?.building === true || (color ? isRunningJobColor(color) : lastBuild?.building);
    const currentCompletedBuildNumber = completed?.number;
    const currentCompletedQueueId = isBuildQueueId(completed?.queueId)
      ? completed.queueId
      : undefined;
    // A job's color may describe a different (often still running) build.
    const terminal = typeof completed?.result === "string" ? completed.result.trim() : "";
    const currentCompletedTimestamp = isBuildTimestamp(completed?.timestamp)
      ? completed.timestamp
      : undefined;
    // Recreated jobs can restart at #1. Require positive evidence of a later run.
    const newerRun =
      currentCompletedTimestamp !== undefined && entry.lastCompletedTimestamp !== undefined
        ? currentCompletedTimestamp > entry.lastCompletedTimestamp
        : currentCompletedQueueId !== undefined &&
          entry.lastCompletedQueueId !== undefined &&
          currentCompletedQueueId > entry.lastCompletedQueueId;
    const valid =
      typeof currentCompletedBuildNumber === "number" &&
      Number.isSafeInteger(currentCompletedBuildNumber) &&
      currentCompletedBuildNumber >= 0 &&
      completed?.building !== true &&
      !!terminal;
    const sameNumber = previousNumber === currentCompletedBuildNumber;
    const sameQueue =
      currentCompletedQueueId !== undefined &&
      currentCompletedQueueId === entry.lastCompletedQueueId;
    const stale =
      currentCompletedTimestamp !== undefined &&
      entry.lastCompletedTimestamp !== undefined &&
      currentCompletedTimestamp < entry.lastCompletedTimestamp;
    // Older versions stored the number but neither verified identity nor yellow status.
    const identityAdded =
      (currentCompletedTimestamp !== undefined && entry.lastCompletedTimestamp === undefined) ||
      (currentCompletedQueueId !== undefined && entry.lastCompletedQueueId === undefined);
    const compatible =
      (entry.lastCompletedQueueId === undefined ||
        currentCompletedQueueId === undefined ||
        sameQueue) &&
      (entry.lastCompletedTimestamp === undefined ||
        currentCompletedTimestamp === undefined ||
        currentCompletedTimestamp === entry.lastCompletedTimestamp);
    const legacyReset =
      valid &&
      previousNumber !== undefined &&
      currentCompletedBuildNumber < previousNumber &&
      identityAdded &&
      entry.lastCompletedTimestamp === undefined &&
      entry.lastCompletedQueueId === undefined;
    // A legacy watch has no comparable timestamp or queue ID. When a
    // recreation happened offline, two advancing Runs establish the reset.
    const resetBaseline = legacyReset && afterMissing;
    const confirmedReset =
      legacyReset &&
      candidate?.priorNumber === previousNumber &&
      currentCompletedBuildNumber > candidate.number &&
      (currentCompletedTimestamp !== undefined && candidate.timestamp !== undefined
        ? currentCompletedTimestamp > candidate.timestamp
        : currentCompletedQueueId !== undefined &&
          candidate.queueId !== undefined &&
          currentCompletedQueueId > candidate.queueId);
    const baseline = confirmedReset ? candidate.status : previous;
    const resetCandidate =
      legacyReset && !resetBaseline && !confirmedReset
        ? {
            priorNumber: previousNumber,
            number: currentCompletedBuildNumber,
            timestamp: currentCompletedTimestamp,
            queueId: currentCompletedQueueId,
            status: completedStatus(terminal)
          }
        : undefined;
    const backfill =
      valid &&
      sameNumber &&
      compatible &&
      (identityAdded ||
        (!entry.completedResultRecorded &&
          completedStatus(terminal) === "unstable" &&
          previous !== "unstable"));
    const shouldUpdateCompletion =
      valid &&
      !stale &&
      (backfill ||
        resetBaseline ||
        confirmedReset ||
        newerRun ||
        (!sameQueue &&
          (previousNumber === undefined || currentCompletedBuildNumber > previousNumber)));
    const resultStatus = completedStatus(terminal);
    const nextStatus = shouldUpdateCompletion
      ? confirmedReset && resultStatus === "other"
        ? candidate.status
        : resultStatus
      : resolveWatchStatusFromJobColor(color);
    // Color-only controllers can report transitions before any numbered evidence is available.
    // Once identified, a completion is immutable even when a later response loses its summary.
    const canUpdate =
      (shouldUpdateCompletion && !(backfill && entry.completedResultRecorded)) ||
      (!completed && previousNumber === undefined);
    const shouldUpdateStatus =
      canUpdate &&
      nextStatus !== "unknown" &&
      nextStatus !== previous &&
      (confirmedReset || nextStatus !== "other" || !previous || previous === "unknown");
    const transition =
      (shouldUpdateStatus || confirmedReset) &&
      baseline &&
      baseline !== "unknown" &&
      baseline !== nextStatus
        ? statusTransition(baseline, nextStatus)
        : undefined;
    const hasHistory = previousNumber !== undefined || entry.lastIsBuilding !== undefined;

    return {
      ...(resetCandidate && { resetCandidate }),
      nextStatus,
      shouldUpdateStatus,
      shouldUpdateCompletion,
      shouldUpdateBuilding:
        currentIsBuilding !== undefined && currentIsBuilding !== entry.lastIsBuilding,
      currentCompletedBuildNumber,
      currentCompletedQueueId: backfill
        ? (currentCompletedQueueId ?? entry.lastCompletedQueueId)
        : currentCompletedQueueId,
      currentCompletedTimestamp: backfill
        ? (currentCompletedTimestamp ?? entry.lastCompletedTimestamp)
        : currentCompletedTimestamp,
      currentIsBuilding,
      notification:
        backfill || resetBaseline
          ? undefined
          : (transition ?? (shouldUpdateCompletion && hasHistory ? "completion" : undefined))
    };
  }
}

function completedStatus(result?: string): WatchStatusKind {
  const status = resolveBuildResultClass(result);
  return status === "failure" || status === "unstable" || status === "success" ? status : "other";
}

function statusTransition(previous: WatchStatusKind, current: WatchStatusKind) {
  if (current === "failure" || current === "unstable") return current;
  if ((previous === "failure" || previous === "unstable") && current === "success")
    return "recovery";
  return undefined;
}
