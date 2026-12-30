import { isFiniteNumber } from "../shared/numbers";
import { firstNonEmpty } from "../shared/stringValues";
import type { JenkinsNodeExecutable, JenkinsNodeExecutor } from "./types";

export interface JenkinsNodeExecutorSummary {
  id: string;
  statusLabel: string;
  isIdle: boolean;
  workLabel?: string;
  workUrl?: string;
}

export function formatExecutorStatusLabel(isIdle: boolean): string {
  return isIdle ? "Idle" : "Busy";
}

export function isExecutorBusy(executor: JenkinsNodeExecutor): boolean {
  return (
    executor.currentExecutable != null ||
    executor.currentWorkUnit != null ||
    executor.idle === false
  );
}

export function buildBaseNodeExecutorSummaries(
  executors: JenkinsNodeExecutor[] | undefined,
  labelPrefix: string
): JenkinsNodeExecutorSummary[] {
  if (!Array.isArray(executors)) {
    return [];
  }

  return executors.map((executor, index) => {
    const work = executor.currentExecutable ?? executor.currentWorkUnit ?? undefined;
    const isIdle = !isExecutorBusy(executor);
    const fallbackLabel = `${labelPrefix} ${index + 1}`;

    return {
      id: formatExecutorId(executor.number, fallbackLabel),
      statusLabel: formatExecutorStatusLabel(isIdle),
      isIdle,
      workLabel: formatExecutorWorkLabel(work),
      workUrl: firstNonEmpty(work?.url)
    };
  });
}

function formatExecutorId(number: number | undefined, fallbackLabel: string): string {
  return isFiniteNumber(number) ? `#${number}` : fallbackLabel;
}

function formatExecutorWorkLabel(work?: JenkinsNodeExecutable): string | undefined {
  if (!work) {
    return undefined;
  }

  return (
    firstNonEmpty(work.fullDisplayName, work.displayName) ??
    (isFiniteNumber(work.number) ? `#${work.number}` : undefined) ??
    firstNonEmpty(work.url)
  );
}
