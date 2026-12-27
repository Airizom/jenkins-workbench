import { resolve } from "node:path";
import { promisify } from "node:util";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Uri } from "./helpers/vscodeStub";

const repository = "github.com/owner/project";
const sha = "a".repeat(40);
const parent = "b".repeat(40);
const head = "c".repeat(40);
const matched = (path: string) => ({
  rootUri: Uri.file(path),
  state: {
    remotes: [{ name: "origin", fetchUrl: "https://user:secret@github.com/owner/project.git" }]
  }
});
const api = {
  git: { path: resolve("/usr/bin/git") },
  repositories: [matched("/work")]
};
const getGitApi = vi.fn(async () => api);
const run =
  vi.fn<
    (path: string, args: string[], options: { cwd: string }) => Promise<{ stdout: string | Buffer }>
  >();
const disposeProvider = vi.fn();
const disposeListener = vi.fn();
const workspace = {
  isTrusted: true,
  registerTextDocumentContentProvider: vi.fn(
    (_scheme: string, _provider: { provideTextDocumentContent(uri: Uri): string }) => ({
      dispose: disposeProvider
    })
  ),
  onDidCloseTextDocument: vi.fn((_listener: (document: { uri: Uri }) => void) => ({
    dispose: disposeListener
  })),
  openTextDocument: vi.fn(async (uri: Uri) => ({ uri }))
};
const window = {
  showInformationMessage: vi.fn(),
  showQuickPick: vi.fn(),
  showTextDocument: vi.fn()
};
vi.doMock("vscode", () => ({ Uri, workspace, window }));
vi.doMock("../src/git/GitExtensionApi", () => ({ getGitApi }));
vi.doMock("node:child_process", () => ({
  execFile: Object.assign(vi.fn(), { [promisify.custom]: run })
}));
const { localRevisionRepositories, openLocalRevision } = await import("../src/git/LocalRevision");

beforeEach(() => {
  vi.clearAllMocks();
  workspace.isTrusted = true;
  api.repositories = [matched("/work")];
  run.mockReset().mockResolvedValueOnce({ stdout: sha }).mockResolvedValue({ stdout: "results" });
});

describe("local build revisions", () => {
  it("matches sanitized repository identities and excludes virtual and untrusted workspaces", async () => {
    api.repositories.push({
      rootUri: Uri.parse("remote:/repo"),
      state: { remotes: [{ name: "origin", fetchUrl: "git@github.com:other/repo.git" }] }
    });
    expect(await localRevisionRepositories()).toEqual(new Set([repository]));
    workspace.isTrusted = false;
    expect(await localRevisionRepositories()).toEqual(new Set());
    await openLocalRevision(repository, sha, "diff", vi.fn());
    expect(run).not.toHaveBeenCalled();
    expect(getGitApi).toHaveBeenCalledOnce();
  });

  it("rejects fork mismatches, short IDs and unexpected commit resolutions", async () => {
    await openLocalRevision("github.com/fork/project", sha, "files", vi.fn());
    await openLocalRevision(repository, "--help", "diff", vi.fn());
    await openLocalRevision(repository, sha.slice(0, 12), "diff", vi.fn());
    expect(run).not.toHaveBeenCalled();
    await openLocalRevision(repository, parent, "diff", vi.fn());
    expect(run).toHaveBeenCalledOnce();
    expect(window.showTextDocument).not.toHaveBeenCalled();
  });

  it("shows bounded local history as a read-only document released on close", async () => {
    await openLocalRevision(repository, sha, "history", vi.fn());
    expect(run.mock.calls[1][1]).toEqual(expect.arrayContaining(["log", "--max-count=50", sha]));
    const document = window.showTextDocument.mock.calls[0][0];
    const provider = workspace.registerTextDocumentContentProvider.mock.calls[0][1];
    expect(provider.provideTextDocumentContent(document.uri)).toBe("results");
    expect(provider.provideTextDocumentContent(Uri.file("other"))).toBeUndefined();
    workspace.onDidCloseTextDocument.mock.calls[0][0](document);
    expect(disposeProvider).toHaveBeenCalledOnce();
    expect(disposeListener).toHaveBeenCalledOnce();
  });

  it("uses an empty tree only for a genuine root commit", async () => {
    run.mockResolvedValueOnce({ stdout: `tree abcd\nauthor user\n\nparent ${parent}` });
    await openLocalRevision(repository, sha, "diff", vi.fn());
    expect(run.mock.calls[2][1]).toEqual(
      expect.arrayContaining(["diff-tree", "--root", "--patch", sha])
    );
  });

  it("rechecks the repository after a checkout picker closes", async () => {
    api.repositories.push(matched("/work2"));
    window.showQuickPick.mockImplementationOnce(() => {
      api.repositories[0].state.remotes = [];
      return { repo: api.repositories[0] };
    });
    await openLocalRevision(repository, sha, "files", vi.fn());
    expect(run).not.toHaveBeenCalled();
  });

  it.each(["files", "diff"] as const)(
    "reads %s against the first real parent with network and converters disabled",
    async (action) => {
      run.mockResolvedValueOnce({ stdout: `tree abcd\nparent ${parent}\nparent ${head}\n\nmsg` });
      await openLocalRevision(repository, sha, action, vi.fn());
      expect(run.mock.calls[2][1]).toEqual(
        expect.arrayContaining([
          "diff",
          "--no-textconv",
          "--no-ext-diff",
          action === "files" ? "--name-status" : "--patch",
          parent,
          sha
        ])
      );
      expect(run.mock.calls[2][1]).not.toContain(head);
      for (const [path, args, options] of run.mock.calls) {
        expect(path).toBe(api.git.path);
        expect(args).toContain("--no-lazy-fetch");
        expect(options).toMatchObject({
          cwd: "/work",
          env: { GIT_ALLOW_PROTOCOL: "", GIT_OPTIONAL_LOCKS: "0" }
        });
      }
    }
  );

  it("compares with the selected checkout's committed HEAD and reports empty results", async () => {
    api.repositories.push(matched("/work2"));
    window.showQuickPick.mockResolvedValueOnce({ repo: api.repositories[1] });
    run.mockResolvedValueOnce({ stdout: head }).mockResolvedValueOnce({ stdout: "" });
    await openLocalRevision(repository, sha, "compare", vi.fn());
    expect(run.mock.calls[2][1].slice(-3)).toEqual([sha, head, "--"]);
    expect(run.mock.calls[2][2].cwd).toBe("/work2");
    expect(window.showInformationMessage).toHaveBeenCalledWith(
      expect.stringContaining("No file differences")
    );
    expect(window.showTextDocument).not.toHaveBeenCalled();
  });

  it("does not expose Git errors or open results after cancellation", async () => {
    run.mockRejectedValueOnce(new Error("private remote"));
    await openLocalRevision(repository, sha, "history", vi.fn());
    expect(window.showInformationMessage).toHaveBeenCalledWith(
      expect.not.stringContaining("private remote")
    );
    const abort = new AbortController();
    run.mockImplementationOnce(async () => {
      abort.abort();
      return { stdout: sha };
    });
    await openLocalRevision(repository, sha, "history", vi.fn(), abort.signal);
    expect(run).toHaveBeenCalledTimes(3);
    expect(window.showTextDocument).not.toHaveBeenCalled();
  });
});

const { createGitReader, localGit, selectRepository } = await import("../src/git/LocalGit");

async function reader(signal = new AbortController().signal) {
  const git = await localGit(signal);
  return createGitReader(git, git.repositories[0], repository, vi.fn(), signal);
}

describe("local comparison Git reader", () => {
  it("requires trust before activating Git and an absolute executable", async () => {
    workspace.isTrusted = false;
    await expect(localGit()).rejects.toThrow(/trusted workspace/);
    expect(getGitApi).not.toHaveBeenCalled();
    workspace.isTrusted = true;
    getGitApi.mockResolvedValueOnce({ ...api, git: { path: "git" } });
    await expect(localGit()).rejects.toThrow(/Git is unavailable/);
    getGitApi.mockRejectedValueOnce(new Error("secret"));
    await expect(localGit()).rejects.toThrow(/Git is unavailable/);
    await expect(selectRepository(await localGit(), "github.com/other/project")).rejects.toThrow(
      /No matching local repository/
    );
    expect(run).not.toHaveBeenCalled();
  });

  it("rechecks repository membership and executable selection after reads", async () => {
    const git = await reader();
    run.mockReset().mockImplementationOnce(async () => {
      api.repositories = [];
      return { stdout: sha };
    });
    await expect(git.verify(sha)).rejects.toThrow(/repository changed/);
    api.repositories = [matched("/work")];
    const path = api.git.path;
    try {
      api.git.path = resolve("/some/other/git");
      expect(git.check).toThrow(/executable changed/);
    } finally {
      api.git.path = path;
    }
    workspace.isTrusted = false;
    expect(git.check).toThrow(/trusted workspace/);
  });

  it("rejects malformed revisions before execution and mismatched full IDs", async () => {
    const git = await reader();
    await expect(git.verify("--help")).rejects.toThrow(/Invalid Git revision/);
    await expect(git.isAncestor(sha.slice(0, 12), sha)).rejects.toThrow(/Invalid Git revision/);
    expect(run).not.toHaveBeenCalled();
    await expect(git.verify(sha + "a".repeat(24))).rejects.toThrow(/exact commit/);
  });

  it("distinguishes a negative ancestry result from a failed read", async () => {
    const git = await reader();
    run.mockRejectedValueOnce({ code: 1 });
    run.mockRejectedValueOnce({ code: 128, stderr: "private" });
    await expect(git.isAncestor(parent, sha)).resolves.toBe(true);
    await expect(git.isAncestor(sha, parent)).resolves.toBe(false);
    await expect(git.isAncestor(parent, sha)).rejects.toThrow(/could not read/);
    expect(run.mock.calls[0][1].slice(-4)).toEqual(["merge-base", "--is-ancestor", parent, sha]);
  });

  it.each([
    [{ killed: true }, "timeout"],
    [{ code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" }, "limit"],
    [{ code: "ENOENT" }, "unavailable"],
    [{ code: 129 }, "unavailable"],
    [{ code: 128 }, "missing"]
  ] as const)("sanitizes process failures %o", async (error, code) => {
    const git = await reader();
    run.mockReset().mockRejectedValue({ ...error, message: "secret", stderr: "secret" });
    const failure = git.verify(sha);
    await expect(failure).rejects.toMatchObject({
      code,
      message: expect.not.stringContaining("secret")
    });
  });

  it("bounds output and execution, discards inherited Git overrides and preserves binary data", async () => {
    vi.stubEnv("GIT_DIR", "/other-directory");
    vi.stubEnv("GIT_CONFIG_COUNT", "9");
    try {
      const signal = new AbortController().signal;
      const git = await reader(signal);
      const bytes = Buffer.from([0, 13, 128, 255]);
      run.mockReset().mockResolvedValue({ stdout: bytes });
      expect(await git.bytes("cat-file", "blob", sha)).toEqual(bytes);
      const [path, args, options] = run.mock.calls[0];
      expect(path).toBe(api.git.path);
      expect(args).toEqual(
        expect.arrayContaining([
          "--no-lazy-fetch",
          "--no-pager",
          "--no-replace-objects",
          "core.fsmonitor=false"
        ])
      );
      expect(options).toMatchObject({
        signal,
        cwd: "/work",
        encoding: "buffer",
        timeout: 15000,
        maxBuffer: 4 * 1024 * 1024,
        env: { GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", GIT_ALLOW_PROTOCOL: "" }
      });
      expect(options).not.toHaveProperty("env.GIT_DIR");
      expect(options).not.toHaveProperty("env.GIT_CONFIG_COUNT");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
