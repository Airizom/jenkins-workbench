import {
  captureSource,
  pairSources,
  supplementSource
} from "../../jenkins/changesets/BuildSourceComparison";
import { withoutBrowserSignIn } from "../../jenkins/client/JenkinsAuthenticationScope";
import type { JenkinsEnvironmentRef } from "../../jenkins/JenkinsEnvironmentRef";
import type { JenkinsBuildDetails } from "../../jenkins/types";
import {
  ensureTrailingSlash,
  normalizeJenkinsUrlForComparison,
  parseSavedComparisonUrl,
  resolveBuildMutationTarget
} from "../../jenkins/urls";
import {
  type BuildRunExpectation,
  isBuildQueueId,
  isBuildTimestamp
} from "../../shared/build/BuildCompletionEvidence";
import type { BuildInspectionBackend } from "../shared/backend/BuildInspectionBackend";
import { matchesRunIdentity } from "./BuildCompareViewModel";

export type SourceRuns = (signal: AbortSignal) => Promise<ReturnType<typeof pairSources>>;

// Retain only verified run identifiers and normalized checkout evidence. The initial
// response can also contain private parameter values and authenticated remotes.
export function sourceRun(
  backend: BuildInspectionBackend,
  environment: JenkinsEnvironmentRef,
  url: string,
  details: JenkinsBuildDetails,
  expected?: BuildRunExpectation & { savedResult?: string }
) {
  const { number, building } = details;
  const queueId = isBuildQueueId(details.queueId) ? details.queueId : expected?.queueId;
  const timestamp = isBuildTimestamp(details.timestamp) ? details.timestamp : expected?.timestamp;
  const result = details.result || expected?.completion?.result || expected?.savedResult;
  // Canonicalization maps reported aliases onto the configured controller. Pin
  // the literal routes too, so later projections cannot introduce a new alias.
  const route = (value?: string) => {
    const parsed = value && parseSavedComparisonUrl(value, ensureTrailingSlash(environment.url));
    return parsed ? normalizeJenkinsUrlForComparison(parsed.href) : undefined;
  };
  const configured = resolveBuildMutationTarget(environment.url, url, number, "configured");
  const allowed = new Set([route(url), route(details.url), route(configured?.identity)]);
  if (
    !matchesRunIdentity(environment, url, number, details) ||
    building === true ||
    (isBuildTimestamp(expected?.timestamp) && timestamp !== expected.timestamp)
  ) {
    throw new Error("Unverified source run");
  }
  const original = captureSource(details);
  return async (signal: AbortSignal) => {
    signal.throwIfAborted();
    if (!original.needsRevisions) return original;
    const response = await withoutBrowserSignIn(() =>
      backend.status.getBuildDetails(environment, url, {
        revisionsOnly: true,
        bypassCache: true,
        signal
      })
    );
    signal.throwIfAborted();
    const reported = route(response.url);
    if (
      !reported ||
      !allowed.has(reported) ||
      !matchesRunIdentity(environment, url, number, response) ||
      (isBuildQueueId(queueId) && response.queueId !== queueId) ||
      (isBuildTimestamp(timestamp) && response.timestamp !== timestamp) ||
      response.building !== false ||
      (result && result !== response.result)
    )
      throw new Error("Unverified source run");
    return supplementSource(original, response);
  };
}

export function sourceRuns(
  baseline: ReturnType<typeof sourceRun>,
  target: ReturnType<typeof sourceRun>
): SourceRuns {
  return async (signal) => {
    const [left, right] = await Promise.all([baseline(signal), target(signal)]);
    return pairSources(left, right);
  };
}
