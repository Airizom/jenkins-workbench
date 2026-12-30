import { JenkinsActionError, JenkinsRequestError } from "../../jenkins/errors";

const POLL_BACKOFF_FACTOR = 1.5;

/** Structural cancellation token, so pollers need neither vscode nor a feature module. */
export interface PollCancellationToken {
  readonly isCancellationRequested: boolean;
}

export interface PollBackoff {
  /** The delay to wait now; later calls grow ×1.5 up to the cap. */
  next(): number;
}

/** Returns successive poll delays: `initialMs`, then ×1.5 each time, capped at `maxMs`. */
export function createPollBackoff(initialMs: number, maxMs: number): PollBackoff {
  const cap = Math.max(initialMs, maxMs);
  let current = initialMs;
  return {
    next() {
      const value = current;
      current = Math.min(cap, Math.round(current * POLL_BACKOFF_FACTOR));
      return value;
    }
  };
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** An HTTP 4xx response from Jenkins. */
export function isClientError(error: unknown): boolean {
  return isClientErrorStatus(getJenkinsStatusCode(error));
}

/** Explicit queue subscriptions retry timeouts and throttling under the usual error budget. */
export function isTerminalClientError(error: unknown): boolean {
  const status = getJenkinsStatusCode(error);
  return isClientErrorStatus(status) && status !== 408 && status !== 425 && status !== 429;
}

function isClientErrorStatus(status: number | undefined): boolean {
  return status !== undefined && status >= 400 && status < 500;
}

export function isNotFoundError(error: unknown): boolean {
  return getJenkinsStatusCode(error) === 404;
}

function getJenkinsStatusCode(error: unknown): number | undefined {
  return error instanceof JenkinsRequestError || error instanceof JenkinsActionError
    ? error.statusCode
    : undefined;
}
