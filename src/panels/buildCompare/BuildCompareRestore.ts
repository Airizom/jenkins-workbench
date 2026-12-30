import type { JenkinsEnvironmentRef } from "../../jenkins/JenkinsEnvironmentRef";
import {
  comparisonJobIdentity,
  normalizeJenkinsUrlForComparison,
  parseBuildUrl,
  parseSavedComparisonUrl,
  resolveBuildMutationTarget,
  stripUrlCredentials
} from "../../jenkins/urls";
import type {
  BuildComparePanelLauncherOptions,
  BuildComparePanelLaunchRequest
} from "../BuildComparePanelLauncher";
import type { BuildComparePanelSerializedState } from "./shared/BuildComparePanelWebviewState";

/** Reconstruct only numbered endpoints rooted at the configured controller. The old
 * Job History panel could persist an advertised private root, so translate it
 * through the reported-URL resolver before issuing any requests. */
function savedRun(
  environment: JenkinsEnvironmentRef,
  url: string,
  queueId?: number,
  savedResult?: string
) {
  const absolute = parseSavedComparisonUrl(url, environment.url);
  if (!absolute) return;
  const parsed = parseBuildUrl(absolute.href, environment.url);

  const configured = normalizeJenkinsUrlForComparison(absolute.href).startsWith(
    normalizeJenkinsUrlForComparison(environment.url)
  );
  // Literal plugin endpoints need separate Job History verification below.
  const number =
    parsed?.buildNumber ?? (configured ? Number(absolute.pathname.match(/\/(\d+)\/?$/)?.[1]) : NaN);
  if (!Number.isSafeInteger(number)) return;
  const run = resolveBuildMutationTarget(
    environment.url,
    url,
    number,
    configured ? "configured" : "reported"
  );
  if (!run?.url.startsWith(normalizeJenkinsUrlForComparison(environment.url))) return;
  const job = new URL("../", run.identity).href;
  const literalOnly =
    comparisonJobIdentity(environment.url, new URL("../", run.url).href, "configured") !== job;
  if (
    literalOnly &&
    (run.identity !== run.url || run.url !== normalizeJenkinsUrlForComparison(absolute.href))
  )
    return;
  return {
    ...run,
    literalOnly,
    job,
    expectation: { buildNumber: number, queueId, savedResult }
  };
}

/** A plugin may expose only a literal route. Match that route only to
 * the exact numbered parent on this controller, never as a proxy alias. */
export function historyOwnerIdentity(
  base: string,
  owner: string,
  source: "reported" | "configured" = "configured"
) {
  const canonical = comparisonJobIdentity(base, owner, source);
  if (canonical) return canonical;
  const literal = normalizeJenkinsUrlForComparison(owner, base);
  return literal.startsWith(normalizeJenkinsUrlForComparison(base)) ? literal : undefined;
}

type SavedRun = NonNullable<ReturnType<typeof savedRun>>;

function historyRoutes(
  base: string,
  historyJobUrl: string | undefined,
  baseline: SavedRun,
  target: SavedRun
) {
  const owners = new Map([
    [target.job, baseline.job],
    [baseline.job, target.job]
  ]);
  const routes = new Map<string, { identity: string; expected: string }>();
  // A view-scoped project can have a distinct custom-baseline key. Accept
  // only controller-local job routes for one of the two verified owners.
  for (const hint of [
    historyJobUrl,
    new URL("../", target.url).href,
    new URL("../", baseline.url).href,
    target.job,
    baseline.job
  ]) {
    if (!hint || !parseSavedComparisonUrl(hint)) continue;
    const identity = historyOwnerIdentity(base, hint);
    const expected = identity && owners.get(identity);
    if (identity && expected) routes.set(hint, { identity, expected });
  }
  return routes;
}

function verifiedHistoryOwnerUrl(
  base: string,
  allowed: { ownerUrl: string; baselineUrl: string } | undefined,
  expectedOwner: string,
  expectedBaseline: string
) {
  if (
    allowed &&
    historyOwnerIdentity(base, allowed.ownerUrl, "reported") === expectedOwner &&
    historyOwnerIdentity(base, allowed.baselineUrl, "reported") === expectedBaseline
  ) {
    return allowed.ownerUrl;
  }
  return undefined;
}

async function resolveSavedHistoryJob(
  environment: JenkinsEnvironmentRef,
  historyJobUrl: string | undefined,
  baseline: SavedRun,
  target: SavedRun,
  resolveHistoryJob: NonNullable<BuildComparePanelLauncherOptions["resolveHistoryJob"]>,
  current: () => boolean
) {
  const routes = historyRoutes(environment.url, historyJobUrl, baseline, target);
  for (const [route, { identity, expected }] of routes) {
    const allowed = await resolveHistoryJob(environment, route, expected);
    if (!current()) return;
    const ownerUrl = verifiedHistoryOwnerUrl(environment.url, allowed, identity, expected);
    if (ownerUrl !== undefined) return ownerUrl;
  }
  return undefined;
}

/** A serialized webview cannot authorize a cross-job comparison. Recheck the
 * relationship in both directions because the user may have swapped the pair. */
export async function restoreComparison(
  environment: JenkinsEnvironmentRef,
  state: BuildComparePanelSerializedState,
  resolveHistoryJob: BuildComparePanelLauncherOptions["resolveHistoryJob"],
  current: () => boolean,
  verifyHistoryOwner?: BuildComparePanelLauncherOptions["verifyHistoryOwner"]
): Promise<BuildComparePanelLaunchRequest | undefined> {
  if (
    state.controllerUrl &&
    state.controllerUrl !== stripUrlCredentials(normalizeJenkinsUrlForComparison(environment.url))
  )
    return;
  const baseline = savedRun(
    environment,
    state.baselineBuildUrl,
    state.baselineQueueId,
    state.baselineResult
  );
  const target = savedRun(
    environment,
    state.targetBuildUrl,
    state.targetQueueId,
    state.targetResult
  );
  if (!current() || !baseline || !target || baseline.identity === target.identity) return;
  let historyJobUrl: string | undefined;
  if (baseline.job === target.job && (baseline.literalOnly || target.literalOnly)) {
    if (!(await verifyHistoryOwner?.(environment, target.job, current)) || !current()) return;
  }
  if (baseline.job !== target.job) {
    if (!resolveHistoryJob) return;
    historyJobUrl = await resolveSavedHistoryJob(
      environment,
      state.historyJobUrl,
      baseline,
      target,
      resolveHistoryJob,
      current
    );
    if (!historyJobUrl) return;
  }
  return {
    environment,
    baselineBuildUrl: baseline.url,
    targetBuildUrl: target.url,
    expectedRuns: new Map([
      [baseline.url, baseline.expectation],
      [target.url, target.expectation]
    ]),
    historyJobUrl
  };
}

/** Reciprocal custom baselines may authorize both directions. If the first
 * relationship fails timing, authorize the other owner before adopting it. */
export async function authorizeHistoryOwner(
  pair: BuildComparePanelLaunchRequest,
  owner: string,
  resolver: BuildComparePanelLauncherOptions["resolveHistoryJob"],
  current: () => boolean
) {
  if (!current() || !resolver || !pair.historyJobUrl) return false;
  const expected = historyOwnerIdentity(pair.environment.url, pair.historyJobUrl, "reported");
  if (!expected) return false;
  const allowed = await resolver(pair.environment, owner, expected);
  if (!current()) return false;
  const ownerUrl = verifiedHistoryOwnerUrl(pair.environment.url, allowed, owner, expected);
  if (ownerUrl === undefined) return false;
  pair.historyJobUrl = ownerUrl;
  return true;
}
