import {
  formatJobUrlLabel,
  normalizeJenkinsUrlForComparison,
  parseBuildUrl,
  resolveBuildIdentityForEnvironment,
  resolveBuildMutationTarget,
  resolveExactJobUrlForEnvironment,
  resolveLiteralBuildZeroUrl
} from "../../jenkins/urls";
import type { BuildComparePanelLaunchRequest } from "../../panels/BuildComparePanelLauncher";
import { isBuildTimestamp } from "../../shared/build/BuildCompletionEvidence";
import type { BuildActionTarget } from "./BuildCommandTargets";

export const MISSING_JOB = "The selected build URL could not be resolved to its Jenkins job.";

/** Preserve the reachable route separately from the identity shared by views and proxy aliases. */
export function comparisonRun(target: BuildActionTarget) {
  const { environment, buildNumber } = target;
  if (target.isBuilding !== false)
    throw new Error(
      target.isBuilding
        ? "The selected build is still running. Choose a completed build."
        : "Jenkins could not verify that the selected build completed."
    );
  const run = resolveBuildMutationTarget(
    environment.url,
    target.buildUrl,
    buildNumber,
    target.sourceUrlKind
  );
  const jobUrl = run && parseBuildUrl(run.url, environment.url)?.jobUrl;
  if (!run || !jobUrl) throw new Error(MISSING_JOB);
  return {
    ...run,
    jobUrl,
    canonicalJobUrl: new URL("../", run.identity).href,
    expectation: {
      buildNumber,
      queueId: target.queueId,
      ...(isBuildTimestamp(target.timestamp) && { timestamp: target.timestamp }),
      completion: { result: target.result }
    }
  };
}

function compatibleRuns(baseline: BuildActionTarget, target: BuildActionTarget) {
  const env = target.environment;
  const other = baseline.environment;
  if (
    env.scope !== other.scope ||
    env.environmentId !== other.environmentId ||
    normalizeJenkinsUrlForComparison(env.url) !== normalizeJenkinsUrlForComparison(other.url)
  )
    throw new Error("The builds belong to different Jenkins environments.");
  const first = comparisonRun(baseline);
  const second = comparisonRun(target);
  if (first.canonicalJobUrl !== second.canonicalJobUrl)
    throw new Error("Choose two builds of the same Jenkins job.");
  if (first.identity === second.identity || baseline.buildNumber === target.buildNumber)
    throw new Error("Both selections identify the same build. Choose two different builds.");
  return { first, second };
}

/** Standard selection is chronological. Only an explicit display swap reverses roles. */
export function comparisonPair(
  baseline: BuildActionTarget,
  target: BuildActionTarget
): BuildComparePanelLaunchRequest {
  const { first, second } = compatibleRuns(baseline, target);
  if (baseline.buildNumber > target.buildNumber)
    throw new Error(
      `The baseline is newer than the target. Choose a build earlier than #${target.buildNumber}.`
    );
  return {
    environment: target.environment,
    label: target.label,
    baselineBuildUrl: first.url,
    targetBuildUrl: second.url,
    expectedRuns: new Map([
      [first.url, first.expectation],
      [second.url, second.expectation]
    ])
  };
}

/** Reconstruct selections only from host-pinned, successfully loaded numbered runs. */
export function comparisonSides(pair: BuildComparePanelLaunchRequest) {
  const { environment, expectedRuns } = pair;
  function side(url: string): BuildActionTarget {
    const expected = expectedRuns?.get(url);
    if (!expected?.completion)
      throw new Error("Jenkins could not verify the completed build. Refresh the comparison.");
    const configured = normalizeJenkinsUrlForComparison(url, environment.url).startsWith(
      normalizeJenkinsUrlForComparison(environment.url)
    );
    const run = resolveBuildMutationTarget(
      environment.url,
      url,
      expected.buildNumber,
      configured ? "configured" : "reported"
    );
    if (!run) throw new Error(MISSING_JOB);
    const jobUrl = new URL("../", run.identity).href;
    const jobNameHint = formatJobUrlLabel(jobUrl, environment.url);
    return {
      environment,
      buildUrl: run.url,
      buildNumber: expected.buildNumber,
      sourceUrlKind: "configured",
      jobUrl,
      jobNameHint,
      label: `${jobNameHint} #${expected.buildNumber}`,
      isBuilding: false,
      queueId: expected.queueId,
      timestamp: expected.timestamp,
      result: expected.completion.result
    };
  }
  const baseline = side(pair.baselineBuildUrl);
  const target = side(pair.targetBuildUrl);
  compatibleRuns(baseline, target);
  return { baseline, target };
}

/** The general reference parser accepts positive numbers. Legacy #0 is only
 * shareable as a literal numbered route of a verified controller job. */
export function comparisonLinkRun(base: string, url: string, purpose: "share" | "comparison") {
  const run = resolveBuildIdentityForEnvironment(base, url, purpose, undefined, "configured");
  if (run) return run;
  const zero = resolveLiteralBuildZeroUrl(base, url, "configured");
  if (!zero) return;
  const owner = new URL("../", zero).href;
  const job = resolveExactJobUrlForEnvironment(base, owner, "comparison", "configured");
  if (!job || job !== owner) return;
  return { buildUrl: zero, buildNumber: 0, label: `${formatJobUrlLabel(job, base)} #0` };
}
