import { fullGitRevision } from "../jenkins/JenkinsRevisionEvidence";
import type { GitComparison, GitFile } from "./GitComparisonTypes";
import { LIMITS } from "./GitLimits";
import type { GitReader } from "./LocalGit";

const RENAME_LIMIT = 1000;
const STATUS = { A: "added", D: "deleted", M: "modified", T: "typeChanged", R: "renamed" } as const;
// Object IDs of "blob 0\0" in SHA-1 and SHA-256 repositories.
const EMPTY_BLOBS = new Set([
  "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391",
  "473a0f4c3be8a93681a267e3b1e9a7dcda1185436fe141f7749120a303721813"
]);

// Git names may contain tabs and newlines. Reject other ASCII control characters.
function hasUnsafeControl(path: string) {
  for (let i = 0; i < path.length; i++) {
    const code = path.charCodeAt(i);
    if (code === 127 || (code < 32 && code !== 9 && code !== 10)) return true;
  }
  return false;
}

/** Git paths are opaque repository-relative names. Never normalize them as local paths. */
export function isGitPath(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    !value ||
    value.length > 4096 ||
    /^[a-z]:/i.test(value) ||
    value.includes("\\") ||
    hasUnsafeControl(value)
  )
    return false;
  const parts = value.split("/");
  return parts.length <= 128 && parts.every((part) => part && part !== "." && part !== "..");
}

export function isGitFileMode(mode: string): boolean {
  return ["100644", "100755", "120000", "160000"].includes(mode);
}

function invalid(): never {
  throw new Error("Invalid Git file difference.");
}

function side(mode: string, oid: string, absent: boolean) {
  if (absent) {
    if (mode !== "000000" || !/^0+$/.test(oid)) invalid();
    return undefined;
  }
  if (!isGitFileMode(mode) || !fullGitRevision(oid) || /^0+$/.test(oid)) invalid();
  return { oid, mode };
}

function rawFile(header: string, next: () => string, hashLength: number): GitFile {
  const fields = header.slice(1).split(" ");
  const [oldMode, newMode, oldId, newId, code] = fields;
  if (
    fields.length !== 5 ||
    oldId.length !== hashLength ||
    newId.length !== hashLength ||
    !/^(?:[ADMT]|R(?:0\d{2}|100))$/.test(code)
  )
    invalid();
  const status = STATUS[code[0] as keyof typeof STATUS];
  const before = side(oldMode, oldId, status === "added");
  const after = side(newMode, newId, status === "deleted");
  const oldPath = status === "renamed" ? next() : undefined;
  const path = next();
  if (!isGitPath(path) || (oldPath !== undefined && (!isGitPath(oldPath) || oldPath === path)))
    invalid();
  return {
    status,
    path,
    oldPath,
    before,
    after,
    ...(EMPTY_BLOBS.has((after ?? before)?.oid ?? "") && { empty: true })
  };
}

function parseStats(row: GitFile, next: () => string) {
  const fields = /^(\d+|-)\t(\d+|-)\t(.*)$/s.exec(next());
  if (!fields) invalid();
  const [, added, removed, path] = fields;
  if (
    row.oldPath === undefined
      ? path !== row.path
      : path || next() !== row.oldPath || next() !== row.path
  )
    invalid();
  if (added === "-" && removed === "-") {
    row.binary = true;
  } else {
    row.additions = Number(added);
    row.deletions = Number(removed);
    if (!Number.isSafeInteger(row.additions) || !Number.isSafeInteger(row.deletions)) invalid();
  }
}

function fileNotices(fileCount: number, added: number, deleted: number, binary: number) {
  const notices: string[] = [];
  if (binary) notices.push("Line counts exclude binary files.");
  if (fileCount > LIMITS.files)
    notices.push(
      `Showing the first ${LIMITS.files} of ${fileCount} changed files. Search and filters cover the displayed files.`
    );
  if (added * deleted > RENAME_LIMIT ** 2)
    notices.push(
      "Rename detection was bounded. Some renames may appear as additions and deletions."
    );
  return notices;
}

// One Git invocation emits all raw records, then numstats in the same order.
// Require an exact path match before assigning line counts to either side.
export function parseGitFiles(
  data: Buffer,
  hashLength: number
): Pick<GitComparison, "files" | "fileCount" | "additions" | "deletions" | "notices"> {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(data);
  let cursor = 0;
  const next = () => {
    const end = text.indexOf("\0", cursor);
    if (end < 0) invalid();
    const token = text.slice(cursor, end);
    cursor = end + 1;
    return token;
  };
  const rows: GitFile[] = [];
  let added = 0;
  let deleted = 0;
  while (text[cursor] === ":") {
    const row = rawFile(next(), next, hashLength);
    rows.push(row);
    if (row.status === "added") added++;
    if (row.status === "deleted") deleted++;
  }
  let additions = 0;
  let deletions = 0;
  let binary = 0;
  for (const row of rows) {
    parseStats(row, next);
    additions += row.additions ?? 0;
    deletions += row.deletions ?? 0;
    if (row.binary) binary++;
  }
  if (
    cursor !== text.length ||
    !Number.isSafeInteger(additions) ||
    !Number.isSafeInteger(deletions)
  )
    invalid();
  return {
    files: rows.slice(0, LIMITS.files),
    fileCount: rows.length,
    notices: fileNotices(rows.length, added, deleted, binary),
    ...((!binary || binary < rows.length) && { additions, deletions })
  };
}

export async function compareTrees(reader: GitReader, baseline: string, target: string) {
  const data = await reader.bytes(
    `--attr-source=${target}`,
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--no-color",
    "--ignore-submodules=none",
    "--submodule=short",
    "--no-abbrev",
    "--no-relative",
    "--raw",
    "--numstat",
    "-z",
    "--find-renames=50%",
    `-l${RENAME_LIMIT}`,
    baseline,
    target,
    "--"
  );
  return parseGitFiles(data, baseline.length);
}
