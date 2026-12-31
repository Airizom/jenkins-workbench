import { buildChangelog, sourceCheckouts } from "../jenkins/changesets/BuildSource";
import { captureSource } from "../jenkins/changesets/BuildSourceComparison";
import {
  COMMIT_SEARCH_CHANGESETS,
  COMMIT_SEARCH_ITEMS
} from "../jenkins/client/JenkinsBuildTreeBuilders";
import { assessBuildRevision, fullGitRevision } from "../jenkins/JenkinsRevisionEvidence";
import type { JenkinsBuild, JenkinsChangeSet } from "../jenkins/types";

export interface CommitEvidence {
  kind: "checkout" | "prSource" | "testedMerge" | "unverified" | "changelog";
  sha: string;
  repository?: string;
  verified: boolean;
  ambiguous: boolean;
  testedSha?: string;
}

function gitChanges(set: JenkinsChangeSet) {
  return !set?.kind || set.kind.trim().toLowerCase() === "git";
}

function limitedChanges(set: JenkinsChangeSet): JenkinsChangeSet {
  if (!Array.isArray(set?.items) || set.items.length <= COMMIT_SEARCH_ITEMS) return set;
  return { ...set, items: set.items.slice(0, COMMIT_SEARCH_ITEMS), truncated: true };
}

function commitChangelog(build: JenkinsBuild) {
  const { changeSet, changeSets } = build;
  const log = buildChangelog({
    ...build,
    changeSet: changeSet && gitChanges(changeSet) ? limitedChanges(changeSet) : undefined,
    changeSets: Array.isArray(changeSets)
      ? changeSets.slice(0, COMMIT_SEARCH_CHANGESETS).filter(gitChanges).map(limitedChanges)
      : changeSets
  });
  const truncated =
    log.partial || (Array.isArray(changeSets) && changeSets.length > COMMIT_SEARCH_CHANGESETS);
  return { log, truncated };
}

/** Keep checkout identity distinct from PR source and from changelog membership. */
export function matchCommit(build: JenkinsBuild, prefix: string) {
  const snapshot = captureSource(build);
  const sources = sourceCheckouts(build);
  const entries = new Map<string, CommitEvidence>();
  function add(item: CommitEvidence) {
    const key = JSON.stringify([item.kind, item.sha, item.repository]);
    const prior = entries.get(key);
    if (prior?.ambiguous) item.ambiguous = true;
    if (item.ambiguous || prior?.verified === false) item.verified = false;
    entries.set(key, item);
  }
  let incomplete =
    snapshot.needsRevisions ||
    snapshot.notices.length > 0 ||
    [...snapshot.checkouts.values()].some((checkout) => !checkout);
  let branch: string | undefined;
  function addCheckout(row: (typeof sources)[number], sha: string) {
    const { repository } = row;
    const checkout = repository && snapshot.checkouts.get(repository);
    const ambiguous =
      !!row.ambiguousRemote ||
      (snapshot.owners.get(sha)?.size ?? 0) > 1 ||
      (!!repository && !checkout);
    const verified = !!checkout && checkout.sha === sha && !ambiguous && !snapshot.needsRevisions;
    if (verified) branch ??= row.ref;
    add({
      kind: !verified ? "unverified" : checkout.strategy === "MERGE" ? "testedMerge" : "checkout",
      sha,
      repository,
      verified,
      ambiguous
    });
  }

  function addPullRequest(row: (typeof sources)[number], sha: string) {
    const { repository } = row;
    const assessment = repository && assessBuildRevision(build, [repository]);
    const testedSha =
      assessment && assessment.kind === "verified"
        ? assessment.evidence.checkoutRevision
        : undefined;
    const verified =
      !!testedSha &&
      !snapshot.needsRevisions &&
      [...snapshot.checkouts.values()].some(
        (checkout) =>
          checkout?.sha === testedSha &&
          (checkout.pull === sha || (checkout.strategy === "HEAD" && testedSha === sha))
      );
    if (!verified) incomplete = true;
    else branch ??= row.ref;
    add({
      kind: "prSource",
      sha,
      repository,
      verified,
      ambiguous: !repository,
      ...(verified && { testedSha })
    });
  }
  for (const row of sources) {
    const { revision: sha } = row;
    if (!sha) {
      incomplete = true;
      continue;
    }
    if (!sha.startsWith(prefix)) continue;
    if (row.label === "Checkout") {
      addCheckout(row, sha);
    } else if (row.label.endsWith(" source")) {
      addPullRequest(row, sha);
    } else if (
      ![...snapshot.checkouts.values()].some(
        (checkout) => checkout?.strategy === "MERGE" && checkout.sha === sha
      )
    ) {
      add({ kind: "unverified", sha, verified: false, ambiguous: true });
    }
  }
  const { log, truncated } = commitChangelog(build);
  for (const change of log.entries) {
    const sha = fullGitRevision(change.revision);
    if (!sha) incomplete = true;
    if (!sha?.startsWith(prefix)) continue;
    add({
      kind: "changelog",
      sha,
      repository: change.repository,
      verified: false,
      ambiguous: !!change.ambiguousRemote
    });
  }
  return { evidence: [...entries.values()], branch, incomplete, truncated };
}
