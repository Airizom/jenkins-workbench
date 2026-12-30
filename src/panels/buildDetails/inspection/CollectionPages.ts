import { checkoutRepository } from "../../../jenkins/changesets/BuildSource";
import { PANEL_PAGE_SIZE } from "../../../jenkins/client/JenkinsBuildTreeBuilders";
import type { JenkinsBuildDetails, JenkinsChangeSet } from "../../../jenkins/types";

function sets(details: JenkinsBuildDetails): JenkinsChangeSet[] {
  return [
    details.changeSet,
    ...(Array.isArray(details.changeSets) ? details.changeSets : [])
  ].filter((set): set is JenkinsChangeSet => !!set && Array.isArray(set.items));
}

function checkoutKey(set: JenkinsChangeSet) {
  const repository = checkoutRepository(set);
  return repository ?? JSON.stringify([set.kind, set.repositoryUrl, set.remoteUrls]);
}

function uniqueIndices(values: string[]) {
  const found = new Map<string, number>();
  for (const [i, key] of values.entries()) found.set(key, found.has(key) ? -1 : i);
  return found;
}

function retainOrphans(first: JenkinsBuildDetails, rows: JenkinsChangeSet[], used: Set<number>) {
  // Preserve the original evidence on orphan pages. Never transplant
  // unattributed commits onto a guessed checkout.
  if (!Array.isArray(first.changeSets)) first.changeSets = [];
  for (const [i, row] of rows.entries()) {
    if (!used.has(i) && row.items?.length) first.changeSets.push({ ...row, truncated: true });
  }
}

// If a plugin drops or reorders one checkout, independently preserve the
// continuation for each unambiguous repository. Without an identity we can
// only match by position when the entire checkout layout is unchanged.
function appendChangePage(
  first: JenkinsBuildDetails,
  targets: JenkinsChangeSet[],
  rows: JenkinsChangeSet[]
) {
  const keys = targets.map(checkoutKey);
  const observed = rows.map(checkoutKey);
  const stable = keys.length === observed.length && keys.every((key, i) => key === observed[i]);
  const fallback = stable
    ? undefined
    : { original: uniqueIndices(keys), current: uniqueIndices(observed), used: new Set<number>() };
  function matchingIndex(target: JenkinsChangeSet, i: number) {
    if (!fallback) return i;
    const key = keys[i];
    if (checkoutRepository(target) && fallback.original.get(key) === i)
      return fallback.current.get(key);
    return undefined;
  }
  for (const [i, target] of targets.entries()) {
    const index = matchingIndex(target, i);
    if (fallback && index !== undefined) fallback.used.add(index);
    const row = index === undefined ? undefined : rows[index];
    if (row?.items) target.items?.push(...row.items);
    if (!stable || row?.truncated) target.truncated = true;
  }
  if (fallback) retainOrphans(first, rows, fallback.used);
}

function appendArtifacts(first: JenkinsBuildDetails, next: JenkinsBuildDetails) {
  if (!Array.isArray(next.artifacts)) throw new Error();
  first.artifacts?.push(...next.artifacts);
  if (next.artifactsTruncated) first.artifactsTruncated = true;
}

export async function readPages(
  section: "changes" | "artifacts",
  read: (offset: number) => Promise<JenkinsBuildDetails>,
  signal: AbortSignal
) {
  const first = await read(0);
  const artifacts = section === "artifacts";
  const targets = sets(first);
  const length = (page: JenkinsBuildDetails) =>
    artifacts
      ? (page.artifacts?.length ?? 0)
      : sets(page).reduce((max, set) => Math.max(max, set.items?.length ?? 0), 0);
  const contents = (page: JenkinsBuildDetails) =>
    JSON.stringify(artifacts ? page.artifacts : sets(page));
  const duplicatePage = (page: JenkinsBuildDetails, next: JenkinsBuildDetails) =>
    length(next) === PANEL_PAGE_SIZE && contents(next) === contents(page);
  function markIncomplete() {
    if (artifacts) first.artifactsTruncated = true;
    else for (const target of targets) target.truncated = true;
  }
  let page = first;
  for (let offset = PANEL_PAGE_SIZE; length(page) === PANEL_PAGE_SIZE; offset += PANEL_PAGE_SIZE) {
    try {
      signal.throwIfAborted();
      const next = await read(offset);
      // Some plugins ignore tree ranges. Never loop on a repeated full page.
      if (duplicatePage(page, next)) throw new Error();
      if (artifacts) appendArtifacts(first, next);
      else appendChangePage(first, targets, sets(next));
      page = next;
    } catch {
      signal.throwIfAborted();
      markIncomplete();
      break;
    }
  }
  return first;
}
