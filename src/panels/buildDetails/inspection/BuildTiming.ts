import type { PipelineRun } from "../../../jenkins/pipeline/PipelineTypes";
import type { JenkinsBuildDetails } from "../../../jenkins/types";
import { isWorkflowNodeActive } from "../PipelineWorkflowStatus";
import type { BuildTiming } from "../shared/Execution";

function positive(value: unknown) {
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value > 0 &&
    value <= 8640000000000000
    ? value
    : undefined;
}

function measuredQueueTime(details: JenkinsBuildDetails) {
  const metrics = Array.isArray(details.actions)
    ? details.actions.find((action) => action?._class === "jenkins.metrics.impl.TimeInQueueAction")
    : undefined;
  const measured =
    metrics && "queuingDurationMillis" in metrics
      ? positive(metrics.queuingDurationMillis)
      : undefined;
  return measured;
}

function setQueueDuration(
  timing: BuildTiming,
  details: JenkinsBuildDetails,
  pipeline?: PipelineRun
) {
  const { queued, scheduled, started, completed } = timing;
  const entered = queued ?? scheduled;
  timing.queueDuration =
    positive(details.queueDurationMillis) ??
    measuredQueueTime(details) ??
    positive(pipeline?.queueDurationMillis) ??
    (started && entered ? positive(started - entered) : undefined);
  const upperBound = started ?? completed;
  if (
    timing.queueDuration &&
    upperBound &&
    entered &&
    timing.queueDuration > upperBound - entered
  ) {
    // An older wfapi version may report delay until the first stage as queue time.
    // A finish time can disprove that metric, but cannot establish a start time.
    timing.queueDuration = started ? positive(started - entered) : undefined;
  }
}

function inconsistentTimes(
  earliest: number,
  started?: number,
  completed?: number,
  duration?: number
) {
  if (started !== undefined && started < earliest) return true;
  if (completed === undefined) return false;
  if (completed < (started ?? earliest)) return true;
  if (duration === undefined) return false;
  return (
    duration > completed - earliest || (started !== undefined && completed - started !== duration)
  );
}

function executionTimes(
  details: JenkinsBuildDetails,
  terminal: boolean,
  pipeline?: PipelineRun
): Pick<BuildTiming, "started" | "completed" | "duration"> {
  const recordedStart =
    positive(details.startTimeInMillis) ??
    positive(details.startTimeMillis) ??
    positive(pipeline?.startTimeMillis);
  if (!terminal) return { started: recordedStart };
  // A final build response can precede the last workflow refresh.
  const finished = pipeline && !isWorkflowNodeActive(pipeline.status) ? pipeline : undefined;
  const recordedEnd = positive(details.endTimeMillis) ?? positive(finished?.endTimeMillis);
  const duration = positive(details.duration) ?? positive(finished?.durationMillis);
  const started =
    recordedStart ?? (recordedEnd && duration ? positive(recordedEnd - duration) : undefined);
  const completed = recordedEnd ?? (started && duration ? positive(started + duration) : undefined);
  return { started, completed, duration };
}

// Jenkins Run.timestamp records scheduling. Its duration begins at executor start.
// wfapi exposes wall-clock values while running, including a provisional end.
export function buildTiming(
  details: JenkinsBuildDetails,
  pipeline?: PipelineRun,
  queueEntry?: number
): BuildTiming {
  const scheduled = positive(details.timestamp);
  const queued = positive(details.inQueueSince) ?? positive(queueEntry);
  const running = details.building === true;
  const terminal = details.building === false;
  const skipped = terminal && (details.result === "NOT_BUILT" || details.result === "SKIPPED");
  const { started, completed, duration } = skipped
    ? {}
    : executionTimes(details, terminal, pipeline);
  const invalidOrder = inconsistentTimes(
    Math.max(scheduled ?? 0, queued ?? 0),
    started,
    completed,
    duration
  );
  const timing: BuildTiming = {
    running,
    scheduled,
    queued,
    estimate: skipped ? undefined : positive(details.estimatedDuration),
    duration: invalidOrder ? undefined : duration
  };
  if (invalidOrder) return timing;
  timing.started = started;
  timing.completed = completed;
  if (started && completed && completed > started) timing.duration ??= completed - started;
  setQueueDuration(timing, details, pipeline);
  return timing;
}
