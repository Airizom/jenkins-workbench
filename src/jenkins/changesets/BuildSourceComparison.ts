import { isPlainRecord } from "../../shared/runtimeGuards";
import {
  assessBuildRevision,
  fullGitRevision,
  normalizeRepositoryUrl
} from "../JenkinsRevisionEvidence";
import type { JenkinsBuildDetails, JenkinsGitBuildDataAction } from "../types";
import { projectCheckout } from "./BuildSource";

interface TestedCheckout {
  sha: string;
  pull?: string;
  strategy?: "HEAD" | "MERGE";
}

/** Only sanitized checkout evidence survives the original Jenkins read. */
export interface SourceSnapshot {
  checkouts: Map<string, TestedCheckout | undefined>;
  // An ineligible checkout still makes an identical SHA in another repository ambiguous.
  owners: Map<string, Set<string | undefined>>;
  needsRevisions: boolean;
  scmCount: number;
  notices: string[];
}

export interface SourcePair {
  repository: string;
  baseline: string;
  target: string;
  baselinePull?: string;
  targetPull?: string;
}

const SCM_ACTION = "jenkins.scm.api.SCMRevisionAction";
const GITHUB_PULL = "org.jenkinsci.plugins.github_branch_source.PullRequestSCMRevision";

function applyPull(
  checkout: TestedCheckout | undefined,
  tested: string,
  pull: string,
  strategy: "HEAD" | "MERGE"
) {
  if (
    checkout?.sha !== tested ||
    (checkout.strategy && checkout.strategy !== strategy) ||
    (checkout.pull && checkout.pull !== pull)
  )
    return false;
  checkout.strategy = strategy;
  if (strategy === "MERGE") checkout.pull = pull;
  return true;
}

// A fork's source repository can differ from the remote used for the tested
// checkout. Never insert a repository into the candidate set from PR metadata.
function corroboratePull(
  snapshot: SourceSnapshot,
  revision: Record<string, unknown>,
  disputed: Set<string>
) {
  const head = isPlainRecord(revision.head) ? revision.head : undefined;
  const strategy = head?.checkoutStrategy;
  const pull = fullGitRevision(revision.pullHash);
  const tested =
    strategy === "HEAD"
      ? pull
      : strategy === "MERGE"
        ? fullGitRevision(revision.mergeHash)
        : undefined;
  const matches = tested ? snapshot.owners.get(tested) : undefined;
  const repository = matches?.size === 1 ? [...matches][0] : undefined;
  if (
    pull &&
    tested &&
    pull.length === tested.length &&
    repository &&
    (strategy === "HEAD" || strategy === "MERGE") &&
    applyPull(snapshot.checkouts.get(repository), tested, pull, strategy)
  )
    return;
  // The provider does not identify the base repository. Without a unique
  // corroborated checkout there is no safe way to select a tested merge.
  for (const identity of matches ?? snapshot.checkouts.keys()) if (identity) disputed.add(identity);
  snapshot.notices.push("Pull request metadata conflicts with the checkout or is incomplete.");
}

// Mixed valid and invalid remotes cannot disappear beside a separate
// record for the same repository.
function disputeRemotes(action: JenkinsGitBuildDataAction, disputed: Set<string>) {
  for (const url of action.remoteUrls ?? []) {
    const identity = typeof url === "string" && normalizeRepositoryUrl(url);
    if (identity) disputed.add(identity);
  }
}

function recordOwner(snapshot: SourceSnapshot, sha: string, repository: string | undefined) {
  const owners = snapshot.owners.get(sha) ?? new Set<string | undefined>();
  owners.add(repository);
  snapshot.owners.set(sha, owners);
}

function groupCheckouts(snapshot: SourceSnapshot, actions: JenkinsGitBuildDataAction[]) {
  const groups = new Map<string, JenkinsGitBuildDataAction[]>();
  const disputed = new Set<string>();
  for (const action of actions) {
    const row = projectCheckout(action);
    if (!row) continue;
    const repository = row.repository;
    if (row.revision) recordOwner(snapshot, row.revision, repository);
    if (!repository) {
      snapshot.notices.push(
        row.ambiguousRemote
          ? "A checkout has ambiguous or malformed remotes."
          : "A checkout has no repository identity."
      );
      disputeRemotes(action, disputed);
      continue;
    }
    const group = groups.get(repository) ?? [];
    // Assess checkout evidence separately from any SCM revision on a mixed action.
    group.push(action.revision ? { ...action, revision: undefined } : action);
    groups.set(repository, group);
  }
  return { groups, disputed };
}

function collectCheckouts(
  snapshot: SourceSnapshot,
  build: JenkinsBuildDetails,
  actions: JenkinsGitBuildDataAction[]
) {
  const { groups, disputed } = groupCheckouts(snapshot, actions);
  for (const [repository, group] of groups) {
    const assessment = assessBuildRevision({ ...build, actions: group }, [repository]);
    const sha = assessment.kind === "verified" && assessment.evidence.checkoutRevision;
    snapshot.checkouts.set(repository, sha && !disputed.has(repository) ? { sha } : undefined);
  }
}

function malformedAction({ _class, remoteUrls }: JenkinsGitBuildDataAction) {
  if (_class !== undefined && typeof _class !== "string") return true;
  return (
    remoteUrls !== undefined &&
    (!Array.isArray(remoteUrls) ||
      remoteUrls.length > 64 ||
      remoteUrls.some((remote) => typeof remote === "string" && remote.length > 4096))
  );
}

function collectRevisions(snapshot: SourceSnapshot, actions: JenkinsGitBuildDataAction[]) {
  // Keep checkout SHA membership stable until every PR claim has been assessed.
  const disputed = new Set<string>();
  for (const action of actions) {
    if (action._class !== SCM_ACTION) continue;
    snapshot.scmCount++;
    const scm = action.revision;
    if (!isPlainRecord(scm) || typeof scm._class !== "string" || !scm._class.trim()) {
      snapshot.needsRevisions = true;
    } else if (scm._class === GITHUB_PULL) {
      corroboratePull(snapshot, scm, disputed);
    } else if (
      /PullRequest|MergeRequest/i.test(scm._class) ||
      scm.pullHash != null ||
      scm.mergeHash != null ||
      (isPlainRecord(scm.head) && scm.head.checkoutStrategy != null)
    ) {
      snapshot.notices.push("Jenkins reported an unsupported pull request revision.");
      snapshot.needsRevisions = true;
    }
  }
  for (const repository of disputed) snapshot.checkouts.set(repository, undefined);
}

export function captureSource(
  details: JenkinsBuildDetails,
  previous?: SourceSnapshot
): SourceSnapshot {
  const snapshot: SourceSnapshot = {
    checkouts: new Map(),
    owners: new Map(Array.from(previous?.owners ?? [], ([sha, owners]) => [sha, new Set(owners)])),
    needsRevisions: false,
    scmCount: 0,
    notices: []
  };
  const actions: JenkinsGitBuildDataAction[] = Array.isArray(details.actions)
    ? details.actions.filter(
        (action): action is JenkinsGitBuildDataAction =>
          isPlainRecord(action) &&
          (action._class === SCM_ACTION || "lastBuiltRevision" in action || "remoteUrls" in action)
      )
    : [];
  if (actions.length > 256 || actions.some(malformedAction)) {
    snapshot.notices.push("Checkout metadata is malformed or exceeds the comparison limits.");
    return snapshot;
  }

  collectCheckouts(snapshot, details, actions);
  collectRevisions(snapshot, actions);
  if (!snapshot.checkouts.size && !snapshot.notices.length)
    snapshot.notices.push(
      "Jenkins did not report a Git checkout with repository and revision evidence."
    );
  return snapshot;
}

/** Caller verifies run identity first. An optional projection cannot silently
 * replace a checkout or erase an earlier conflict. */
export function supplementSource(
  original: SourceSnapshot,
  details: JenkinsBuildDetails
): SourceSnapshot {
  const next = captureSource(details, original);
  if (original.scmCount !== next.scmCount) next.needsRevisions = true;
  for (const [identity, previous] of original.checkouts) {
    const current = next.checkouts.get(identity);
    if (
      !previous ||
      !current ||
      current.sha !== previous.sha ||
      (previous.strategy && previous.strategy !== current.strategy) ||
      (previous.pull && previous.pull !== current.pull)
    )
      next.checkouts.set(identity, undefined);
  }
  for (const identity of next.checkouts.keys())
    if (!original.checkouts.has(identity)) next.checkouts.set(identity, undefined);
  return { ...next, notices: [...original.notices, ...next.notices] };
}

function addSourceNotices(notices: Set<string>, side: string, snapshot: SourceSnapshot) {
  for (const notice of snapshot.notices) notices.add(`${side}: ${notice}`);
  if (snapshot.needsRevisions)
    notices.add(`${side}: Jenkins did not provide the requested SCM revision evidence.`);
}

export function pairSources(
  base: SourceSnapshot,
  target: SourceSnapshot
): { pairs: SourcePair[]; notices: string[] } {
  const pairs: SourcePair[] = [];
  const notices = new Set<string>();
  addSourceNotices(notices, "Baseline", base);
  addSourceNotices(notices, "Target", target);
  if (base.needsRevisions || target.needsRevisions) return { pairs, notices: [...notices] };

  for (const repository of new Set([...base.checkouts.keys(), ...target.checkouts.keys()])) {
    const left = base.checkouts.get(repository);
    const right = target.checkouts.get(repository);
    if (!base.checkouts.has(repository) || !target.checkouts.has(repository))
      notices.add(
        `${repository} is reported only in the ${base.checkouts.has(repository) ? "baseline" : "target"} build.`
      );
    else if (!left || !right || left.sha.length !== right.sha.length)
      notices.add(`${repository} has missing, ambiguous or conflicting checkout revisions.`);
    else
      pairs.push({
        repository,
        baseline: left.sha,
        target: right.sha,
        ...(left.pull && { baselinePull: left.pull }),
        ...(right.pull && { targetPull: right.pull })
      });
  }
  return { pairs, notices: [...notices] };
}
