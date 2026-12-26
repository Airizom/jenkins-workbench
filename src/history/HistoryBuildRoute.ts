import type { JenkinsBuild } from "../jenkins/types";
import {
  comparisonJobIdentity,
  normalizeJenkinsUrlForComparison,
  resolveBuildMutationTarget
} from "../jenkins/urls";
export function verifiedHistoryRun(environmentUrl: string, run: JenkinsBuild, owner: string) {
  const route = resolveBuildMutationTarget(environmentUrl, run.url, run.number);
  const job = comparisonJobIdentity(environmentUrl, owner);
  if (route) {
    const parent = new URL("../", route.identity).href;
    if (job === parent) return { ...route, job };
    // Some plugins provide no classic route. Require the exact trusted
    // Job History parent and its literal numbered endpoint on this server.
    const literal = normalizeJenkinsUrlForComparison(owner, environmentUrl);
    if (
      !job &&
      literal === parent &&
      route.url === route.identity &&
      route.url === normalizeJenkinsUrlForComparison(run.url, environmentUrl)
    )
      return { ...route, job: literal };
  }
  throw new Error("Jenkins could not verify the build belongs to the selected Job History job.");
}
