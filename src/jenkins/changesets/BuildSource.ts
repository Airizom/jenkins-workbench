import { uniqueNonEmptyStrings } from "../../shared/arrays";
import { isPlainRecord } from "../../shared/runtimeGuards";
import { trimToUndefined } from "../../shared/stringValues";
import {
  assessBuildRevision,
  fullGitRevision,
  normalizeRepositoryUrl
} from "../JenkinsRevisionEvidence";
import type {
  JenkinsBuildDetails,
  JenkinsChangeSet,
  JenkinsChangeSetItem,
  JenkinsGitBuildDataAction
} from "../types";

export interface Revision {
  revision?: string;
  repository?: string;
  ambiguousRemote?: boolean;
  message?: string;
  hasComment?: boolean;
  author?: string;
  files?: string[];
}

export interface Checkout extends Revision {
  label: string;
  ref?: string;
  remote?: string;
}

// Remote display and action identities share the same credential-free validation.
// Reject malformed entries even alongside a valid remote, since a second fork
// might otherwise be silently discarded.
function remoteIdentity(remote: unknown): string | undefined {
  if (typeof remote !== "string" || /[\\\s]|(?:^|\/)\.{1,2}(?:\/|$)/.test(remote)) return;
  const identity = normalizeRepositoryUrl(remote);
  if (
    !identity ||
    identity.length > 1024 ||
    !/^[a-z0-9._-]+(?::\d+)?(?:\/[a-z0-9._~-]+)+$/i.test(identity)
  )
    return;
  return identity;
}

function remoteEvidence(value: { repositoryUrl?: string; remoteUrls?: string[] }) {
  if (value.repositoryUrl === undefined && value.remoteUrls === undefined)
    return { ambiguous: false };
  const remotes: unknown[] = [];
  if (value.repositoryUrl !== undefined) remotes.push(value.repositoryUrl);
  if (value.remoteUrls !== undefined) {
    if (!Array.isArray(value.remoteUrls)) return { ambiguous: true };
    for (const url of value.remoteUrls) remotes.push(url);
  }
  const normalized = new Set(remotes.map(remoteIdentity));
  const repository = normalized.size === 1 ? [...normalized][0] : undefined;
  const raw = remotes[0];
  const protocol =
    typeof raw === "string"
      ? (/^(https?|git|ssh):\/\//i.exec(raw)?.[1].toLowerCase() ?? "ssh")
      : "ssh";
  return {
    repository,
    remote: repository ? `${protocol}://${repository}` : undefined,
    ambiguous: remotes.length > 0 && !repository
  };
}

export function checkoutRepository(set: JenkinsChangeSet) {
  return remoteEvidence(set).repository;
}

function verifiedPullSource(
  details: JenkinsBuildDetails,
  host: string | undefined,
  head: Record<string, unknown>,
  pull: string | undefined
) {
  // Keep PR metadata separate. Require corroborating checkout evidence
  // before enabling actions against the source repository of a fork.
  if (
    host !== "github.com" ||
    typeof head.sourceOwner !== "string" ||
    typeof head.sourceRepo !== "string" ||
    !/^[\w.-]+$/.test(head.sourceOwner) ||
    !/^[\w.-]+$/.test(head.sourceRepo)
  )
    return undefined;
  const candidate = remoteIdentity(`https://${host}/${head.sourceOwner}/${head.sourceRepo}`);
  if (!candidate) return undefined;
  const evidence = assessBuildRevision(details, [candidate]);
  if (
    evidence.kind === "verified" &&
    evidence.evidence.revision === pull &&
    (evidence.evidence.kind === "prMerge" || head.checkoutStrategy === "HEAD")
  )
    return candidate;
  return undefined;
}

export function sourceCheckouts(details: JenkinsBuildDetails): Checkout[] {
  const actions: JenkinsGitBuildDataAction[] = Array.isArray(details.actions)
    ? details.actions.filter((action): action is JenkinsGitBuildDataAction => isPlainRecord(action))
    : [];
  const checkouts = actions.filter(
    (action) => action.lastBuiltRevision || Array.isArray(action.remoteUrls)
  );
  const rows: Checkout[] = checkouts.map((action) => {
    const { repository, remote, ambiguous } = remoteEvidence(action);
    const revision = fullGitRevision(action.lastBuiltRevision?.SHA1);
    const branches = action.lastBuiltRevision?.branch;
    const refs = uniqueNonEmptyStrings(
      Array.isArray(branches)
        ? branches
            .filter(
              (branch) => !branch?.SHA1 || (revision && fullGitRevision(branch.SHA1) === revision)
            )
            .map((branch) => branch?.name)
        : []
    );
    return {
      label: "Checkout",
      repository,
      remote,
      ...(ambiguous && { ambiguousRemote: true }),
      revision,
      ref: refs.join(", ") || undefined
    };
  });
  for (const action of actions) {
    const scm = action.revision;
    if (
      action._class !== "jenkins.scm.api.SCMRevisionAction" ||
      !isPlainRecord(scm) ||
      scm._class !== "org.jenkinsci.plugins.github_branch_source.PullRequestSCMRevision"
    )
      continue;
    const head = isPlainRecord(scm.head) ? scm.head : {};
    const pull = fullGitRevision(scm.pullHash);
    const merge = fullGitRevision(scm.mergeHash);
    const number =
      typeof head.number === "number" && Number.isSafeInteger(head.number) && head.number > 0
        ? ` #${head.number}`
        : "";
    const label = `Pull request${number}`;
    const host = checkouts.length === 1 ? rows[0].repository?.split("/")[0] : undefined;
    const source = verifiedPullSource(details, host, head, pull);
    rows.push({
      label: `${label} source`,
      revision: pull,
      repository: source,
      ref: trimToUndefined(head.sourceBranch) ?? trimToUndefined(head.name)
    });
    if (merge) rows.push({ label: `${label} merge`, revision: merge });
  }
  return rows;
}

function addEditedPaths(paths: Map<string, string>, item: JenkinsChangeSetItem) {
  if (Array.isArray(item.paths)) {
    for (const change of item.paths) {
      const path = change?.file;
      if (typeof path !== "string" || !path) continue;
      const type = trimToUndefined(change.editType);
      paths.set(path, type ? `${type}  ${path}` : path);
    }
  }
}

function files(item: JenkinsChangeSetItem): string[] | undefined {
  if (!Array.isArray(item.paths) && !Array.isArray(item.affectedPaths)) return;
  const paths = new Map<string, string>();
  if (Array.isArray(item.affectedPaths)) {
    for (const path of item.affectedPaths)
      if (typeof path === "string" && path) paths.set(path, path);
  }
  addEditedPaths(paths, item);
  return [...paths.values()];
}

function extractChange(
  item: JenkinsChangeSetItem,
  set: ReturnType<typeof remoteEvidence>
): Revision {
  const direct = remoteEvidence(item);
  const conflicting = set.repository && direct.repository && set.repository !== direct.repository;
  const repository =
    set.ambiguous || direct.ambiguous || conflicting
      ? undefined
      : (direct.repository ?? set.repository);
  const id = trimToUndefined(item.commitId) ?? trimToUndefined(item.id);
  return {
    revision: fullGitRevision(id) ?? id,
    repository,
    ...((set.ambiguous || direct.ambiguous || conflicting) && { ambiguousRemote: true }),
    message: trimToUndefined(item.comment) ?? trimToUndefined(item.msg),
    hasComment: typeof item.comment === "string",
    author: trimToUndefined(item.author?.fullName),
    files: files(item)
  };
}

function changeSets(details: JenkinsBuildDetails) {
  const sets: JenkinsChangeSet[] = [];
  if (details.changeSet != null) {
    const single = details.changeSet;
    const mirrored =
      Array.isArray(details.changeSets) &&
      details.changeSets.some(
        (set) =>
          set === single ||
          (set?.items?.length === single.items?.length &&
            JSON.stringify(set) === JSON.stringify(single))
      );
    if (!mirrored) sets.push(single);
  }
  if (Array.isArray(details.changeSets)) for (const set of details.changeSets) sets.push(set);
  return sets;
}

function hasChangeData(item: JenkinsChangeSetItem) {
  if (!item || typeof item !== "object" || Array.isArray(item)) return false;
  return Boolean(
    trimToUndefined(item.commitId) ||
      trimToUndefined(item.id) ||
      trimToUndefined(item.msg) ||
      trimToUndefined(item.comment) ||
      trimToUndefined(item.author?.fullName) ||
      item.paths ||
      item.affectedPaths
  );
}

function mergeDuplicate(byKey: Map<string, Revision>, entry: Revision, index: number) {
  if (entry.revision) {
    const key = JSON.stringify([
      entry.repository ?? index,
      entry.ambiguousRemote,
      entry.revision,
      entry.message,
      entry.author
    ]);
    const prior = byKey.get(key);
    if (prior) {
      if (entry.files?.length) prior.files = [...new Set([...(prior.files ?? []), ...entry.files])];
      return true;
    }
    byKey.set(key, entry);
  }
  return false;
}

/** Keep entries without IDs distinct. Jenkins can mirror a single changelog
 * through both changeSet and changeSets. Preserve distinct repository evidence. */
function collectChanges(details: JenkinsBuildDetails) {
  const sets = changeSets(details);
  let partial = details.changeSets != null && !Array.isArray(details.changeSets);
  let available = Array.isArray(details.changeSets);

  const byKey = new Map<string, Revision>();
  const entries: Revision[] = [];
  const keys: string[] = [];
  for (const [index, set] of sets.entries()) {
    if (set?.truncated === true) partial = true;
    if (!Array.isArray(set?.items)) {
      partial = true;
      continue;
    }
    available = true;
    const remote = remoteEvidence(set);
    for (const item of set.items) {
      if (!hasChangeData(item)) {
        partial = true;
        continue;
      }
      const entry = extractChange(item, remote);
      if (mergeDuplicate(byKey, entry, index)) continue;
      // Both projections include msg. The detailed projection may also
      // include a different multiline comment, so match on shared fields.
      keys.push(
        JSON.stringify([
          entry.repository ?? index,
          entry.ambiguousRemote,
          entry.revision,
          trimToUndefined(item.msg),
          entry.author
        ])
      );
      entries.push(entry);
    }
  }
  return { entries, keys, partial, available };
}

type Changelog = ReturnType<typeof collectChanges>;

// Match occurrences independently within each checkout, including ID-less
// records. More commits overall cannot establish completeness.
function missingEntries(incoming: Changelog, known: Changelog) {
  return missingIndices(incoming.keys, known.keys);
}

function missingIndices(incoming: string[], known: string[]) {
  const counts = new Map<string, number>();
  for (const key of incoming) counts.set(key, (counts.get(key) ?? 0) + 1);
  const missing: number[] = [];
  for (const [i, key] of known.entries()) {
    const count = counts.get(key) ?? 0;
    if (count) counts.set(key, count - 1);
    else missing.push(i);
  }
  return missing;
}

/** A later checkout cannot invalidate an earlier independent checkout.
 * Retain occurrences across projections, even for two forks at one SHA. */
export function reconcileCheckouts(currentSources: Checkout[], earlierSources: Checkout[]) {
  // The reduced projection omits branch names. Match each repository
  // and SHA independently, and only if unique on both sides.
  const checkouts = (rows: Checkout[]) => rows.filter((row) => row.label === "Checkout");
  const pair = (row: Checkout) => JSON.stringify([row.repository, row.revision]);
  const unique = (sources: Checkout[]) => {
    const pairs = new Map<string, Checkout | undefined>();
    for (const row of checkouts(sources)) {
      if (!row.repository || !row.revision) continue;
      const key = pair(row);
      pairs.set(key, pairs.has(key) ? undefined : row);
    }
    return pairs;
  };
  const currentPairs = unique(currentSources);
  const earlierPairs = unique(earlierSources);
  const fill = (row: Checkout) => {
    if (row.label !== "Checkout" || row.ref) return row;
    const key = pair(row);
    const next = currentPairs.get(key);
    const prior = earlierPairs.get(key);
    const ref = next && prior && (next.ref ?? prior.ref);
    return ref ? { ...row, ref } : row;
  };
  const incoming = currentSources.map(fill);
  const known = earlierSources.map(fill);
  const key = (source: Checkout) =>
    JSON.stringify([
      source.repository,
      source.ambiguousRemote,
      source.revision,
      source.label,
      source.ref
    ]);
  // A PR source repository is inferred from the checkout host. Recheck
  // that assumption against the union, including omitted checkout actions.
  const checkoutKeys = (sources: Checkout[]) => checkouts(sources).map(key);
  const observed = checkoutKeys(incoming);
  const retained = missingIndices(observed, checkoutKeys(known));
  const multiple = observed.length + retained.length !== 1;
  const pullKey = (s: Checkout) => JSON.stringify([s.label, s.ref, s.revision]);
  const candidates = new Map<string, string | undefined>();
  for (const source of [...incoming, ...known]) {
    if (!source.label.endsWith(" source")) continue;
    const identity = pullKey(source);
    const disputed = candidates.has(identity) && candidates.get(identity) !== source.repository;
    candidates.set(identity, multiple || disputed ? undefined : source.repository);
  }
  const reassess = (source: Checkout) =>
    source.label.endsWith(" source")
      ? { ...source, repository: candidates.get(pullKey(source)) }
      : source;
  const current = incoming.map(reassess);
  const earlier = known.map(reassess);
  const missing = missingIndices(current.map(key), earlier.map(key));
  return { sources: current.concat(missing.map((i) => earlier[i])), partial: missing.length > 0 };
}

function appendMissing(incoming: Changelog, known: Changelog, indices: number[]) {
  for (const i of indices) {
    incoming.entries.push(known.entries[i]);
    incoming.keys.push(known.keys[i]);
  }
  incoming.available ||= known.available;
}

function occurrences(keys: string[]) {
  const groups = new Map<string, number[]>();
  for (const [index, key] of keys.entries()) {
    const indexes = groups.get(key);
    if (indexes) indexes.push(index);
    else groups.set(key, [index]);
  }
  return groups;
}

// Reconcile the most specific occurrences first. A short summary cannot
// consume a rich record that a later row identifies by its comment or files.
function reconcileGroup(
  incoming: Changelog,
  previous: Changelog,
  indexes: number[],
  known: number[]
) {
  const pending = new Set(indexes);
  const remaining = new Set(known);
  // Match exact rows first, then subsets in both directions. A response
  // can add files to a comment or omit them again. Never join two rows
  // whose rich fields disagree or which share no identifying detail.
  const match = (enrich: boolean, comment: boolean, files: boolean) => {
    if (!remaining.size || !pending.size) return;
    const candidates = new Map<string, number[]>();
    const signature = (row: Revision) =>
      JSON.stringify([comment && row.message, files && row.files]);
    const rich = enrich ? incoming : previous;
    const brief = enrich ? previous : incoming;
    const pool = enrich ? pending : remaining;
    const requests = enrich ? remaining : pending;
    function indexCandidates() {
      for (const index of [...pool].reverse()) {
        const row = rich.entries[index];
        if ((comment && !row.hasComment) || (files && !row.files)) continue;
        const key = signature(row);
        const group = candidates.get(key);
        if (group) group.push(index);
        else candidates.set(key, [index]);
      }
    }
    indexCandidates();
    for (const index of requests) {
      const row = brief.entries[index];
      if (!!row.hasComment !== comment || !!row.files !== files) continue;
      const matched = candidates.get(signature(row))?.pop();
      if (matched === undefined) continue;
      if (!enrich) incoming.entries[index] = { ...previous.entries[matched] };
      requests.delete(index);
      pool.delete(matched);
    }
  };
  for (const [comment, files] of [
    [true, true],
    [true, false],
    [false, true],
    [false, false]
  ]) {
    match(false, comment, files);
    match(true, comment, files);
  }
  return remaining;
}

function fillCommit(entry: Revision, known: Revision) {
  if (!entry.hasComment && known.hasComment) {
    entry.message = known.message;
    entry.hasComment = true;
  }
  entry.files ??= known.files;
}

function retainCommitDetails(incoming: Changelog, previous: Changelog) {
  const current = occurrences(incoming.keys);
  const missing = new Set<number>();
  for (const [key, knownIndexes] of occurrences(previous.keys)) {
    const indexes = current.get(key) ?? [];
    if (!indexes.length) {
      for (const index of knownIndexes) missing.add(index);
      continue;
    }
    if (
      indexes.length !== 1 ||
      knownIndexes.length !== 1 ||
      !incoming.entries[indexes[0]].revision
    ) {
      for (const index of reconcileGroup(incoming, previous, indexes, knownIndexes))
        missing.add(index);
      continue;
    }
    const entry = incoming.entries[indexes[0]];
    const known = previous.entries[knownIndexes[0]];
    fillCommit(entry, known);
  }
  return previous.keys.flatMap((_, index) => (missing.has(index) ? [index] : []));
}

function checkoutOwners(checkouts: Checkout[]) {
  const owners = new Map<string, string | null>();
  for (const { revision, repository } of checkouts) {
    if (!revision) continue;
    owners.set(
      revision,
      owners.has(revision) && owners.get(revision) !== repository ? null : (repository ?? null)
    );
  }
  return owners;
}

function isSummaryPlaceholder(row: Revision) {
  return !row.repository && !row.ambiguousRemote && !row.hasComment && !row.files;
}

// Only replace a reduced summary placeholder when an unambiguous
// detailed occurrence supplies the very same commit and repository.
// Never transfer a message or file list across repository identities.
function alignSummary(summary: Changelog, detailed: Changelog, checkouts: Checkout[]) {
  const repositories = new Set(checkouts.map((row) => row.repository));
  const owners = checkoutOwners(checkouts);
  if (
    !summary.entries.some((row) => !row.repository && row.revision && !row.ambiguousRemote) ||
    !detailed.entries.some((row) => row.repository && repositories.has(row.repository))
  )
    return summary;
  const unique = (list: Changelog) => {
    const positions = new Map<string, number>();
    for (const [index, { revision }] of list.entries.entries()) {
      if (revision) positions.set(revision, positions.has(revision) ? -1 : index);
    }
    return positions;
  };
  const candidates = unique(detailed);
  const aligned = { ...summary, entries: summary.entries.slice(), keys: summary.keys.slice() };
  for (const [sha, index] of unique(summary)) {
    if (index < 0 || !fullGitRevision(sha)) continue;
    const row = summary.entries[index];
    if (!isSummaryPlaceholder(row)) continue;
    const match = candidates.get(sha);
    if (match === undefined || match < 0) continue;
    const repository = detailed.entries[match].repository;
    if (
      !repository ||
      !repositories.has(repository) ||
      (owners.has(sha) && owners.get(sha) !== repository) ||
      detailed.keys[match] !== JSON.stringify([repository, undefined, sha, row.message, row.author])
    )
      continue;
    aligned.keys[index] = detailed.keys[match];
    aligned.entries[index] = { ...detailed.entries[match] };
  }
  return aligned;
}

export function buildChangelog(
  details: JenkinsBuildDetails,
  summary?: JenkinsBuildDetails,
  previous?: Changelog,
  sources?: Checkout[]
) {
  let incoming = collectChanges(details);
  // A server can silently omit pages. Check prior observations before
  // supplementing with the shorter, less detailed initial projection.
  const checkouts = sources?.filter((row) => row.label === "Checkout");
  if (previous) {
    const prior = checkouts?.length ? alignSummary(previous, incoming, checkouts) : previous;
    if (checkouts?.length) incoming = alignSummary(incoming, previous, checkouts);
    const missed = retainCommitDetails(incoming, prior);
    incoming.partial ||= missed.length > 0;
    appendMissing(incoming, prior, missed);
  }
  if (!summary) return incoming;
  const brief = collectChanges(summary);
  const known = checkouts?.length ? alignSummary(brief, incoming, checkouts) : brief;
  const missing = missingEntries(incoming, known);
  incoming.partial ||= known.partial || missing.length > 0;
  appendMissing(incoming, known, missing);
  return incoming;
}

export function commitWebUrl(repository: string, revision: string): string | undefined {
  if (!fullGitRevision(revision) || !/^[\w.-]+(?:\/[\w.-]+)+$/.test(repository)) return;
  const [host, ...parts] = repository.split("/");
  if (parts.length < 2 || parts.some((segment) => segment === "." || segment === "..")) return;
  if (host === "github.com" && parts.length === 2)
    return `https://${repository}/commit/${revision}`;
  if (host === "gitlab.com") return `https://${repository}/-/commit/${revision}`;
  if (host === "bitbucket.org" && parts.length === 2)
    return `https://${repository}/commits/${revision}`;
  return;
}
