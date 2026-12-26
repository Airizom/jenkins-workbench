import {
  ensureTrailingSlash,
  parseSavedComparisonUrl,
  resolveBuildIdentityForEnvironment,
  resolveLiteralBuildZeroUrl
} from "./urls";

/** Convert a build URL supplied by Jenkins before opening or matching a panel on the configured controller. */
export function reportedBuildDetailsUrl(environmentUrl: string, url: string): string;
export function reportedBuildDetailsUrl(
  environmentUrl: string,
  url: string,
  buildNumber: number | undefined
): string | undefined;
export function reportedBuildDetailsUrl(
  environmentUrl: string,
  url: string,
  buildNumber?: number
): string | undefined {
  if (buildNumber === 0) return resolveLiteralBuildZeroUrl(environmentUrl, url, "reported");
  const knownRun = buildNumber === undefined ? undefined : { buildNumber };
  const identity = resolveBuildIdentityForEnvironment(
    environmentUrl,
    url,
    "request",
    knownRun,
    "reported"
  );
  if (buildNumber === undefined) return identity?.buildUrl ?? url;
  return identity?.buildNumber === buildNumber ? identity.buildUrl : undefined;
}

/** Resolve the advertised URL and expected number together before using a numbered tree row. */
export function getTreeBuildDetailsUrl(item: {
  environment: { url: string };
  buildUrl: string;
  buildNumber?: number;
}): string | undefined {
  return reportedBuildDetailsUrl(item.environment.url, item.buildUrl, item.buildNumber);
}

/** Compare Jenkins-reported paths against the pinned endpoint, accounting
 * for configured public origins, controller prefixes and project children. */
export function corroboratesBuildUrl(
  environmentUrl: string,
  run: { buildUrl: string; buildNumber: number; reportedJobUrl?: string },
  reported?: string
) {
  if (reported === undefined || reported === "") return true;
  if (typeof reported !== "string") return false;
  if (run.reportedJobUrl) {
    // A job watch knows the two exact roots. Canonicalizing an arbitrary
    // controller mount before this check can erase conflicting evidence.
    const url = parseSavedComparisonUrl(reported, ensureTrailingSlash(environmentUrl));
    if (!url) return false;
    const literal = ensureTrailingSlash(url.href);
    if (literal !== run.buildUrl && literal !== `${run.reportedJobUrl}${run.buildNumber}/`)
      return false;
  }
  if (run.buildNumber === 0)
    return resolveLiteralBuildZeroUrl(environmentUrl, reported, "reported") === run.buildUrl;
  const selected = resolveBuildIdentityForEnvironment(
    environmentUrl,
    run.buildUrl,
    "comparison",
    run,
    "configured"
  );
  const observed = resolveBuildIdentityForEnvironment(environmentUrl, reported, "comparison", run);
  return (
    !!selected &&
    !!observed &&
    observed.buildNumber === run.buildNumber &&
    selected.buildUrl === observed.buildUrl
  );
}
