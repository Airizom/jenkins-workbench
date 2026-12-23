import { randomUUID } from "node:crypto";
import * as vscode from "vscode";
import { localRevisionRepositories, openLocalRevision } from "../../../git/LocalRevision";
import {
  buildChangelog,
  type Checkout,
  commitWebUrl,
  type Revision,
  reconcileCheckouts,
  sourceCheckouts
} from "../../../jenkins/changesets/BuildSource";
import type { JenkinsChangesetViewModel } from "../../../jenkins/changesets/JenkinsChangesetViewModel";
import { fullGitRevision } from "../../../jenkins/JenkinsRevisionEvidence";
import type { JenkinsBuildDetails } from "../../../jenkins/types";
import {
  CHANGE_PAGE_SIZE,
  type ChangeRow,
  type ChangesModel,
  type ChangesRequest,
  type RevisionAction,
  SOURCE_PAGE_SIZE
} from "../shared/Changes";
import type { InspectionContext } from "./InspectionContext";

const MESSAGE_CHUNK = 8192;
const FILE_PAGE = 25;

function clip(text: string | undefined, limit: number) {
  return text && text.length > limit ? `${text.slice(0, limit)}…` : text;
}

export function hasChanges(details: JenkinsBuildDetails): boolean {
  if (sourceCheckouts(details).length > 0) return true;
  const present = (set: JenkinsBuildDetails["changeSet"]) =>
    Boolean(set?.truncated || (Array.isArray(set?.items) && set.items.length));
  return (
    present(details.changeSet) ||
    (Array.isArray(details.changeSets) && details.changeSets.some(present))
  );
}

export interface ChangesSnapshot {
  sources: Checkout[];
  changes: ReturnType<typeof buildChangelog>;
  hydrated?: boolean;
}

export function summarizeChanges(
  details: JenkinsBuildDetails,
  previous?: ChangesSnapshot
): ChangesSnapshot {
  const checkouts = reconcileCheckouts(sourceCheckouts(details), previous?.sources ?? []);
  const changes = buildChangelog(details, undefined, previous?.changes, checkouts.sources);
  changes.partial ||= checkouts.partial;
  return { sources: checkouts.sources, changes };
}

export function changesPreview(
  details: JenkinsBuildDetails,
  snapshot?: ChangesSnapshot
): {
  items: JenkinsChangesetViewModel[];
  overflow: number;
  partial: boolean;
  available: boolean;
} {
  const { entries, partial, available } = snapshot?.changes ?? buildChangelog(details);
  const items = entries.slice(0, 20).map((entry) => ({
    message: clip(entry.message, 512) ?? "Commit",
    author: clip(entry.author, 160) ?? "Unknown author",
    commitId: clip(entry.revision, 128)
  }));
  return { items, partial, available, overflow: entries.length - items.length };
}

function groupEntries(entries: Revision[]) {
  const groups = new Map<string | undefined, Revision[]>();
  for (const entry of entries) {
    const group = groups.get(entry.repository);
    if (group) group.push(entry);
    else groups.set(entry.repository, [entry]);
  }
  return [...groups.values()].flat();
}

function indexRevisions(sources: Checkout[], entries: Revision[]) {
  const exact = new Map<string, Revision | null>();
  const bySha = new Map<string, Revision | null>();
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const { revision } of sources) {
    if (!revision) continue;
    if (seen.has(revision)) repeated.add(revision);
    seen.add(revision);
  }
  for (const entry of entries) {
    const { repository, revision } = entry;
    if (!revision) continue;
    bySha.set(revision, bySha.has(revision) ? null : entry);
    if (repository) {
      const key = `${repository}:${revision}`;
      exact.set(key, exact.has(key) ? null : entry);
    }
  }
  return { exact, bySha, repeated };
}

function addCheckoutMetadata(sources: Checkout[], entries: Revision[]) {
  const { exact, bySha, repeated } = indexRevisions(sources, entries);
  for (const source of sources) {
    const { repository, revision } = source;
    if (!revision || source.ambiguousRemote) continue;
    const match = repository ? exact.get(`${repository}:${revision}`) : undefined;
    const entry = match ?? (repeated.has(revision) ? undefined : bySha.get(revision));
    if (!entry || entry.ambiguousRemote || (entry.repository && repository !== entry.repository))
      continue;
    source.author = entry.author;
    source.message = entry.message;
    source.files = entry.files;
  }
}

function pageIndex(requested: number | undefined, total: number, size: number) {
  return Math.min(requested ?? 0, Math.max(0, Math.ceil(total / size) - 1));
}

function expand(entry: Revision, targetId: string, chunk: number): ChangesModel["expanded"] {
  const message = entry.message ?? "";
  const files = entry.files ?? [];
  const chunks = Math.max(
    1,
    Math.ceil(message.length / MESSAGE_CHUNK),
    Math.ceil(files.length / FILE_PAGE)
  );
  if (chunk >= chunks) return;
  return {
    targetId,
    chunk,
    chunks,
    message: message.slice(chunk * MESSAGE_CHUNK, (chunk + 1) * MESSAGE_CHUNK),
    files: files
      .slice(chunk * FILE_PAGE, (chunk + 1) * FILE_PAGE)
      .map((file) => clip(file, 4096) ?? "")
  };
}

export class ChangesSection {
  private readonly targets = new Map<string, { entry: Revision; actions: RevisionAction[] }>();
  private local: ReadonlySet<string> = new Set();
  private sources: Checkout[] = [];
  private entries?: Revision[];
  private model?: ChangesModel;
  private warning?: string;
  private status: ChangesModel["status"] = "unavailable";

  constructor(
    private readonly ctx: InspectionContext,
    private snapshot: ChangesSnapshot = summarizeChanges(ctx.details),
    private readonly onChange?: (snapshot: ChangesSnapshot) => void
  ) {}

  async handle(request: ChangesRequest, signal: AbortSignal): Promise<ChangesModel | undefined> {
    this.ctx.assertCurrent();
    signal.throwIfAborted();
    if (request.kind === "load") {
      if (!this.entries || request.refresh) await this.load(signal, request.refresh);
      this.ctx.assertCurrent();
      signal.throwIfAborted();
      return this.page(request);
    }
    const target = this.targets.get(request.targetId);
    if (!target || !this.model) return;
    if (request.kind === "expand") {
      const expanded = expand(target.entry, request.targetId, request.chunk);
      if (expanded) return { ...this.model, expanded };
      return;
    }
    if (!target.actions.includes(request.action)) return;
    await this.openRevision(target.entry, request.action, signal);
    return;
  }
  private async openRevision(
    { repository, revision }: Revision,
    action: RevisionAction,
    signal: AbortSignal
  ) {
    if (!revision) return;
    if (action === "copy") {
      await vscode.env.clipboard.writeText(revision);
      return;
    }
    if (!repository || !fullGitRevision(revision)) return;
    if (action === "web") {
      const url = commitWebUrl(repository, revision);
      if (url) await vscode.env.openExternal(vscode.Uri.parse(url));
      return;
    }
    await openLocalRevision(repository, revision, action, () => this.ctx.assertCurrent(), signal);
    return;
  }

  private async readChanges(signal: AbortSignal) {
    let { sources, changes } = this.snapshot;
    const response = await this.ctx.read("changes", signal);
    const checkouts = reconcileCheckouts(sourceCheckouts(response), sources);
    sources = checkouts.sources;
    if (response.changeSet != null || Array.isArray(response.changeSets)) {
      changes = buildChangelog(response, this.ctx.details, this.snapshot.changes, sources);
    } else if (changes.available) {
      changes = { ...changes, partial: true };
    }
    if (checkouts.partial) changes = { ...changes, partial: true };
    return { sources, changes };
  }

  private async load(signal: AbortSignal, refresh = false) {
    let { sources, changes } = this.snapshot;
    let refreshed = false;
    let warning: string | undefined;
    // Expensive paths and full commit messages are requested once on tab activation.
    if (
      refresh ||
      (!this.snapshot.hydrated && (changes.entries.length || !changes.available || changes.partial))
    ) {
      try {
        ({ sources, changes } = await this.readChanges(signal));
        refreshed = true;
      } catch {
        signal.throwIfAborted();
        warning = "Could not load detailed changes. File information may be unavailable.";
      }
    }
    this.ctx.assertCurrent();
    signal.throwIfAborted();
    const local =
      sources.some((entry) => entry.repository) || changes.entries.some((entry) => entry.repository)
        ? await localRevisionRepositories().catch(() => new Set<string>())
        : new Set<string>();
    this.ctx.assertCurrent();
    signal.throwIfAborted();
    if (refreshed) {
      this.snapshot = { sources, changes, hydrated: true };
      this.onChange?.(this.snapshot);
    }
    sources = sources.map((source) => ({ ...source }));
    addCheckoutMetadata(sources, changes.entries);
    this.local = local;
    this.sources = sources;
    this.entries = groupEntries(changes.entries);
    this.warning = changes.partial
      ? "Jenkins returned an incomplete changelog. Counts reflect available changes."
      : warning;
    if (!changes.available) this.status = "unavailable";
    else if (this.warning) this.status = "partial";
    else this.status = this.entries.length ? "available" : "empty";
  }

  private row(entry: Revision): ChangeRow {
    const { revision, repository } = entry;
    const targetId = randomUUID();
    const actions: RevisionAction[] = [];
    if (revision && /^[\w.-]{1,128}$/.test(revision)) actions.push("copy");
    if (repository && revision && fullGitRevision(revision)) {
      if (commitWebUrl(repository, revision)) actions.push("web");
      if (this.local.has(repository)) actions.push("history", "files", "diff", "compare");
    }
    this.targets.set(targetId, { entry, actions });
    return {
      targetId,
      repository,
      revision: clip(revision, 128),
      author: clip(entry.author, 160),
      message: clip(entry.message?.split("\n", 1)[0], 180),
      fileCount: entry.files?.length ?? 0,
      expandable: Boolean(
        entry.files?.length || (entry.message?.length ?? 0) > 180 || entry.message?.includes("\n")
      ),
      actions
    };
  }

  private page(request: Extract<ChangesRequest, { kind: "load" }>) {
    const entries = this.entries ?? [];
    const query = request.query ?? "";
    const needle = query.trim().toLowerCase();
    const filtered = needle
      ? entries.filter((entry) =>
          [entry.revision, entry.author, entry.message].some((field) =>
            field?.toLowerCase().includes(needle)
          )
        )
      : entries;
    const page = pageIndex(request.page, filtered.length, CHANGE_PAGE_SIZE);
    const sourcePage = pageIndex(request.sourcePage, this.sources.length, SOURCE_PAGE_SIZE);
    this.targets.clear();
    this.model = {
      total: entries.length,
      matched: filtered.length,
      page,
      query,
      status: this.status,
      warning: this.warning,
      rows: filtered
        .slice(page * CHANGE_PAGE_SIZE, (page + 1) * CHANGE_PAGE_SIZE)
        .map((entry) => this.row(entry)),
      sourceCount: this.sources.length,
      sourcePage,
      sources: this.sources
        .slice(sourcePage * SOURCE_PAGE_SIZE, (sourcePage + 1) * SOURCE_PAGE_SIZE)
        .map((source) => ({
          ...this.row(source),
          label: source.label,
          ref: clip(source.ref, 512),
          remote: source.remote
        }))
    };
    return this.model;
  }
}
