import { randomUUID } from "node:crypto";
import { posix } from "node:path";
import * as vscode from "vscode";
import { fullGitRevision } from "../jenkins/JenkinsRevisionEvidence";
import { isUriOpenInTabs } from "../ui/PreviewLifecycle";
import { isGitFileMode, isGitPath } from "./GitComparisonFiles";
import type { GitFile } from "./GitComparisonTypes";
import { LIMITS } from "./GitLimits";
import type { GitReader } from "./LocalGit";

export class HistoricalDiffError extends Error {}

type Entry = NonNullable<GitFile["before"]>;
interface Side {
  path: string;
  entry?: Entry;
  size?: number;
}

async function inspect(reader: GitReader, path: string, entry?: Entry): Promise<Side> {
  // A gitlink's object belongs to a separate repository. Never follow it.
  if (!entry || entry.mode === "160000") return { path, entry };
  if ((await reader.read("cat-file", "-t", entry.oid)).trim() !== "blob")
    throw new HistoricalDiffError("The historical file is unavailable locally.");
  const value = (await reader.read("cat-file", "-s", entry.oid)).trim();
  const size = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(size))
    throw new HistoricalDiffError("Git could not determine the historical file size.");
  return { path, entry, size };
}

async function contents(reader: GitReader, side: Side): Promise<string | undefined> {
  if (!side.entry || side.size === 0) return "";
  const bytes = await reader.bytes("cat-file", "blob", side.entry.oid);
  if (bytes.length !== side.size)
    throw new HistoricalDiffError("The historical file did not match its reported size.");
  if (bytes.includes(0)) return;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return;
  }
}

function displayPath(path: string) {
  return path.replaceAll("\n", "\\n").replaceAll("\r", "\\r").replaceAll("\t", "\\t");
}

function metadata(side: Side, reason: string) {
  const { path, entry, size } = side;
  const lines = [reason, `Path: ${displayPath(path)}`, `Present: ${entry ? "yes" : "no"}`];
  if (entry) {
    lines.push(`Mode: ${entry.mode}`);
    if (entry.mode === "160000") lines.push(`Submodule commit: ${entry.oid}`);
    else lines.push(`Blob: ${entry.oid}`, `Size: ${size} bytes`);
  }
  return lines.join("\n");
}

async function snapshots(reader: GitReader, sides: Side[], binary: boolean, sameBlob: boolean) {
  let reason: string | undefined;
  if (sides.some((side) => side.entry?.mode === "160000")) reason = "Submodule comparison";
  else if (binary) reason = "Binary file";
  else if (sides.some((side) => side.size !== undefined && side.size > LIMITS.blob))
    throw new HistoricalDiffError("A historical file exceeds the 2 MiB text diff limit.");
  else {
    const first = contents(reader, sides[0]);
    const [left, right] = await Promise.all([first, sameBlob ? first : contents(reader, sides[1])]);
    if (left !== undefined && right !== undefined) return { left, right, metadataOnly: false };
    reason = "Binary file or unsupported text encoding";
  }
  return {
    left: metadata(sides[0], reason),
    right: metadata(sides[1], reason),
    metadataOnly: true
  };
}

function documentUri(scheme: string, role: string, side: Side, metadataOnly: boolean) {
  const name = posix
    .basename(side.path)
    .replace(/[^\w.-]/g, "_")
    .slice(-200);
  const suffix = metadataOnly || side.entry?.mode === "120000" ? ".txt" : "";
  return vscode.Uri.from({ scheme, path: `/${role}/${name}${suffix}` });
}

function label(side: Side, revision: string, modeChange: boolean) {
  const { entry, path } = side;
  const detail = !entry
    ? "absent"
    : entry.mode === "120000"
      ? "symlink"
      : modeChange
        ? entry.mode
        : "";
  return `${displayPath(path)} (${revision.slice(0, 12)}${detail ? `, ${detail}` : ""})`;
}

// Bound retained snapshots even when users pin many diff tabs across panels.
const MAX_OPEN_DIFFS = 16;
let openDiffs = 0;

async function showDiff(
  left: vscode.Uri,
  right: vscode.Uri,
  title: string,
  before: string,
  after: string
) {
  if (openDiffs >= MAX_OPEN_DIFFS)
    throw new HistoricalDiffError("Close a historical diff before opening another.");
  const docs = new Map([
    [left.toString(), before],
    [right.toString(), after]
  ]);
  const provider = vscode.workspace.registerTextDocumentContentProvider(left.scheme, {
    provideTextDocumentContent: (uri) => docs.get(uri.toString())
  });
  openDiffs++;
  let opened = false;
  // Document close events also fire on language changes. Keep the snapshots while
  // either side has a tab, even if the original Build Compare panel is closed.
  const tabs = vscode.window.tabGroups.onDidChangeTabs((event) => {
    if (opened && event.closed.length) releaseIfUnused();
  });
  function release() {
    tabs.dispose();
    provider.dispose();
    docs.clear();
    openDiffs--;
  }
  function releaseIfUnused() {
    if (!isUriOpenInTabs(left) && !isUriOpenInTabs(right)) release();
  }
  try {
    await vscode.commands.executeCommand("vscode.diff", left, right, title, { preview: true });
    opened = true;
    releaseIfUnused();
  } catch {
    release();
    throw new HistoricalDiffError("VS Code could not open the historical diff.");
  }
}

function validEntry(entry: Entry | undefined, revision: string) {
  return (
    !entry ||
    (fullGitRevision(entry.oid) &&
      entry.oid.length === revision.length &&
      isGitFileMode(entry.mode))
  );
}

export async function openHistoricalDiff(
  reader: GitReader,
  file: GitFile,
  baseline: string,
  target: string
): Promise<void> {
  reader.check();
  const original = file.oldPath ?? file.path;
  if (
    !fullGitRevision(baseline) ||
    !fullGitRevision(target) ||
    !isGitPath(original) ||
    !isGitPath(file.path) ||
    !validEntry(file.before, baseline) ||
    !validEntry(file.after, target) ||
    (file.status === "added") !== !file.before ||
    (file.status === "deleted") !== !file.after
  )
    throw new HistoricalDiffError("The historical file reference is invalid.");
  const sameBlob =
    !!file.before &&
    file.before.oid === file.after?.oid &&
    file.before.mode !== "160000" &&
    file.after.mode !== "160000";
  const first = inspect(reader, original, file.before);
  const [before, after] = await Promise.all([
    first,
    sameBlob
      ? first.then(({ size }) => ({ path: file.path, entry: file.after, size }))
      : inspect(reader, file.path, file.after)
  ]);
  const { left, right, metadataOnly } = await snapshots(
    reader,
    [before, after],
    !!file.binary,
    sameBlob
  );
  const scheme = `jenkins-diff-${randomUUID()}`;
  const changed = !!file.before && !!file.after && file.before.mode !== file.after.mode;
  reader.check();
  await showDiff(
    documentUri(scheme, "baseline", before, metadataOnly),
    documentUri(scheme, "target", after, metadataOnly),
    `${label(before, baseline, changed)} → ${label(after, target, changed)}`,
    left,
    right
  );
}
