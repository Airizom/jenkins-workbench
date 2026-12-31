import { resolve } from "node:path";
import { promisify } from "node:util";
import type * as vscode from "vscode";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toRepositoryContext } from "../src/currentBranch/CurrentBranchRepositoryUtils";
import type { CurrentBranchState } from "../src/currentBranch/CurrentBranchTypes";
import type { GitRepository } from "../src/git/GitExtensionApi";
import { Uri } from "./helpers/vscodeStub";

const workspace = { isTrusted: true };
const api = { git: { path: resolve("/usr/bin/git") }, repositories: [] as GitRepository[] };
const getAPI = vi.fn(() => api);
const run =
  vi.fn<
    (path: string, args: string[], options: { signal: AbortSignal }) => Promise<{ stdout: string }>
  >();
vi.doMock("vscode", () => ({
  workspace,
  extensions: { getExtension: () => ({ isActive: true, exports: { getAPI } }) }
}));
vi.doMock("node:child_process", () => ({
  execFile: Object.assign(vi.fn(), { [promisify.custom]: run })
}));
const { getCommitSuggestions } = await import("../src/commitSearch/CommitSuggestions");

const head = "a".repeat(40);
const parent = "b".repeat(40);
function fixture() {
  const repository: GitRepository = {
    rootUri: Uri.file(resolve("/work/app")) as vscode.Uri,
    state: {
      HEAD: { name: "topic", commit: head },
      remotes: [{ name: "origin", fetchUrl: "https://user:key@github.com/team/APP.git" }],
      onDidChange: vi.fn()
    }
  };
  api.repositories = [repository];
  const active = toRepositoryContext(repository);
  const environment = {
    environmentId: "ci",
    scope: "workspace" as const,
    url: "https://ci.example/"
  };
  const link = {
    repositoryUri: active.repositoryUriString,
    environment,
    multibranchFolderUrl: "https://ci.example/job/app/",
    multibranchLabel: "app"
  };
  const state: CurrentBranchState = {
    kind: "matched",
    repository: active,
    branchName: "topic",
    environment,
    link,
    resolvedTargetKind: "pullRequest",
    jobName: "PR-17",
    jobUrl: "https://ci.example/job/app/job/PR-17/"
  };
  const deps = {
    repositories: { resolveActiveRepository: vi.fn(() => active) },
    links: { getLink: vi.fn(() => link) },
    branch: { getCachedState: vi.fn((): CurrentBranchState => state) }
  };
  const controller = new AbortController();
  return {
    deps,
    repository,
    link,
    state,
    controller,
    load: () => getCommitSuggestions(deps, controller.signal)
  };
}

describe("Find Build by Git Commit suggestions", () => {
  beforeEach(() => {
    workspace.isTrusted = true;
    vi.clearAllMocks();
    run.mockReset().mockResolvedValue({
      stdout: [head, "Update https://secret@host/token", parent, "Base", ""].join("\0")
    });
  });

  it("combines cached PR hints with normalized remotes and sanitized bounded local history", async () => {
    const { load, state, link, controller } = fixture();
    expect(await load()).toEqual({
      repositoryLabel: "app",
      branchName: "topic",
      repositories: ["github.com/team/app"],
      link,
      jobUrl: state.jobUrl,
      commits: [
        { sha: head, head: true, subject: "Update [redacted URL]" },
        { sha: parent, head: false, subject: "Base" }
      ]
    });
    expect(run).toHaveBeenCalledExactlyOnceWith(
      api.git.path,
      expect.arrayContaining([
        "--no-lazy-fetch",
        "--no-show-signature",
        "--max-count=20",
        head,
        "--"
      ]),
      expect.objectContaining({ signal: controller.signal })
    );
  });

  it("skips untrusted and cancelled lookups before accessing repository information", async () => {
    const { load, deps, controller } = fixture();
    workspace.isTrusted = false;
    expect(await load()).toEqual({ repositories: [], commits: [] });
    workspace.isTrusted = true;
    controller.abort();
    expect(await load()).toEqual({ repositories: [], commits: [] });
    expect(deps.repositories.resolveActiveRepository).not.toHaveBeenCalled();
    expect(getAPI).not.toHaveBeenCalled();
  });

  it("includes commits in a local detached checkout without a remote", async () => {
    const { load, repository } = fixture();
    repository.state.HEAD = { commit: head };
    repository.state.remotes = [];
    const hints = await load();
    expect(hints.commits).toHaveLength(2);
    expect(hints.repositories).toEqual([]);
    expect(hints.jobUrl).toBeUndefined();
    expect(hints.link).toBeDefined();
  });

  it("drops stale branch and relinked pipeline hints", async () => {
    const { load, state } = fixture();
    state.branchName = "earlier";
    expect((await load()).jobUrl).toBeUndefined();
    state.branchName = "topic";
    state.link = { ...state.link, multibranchFolderUrl: "https://ci.example/job/old/" };
    expect((await load()).jobUrl).toBeUndefined();
  });

  it("retains SHA-256 HEAD if Git history is unavailable", async () => {
    const { load, repository } = fixture();
    const sha = "c".repeat(64);
    repository.state.HEAD = { name: "main", commit: sha };
    run.mockRejectedValueOnce(new Error("private"));
    expect((await load()).commits).toEqual([{ sha, head: true }]);
  });

  it("does not run Git on partial HEAD or virtual repositories", async () => {
    const { load, repository } = fixture();
    repository.state.HEAD = { commit: "--help" };
    expect((await load()).commits).toEqual([]);
    repository.rootUri = Uri.parse("virtual:/repo") as vscode.Uri;
    repository.state.HEAD = { commit: head };
    expect((await load()).commits).toEqual([{ sha: head, head: true }]);
    expect(run).not.toHaveBeenCalled();
  });

  it.each(["checkout", "trust", "cancel"])(
    "discards history when %s changes mid-flight",
    async (change) => {
      const { load, controller, repository } = fixture();
      run.mockImplementationOnce(async () => {
        if (change === "trust") workspace.isTrusted = false;
        if (change === "checkout") repository.state.HEAD = { commit: parent };
        if (change === "cancel") controller.abort();
        return { stdout: [head, "Test", ""].join("\0") };
      });
      expect(await load()).toEqual({ repositories: [], commits: [] });
    }
  );
});
