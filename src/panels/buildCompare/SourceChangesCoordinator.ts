import { randomUUID } from "node:crypto";
import * as vscode from "vscode";
import { compareRevisions } from "../../git/GitComparison";
import type { GitComparison, GitFile } from "../../git/GitComparisonTypes";
import type { GitRepository } from "../../git/GitExtensionApi";
import { LIMITS } from "../../git/GitLimits";
import { HistoricalDiffError, openHistoricalDiff } from "../../git/HistoricalDiff";
import {
  createGitReader,
  type LocalGit,
  LocalGitError,
  localGit,
  matchingRepositories,
  selectRepository
} from "../../git/LocalGit";
import { observeCheckouts } from "../../git/ObserveCheckouts";
import { commitWebUrl } from "../../jenkins/changesets/BuildSource";
import type { SourceRuns } from "./BuildCompareSourceRuns";
import {
  initialSourceModel,
  type SourceActionMessage,
  type SourceChangesModel,
  type SourceRepository,
  type SourceRequest,
  type SourceUpdateMessage
} from "./shared/SourceChanges";

interface Selection {
  git: LocalGit;
  clone: GitRepository;
  entry: SourceRepository;
  files: Map<string, GitFile>;
}

function present(result: GitComparison, selection: Selection) {
  const { entry, files } = selection;
  const identical = entry.baseline === entry.target;
  const count = (value: number | undefined, noun: string) =>
    value === undefined ? undefined : `${value.toLocaleString()} ${noun}${value === 1 ? "" : "s"}`;
  const summaryLabel = identical
    ? "Both builds tested the same Git revision. No commits or files changed."
    : [count(result.commitCount, "introduced commit"), count(result.fileCount, "changed file")]
        .filter(Boolean)
        .join(" · ");
  return {
    ...result,
    status: identical ? ("identical" as const) : ("available" as const),
    summaryLabel,
    commits: result.commits.map((commit) => ({
      ...commit,
      id: randomUUID(),
      web: !!commitWebUrl(entry.repository, commit.sha)
    })),
    files: result.files.map((file) => {
      const id = randomUUID();
      files.set(id, file);
      const { before, after, ...row } = file;
      const modeChange =
        before && after && before.mode !== after.mode
          ? `${before.mode} → ${after.mode}`
          : undefined;
      return { ...row, id, modeChange };
    })
  };
}

type TargetRequest = Extract<SourceRequest, { targetId: string }>;

/** One committed pair. Request generations are local to this panel revision. */
export class SourceChangesCoordinator {
  private model = initialSourceModel();
  private selection?: Selection;
  private operation?: AbortController;
  private action?: AbortController;
  private observer?: ReturnType<typeof observeCheckouts>;
  private disposed = false;
  private evidenceNotices: string[] = [];

  constructor(
    private readonly revision: number,
    private readonly runs: SourceRuns | undefined,
    private readonly current: () => boolean,
    private readonly post: (message: SourceUpdateMessage) => void
  ) {}

  dispose() {
    this.disposed = true;
    this.observer?.dispose();
    this.operation?.abort();
    this.cancelAction();
    this.selection = undefined;
  }

  cancelAction() {
    this.action?.abort();
  }

  get repository() {
    return this.selection?.entry.repository;
  }

  ready(preferred?: string) {
    if (this.disposed) return;
    if (this.observer?.changed()) this.start();
    else if (this.model.generation) this.send();
    else this.start(undefined, preferred);
  }

  private send() {
    this.post({ type: "updateSourceChanges", revision: this.revision, source: this.model });
  }

  private update(fields: Partial<SourceChangesModel>, base = this.model) {
    this.model = { ...base, ...fields, generation: this.model.generation + 1 };
    this.send();
  }

  handle({ revision, generation, request }: SourceActionMessage) {
    if (
      this.disposed ||
      revision !== this.revision ||
      generation !== this.model.generation ||
      !this.current()
    )
      return;
    if (request.kind === "retry") {
      if (this.model.status !== "loading")
        this.start(
          undefined,
          this.model.repositories.find((r) => r.id === this.model.selectedId)?.repository
        );
      return;
    }
    if (request.kind === "select") {
      const entry = this.model.repositories.find((r) => r.id === request.repositoryId && r.local);
      if (entry && (entry.id !== this.model.selectedId || entry.multipleClones)) this.start(entry);
      return;
    }
    const selection = this.selection;
    if (!selection || request.repositoryId !== selection.entry.id) return;
    void this.execute(selection, request);
  }

  private start(entry?: SourceRepository, preferred?: string) {
    this.observer?.dispose();
    this.observer = undefined;
    this.operation?.abort();
    this.cancelAction();
    this.selection = undefined;
    const controller = new AbortController();
    const { signal } = controller;
    this.operation = controller;
    if (!entry) this.evidenceNotices = [];
    this.update(
      {
        repositories: entry ? this.model.repositories : [],
        notices: this.evidenceNotices,
        selectedId: entry?.id,
        summaryLabel: entry ? "Comparing local revisions…" : "Checking the revisions Jenkins built…"
      },
      initialSourceModel()
    );
    const timer = setTimeout(() => {
      if (!signal.aborted && this.current()) {
        controller.abort();
        this.update({
          status: "error",
          summaryLabel: "Source comparison timed out. Try a closer pair of builds."
        });
      }
    }, LIMITS.deadline);
    signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
    void this.load(signal, entry, preferred)
      .catch((error) => {
        if (signal.aborted || !this.current()) return;
        controller.abort();
        if (error instanceof LocalGitError) {
          this.update({
            status: error.code === "limit" ? "tooLarge" : "unavailable",
            summaryLabel: error.message
          });
        } else {
          this.update({
            status: "error",
            summaryLabel: "Could not verify the source changes. Retry or reopen the comparison."
          });
        }
      })
      .finally(() => clearTimeout(timer));
  }

  private async load(signal: AbortSignal, selected?: SourceRepository, preferred?: string) {
    let entry = selected;
    const check = () => {
      signal.throwIfAborted();
      if (!this.current()) throw new Error("Comparison changed");
    };
    if (!this.runs) throw new Error("Unavailable run");
    if (!entry) {
      const { pairs, notices } = await this.runs(signal);
      check();
      this.evidenceNotices = notices;
      if (!pairs.length) {
        this.update({
          status: "unavailable",
          summaryLabel: "No common repository with verified checkout revisions.",
          notices
        });
        return;
      }
      const repositories = pairs.map((pair) => ({ ...pair, id: randomUUID(), local: false }));
      this.model = { ...this.model, repositories, notices };
    }
    const git = await localGit(signal);
    check();
    this.observer = observeCheckouts(
      git,
      new Set(this.model.repositories.map((repo) => repo.repository)),
      () => {
        if (this.operation?.signal === signal && this.current() && !this.disposed) this.start();
      }
    );
    if (!entry) {
      const repositories = this.model.repositories.map((repo) => {
        const matches = matchingRepositories(git, repo.repository);
        return { ...repo, local: matches.length > 0, multipleClones: matches.length > 1 };
      });
      const local = repositories.filter((repo) => repo.local);
      if (!local.length) {
        this.update({
          repositories,
          status: "unavailable",
          summaryLabel: "Open a local Git checkout with a matching remote, then retry."
        });
        return;
      }
      entry =
        local.find((repo) => repo.repository === preferred) ??
        (local.length === 1 ? local[0] : undefined);
      if (!entry || entry.multipleClones) {
        this.update({
          repositories,
          status: "available",
          summaryLabel: "Choose a repository or local checkout to compare."
        });
        return;
      }
      this.update({
        repositories,
        selectedId: entry.id,
        summaryLabel: "Comparing local revisions…"
      });
    }
    const clone = await selectRepository(git, entry.repository, signal);
    check();
    if (!clone) {
      this.update({
        selectedId: undefined,
        status: "available",
        summaryLabel: "Choose a local checkout to compare."
      });
      return;
    }
    const reader = createGitReader(git, clone, entry.repository, check, signal);
    const result = await compareRevisions(reader, entry.baseline, entry.target);
    reader.check();
    const selection = { git, clone, entry, files: new Map<string, GitFile>() };
    const output = present(result, selection);
    this.selection = selection;
    this.update({ ...output, notices: [...this.evidenceNotices, ...result.notices] });
  }

  private markFile(targetId: string, unavailable?: string) {
    if (this.model.files.find((file) => file.id === targetId)?.unavailable === unavailable) return;
    this.update({
      files: this.model.files.map((file) =>
        file.id === targetId ? { ...file, unavailable } : file
      )
    });
  }

  private reportActionError({ kind, targetId }: TargetRequest, error: unknown) {
    if (error instanceof LocalGitError && error.code === "unavailable") {
      this.selection = undefined;
      this.cancelAction();
      this.update({ status: "unavailable", summaryLabel: error.message }, initialSourceModel());
      return;
    }
    const message =
      error instanceof LocalGitError || error instanceof HistoricalDiffError
        ? error.message
        : "The source action could not be completed.";
    if (kind === "diff") this.markFile(targetId, message);
    else void vscode.window.showInformationMessage(message);
  }

  private resolveTarget(selection: Selection, { kind, targetId }: TargetRequest) {
    if (kind === "diff" || kind === "copyPath") {
      const file = selection.files.get(targetId);
      return file && { kind, file };
    }
    const commit = this.model.commits.find((item) => item.id === targetId);
    return commit && { kind, commit };
  }

  private async execute(selection: Selection, request: TargetRequest) {
    const { entry, git, clone } = selection;
    const target = this.resolveTarget(selection, request);
    if (!target) return;
    const controller = new AbortController();
    if (target.kind === "diff") {
      this.cancelAction();
      this.action = controller;
    }
    const check = () => {
      if (selection !== this.selection || !this.current()) throw new Error("Stale source action");
    };
    try {
      const reader = createGitReader(git, clone, entry.repository, check, controller.signal);
      reader.check();
      switch (target.kind) {
        case "diff":
          await openHistoricalDiff(reader, target.file, entry.baseline, entry.target);
          reader.check();
          this.markFile(request.targetId);
          break;
        case "copyPath":
          await vscode.env.clipboard.writeText(target.file.path);
          break;
        case "copySha":
          await vscode.env.clipboard.writeText(target.commit.sha);
          break;
        case "openCommit": {
          const url = target.commit.web && commitWebUrl(entry.repository, target.commit.sha);
          if (url) await vscode.env.openExternal(vscode.Uri.parse(url));
          break;
        }
      }
    } catch (error) {
      if (controller.signal.aborted || this.selection !== selection || !this.current()) return;
      this.reportActionError(request, error);
    } finally {
      controller.abort();
      if (this.action === controller) this.action = undefined;
    }
  }
}
