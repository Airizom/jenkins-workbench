function isPositiveSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export const isBuildQueueId = isPositiveSafeInteger;
export const isBuildTimestamp = isPositiveSafeInteger;

/** An omitted Jenkins result does not contradict the outcome of an identified run. */
export function buildResultsCompatible(
  first: string | undefined,
  second: string | undefined
): boolean {
  return !first || !second || first === second;
}

export function requestStartedAfterNotice(
  requestOrder: number | undefined,
  noticeOrder: number | undefined
): boolean {
  return requestOrder !== undefined && noticeOrder !== undefined && requestOrder > noticeOrder;
}

export interface BuildRunExpectation {
  buildNumber: number;
  queueId?: number;
  /** The selected numbered endpoint itself supplied the queue ID. */
  requireQueueId?: boolean;
  timestamp?: number;
  /** A watch without a queue ID must confirm its original timestamp on every read. */
  requireTimestamp?: boolean;
  /** Another numbered build in the same job observation already owns this queue ID. */
  excludedQueueId?: number;
  /** When present, only the pinned endpoint or this corroborated proxy job can report the run. */
  reportedJobUrl?: string;
  completion?: { result?: string };
}

/** Carry evidence already known to the host across ordinary panel launches.
 * A completed selection can acquire a queue ID on its first detail read. */
export function selectedBuildRun(build: BuildSourceObservation): BuildRunExpectation {
  return {
    buildNumber: build.number,
    ...(isBuildQueueId(build.queueId) && { queueId: build.queueId }),
    ...(build.building === false && {
      completion: { result: build.result }
    })
  };
}

export interface BuildSourceEvidence {
  buildNumber?: number;
  queueId?: number;
  isBuilding?: boolean;
  result?: string;
}

/** Panel actions can acquire stronger evidence while a prompt is open.
 * The captured target stays immutable. The guard lives for just one request. */
export interface BuildActionGuard {
  (observed?: BuildSourceObservation): boolean;
  evidence?: BuildSourceEvidence;
}

export interface BuildSourceObservation {
  number: number;
  timestamp?: number;
  queueId?: number;
  building?: boolean;
  result?: string;
}

/** A running source can complete during a prompt. A completed source cannot
 * resume or change result. Missing fields must not erase earlier observations. */
export function observeBuildSource(
  expected: BuildSourceEvidence,
  observed: BuildSourceObservation
) {
  const buildNumber = expected.buildNumber ?? observed.number;
  if (
    !matchesBuildActionRun({ buildNumber, queueId: expected.queueId }, observed) ||
    (expected.isBuilding === false &&
      (observed.building === true || !buildResultsCompatible(expected.result, observed.result)))
  )
    return undefined;
  return {
    buildNumber,
    queueId: isBuildQueueId(observed.queueId) ? observed.queueId : expected.queueId,
    isBuilding: observed.building ?? expected.isBuilding,
    result: observed.result ?? (expected.isBuilding === false ? expected.result : undefined)
  };
}

/** Ordinary selections can be corroborated by partial details. Follow
 * notifications use matchesBuildActionRun and require fresh confirmation. */
export function matchesSelectedRun(
  expected: BuildRunExpectation,
  observed: BuildSourceObservation
): boolean {
  return !!observeBuildSource(
    {
      buildNumber: expected.buildNumber,
      queueId: expected.queueId,
      isBuilding: expected.completion ? false : undefined,
      result: expected.completion?.result
    },
    observed
  );
}

/** Stop state can lack a number on older controllers. Reject any contrary evidence. */
export function matchesStopRun(
  expected: BuildRunExpectation,
  state: { number?: number; queueId?: number }
) {
  return matchesBuildActionRun(expected, {
    number: state.number ?? expected.buildNumber,
    queueId: state.queueId
  });
}

function matchesQueueId(
  expected: BuildRunExpectation,
  queueId: number | undefined,
  allowNewQueueId: boolean
): boolean {
  if (!isBuildQueueId(queueId)) return !expected.requireQueueId;
  if (queueId === expected.excludedQueueId) return false;
  if (isBuildQueueId(expected.queueId)) return queueId === expected.queueId;
  return !expected.requireQueueId && (allowNewQueueId || expected.requireTimestamp === true);
}

function matchesTimestamp(expected: BuildRunExpectation, timestamp: number | undefined): boolean {
  if (expected.requireTimestamp)
    return isBuildTimestamp(expected.timestamp) && timestamp === expected.timestamp;
  return (
    expected.timestamp === undefined || timestamp === undefined || timestamp === expected.timestamp
  );
}

/** Validate a fresh Run before presenting details or logs for a one-run action. */
export function matchesBuildActionRun(
  expected: BuildRunExpectation,
  details: BuildSourceObservation & { timestamp?: number },
  allowNewQueueId = !expected.completion
): boolean {
  if (
    details.number !== expected.buildNumber ||
    !matchesTimestamp(expected, details.timestamp) ||
    !matchesQueueId(expected, details.queueId, allowNewQueueId)
  )
    return false;
  if (!expected.completion) return true;
  return (
    details.building === false &&
    (expected.completion.result === undefined ||
      details.result === expected.completion.result ||
      (details.result === undefined &&
        (expected.requireQueueId === true || expected.requireTimestamp === true)))
  );
}
