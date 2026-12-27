import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import type * as vscode from "vscode";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Uri } from "./helpers/vscodeStub";
import type { GitReader } from "../src/git/LocalGit";
import { isGitPath, parseGitFiles } from "../src/git/GitComparisonFiles";
import { LIMITS } from "../src/git/GitLimits";

vi.doMock("vscode", () => ({ workspace: { isTrusted: true } }));
const { createGitReader, LocalGitError } = await import("../src/git/LocalGit");
const { compareRevisions } = await import("../src/git/GitComparison");
const a = "a".repeat(40);
const b = "b".repeat(40);

describe("exact local Git comparisons", () => {
  const exe = (process.env.PATH ?? "")
    .split(delimiter)
    .map((dir) => join(dir, process.platform === "win32" ? "git.exe" : "git"))
    .find(existsSync);
  let root: string;
  let reader: GitReader;
  let baseline: string;
  let intermediate: string;
  let target: string;
  let branch: string;
  let merge: string;
  const unusual = process.platform === "win32" ? "-docs ☃.txt" : "-docs ☃\tline\nnext.txt";
  const path = (name: string) => join(root, name);
  function git(...args: string[]) {
    if (!exe) throw new Error("Git not found");
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))
    );
    return execFileSync(exe, args, {
      cwd: root,
      encoding: "utf8",
      env: { ...env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: devNull }
    }).trim();
  }
  function commit(message: string) {
    git("add", "-A");
    git("commit", "-qm", message);
    return git("rev-parse", "HEAD");
  }
  beforeAll(() => {
    if (!exe) throw new Error("Git not found");
    root = mkdtempSync(join(tmpdir(), "workbench-git-"));
    git("init", "-q", "-b", "main");
    git("config", "user.name", "Test Author");
    git("config", "user.email", "fixture@example.test");
    git("config", "core.autocrlf", "false");
    writeFileSync(path(".gitattributes"), "change.txt diff=unsafe\n");
    writeFileSync(path("change.txt"), "old\n");
    writeFileSync(path("drop.txt"), "deleted\n");
    writeFileSync(path("rename.txt"), "unchanged contents\n");
    baseline = commit("base");
    writeFileSync(path("change.txt"), "new\nlines\n");
    renameSync(path("rename.txt"), path(unusual));
    intermediate = commit("rename\n\nDetails from https://user:secret@example.test/org/repo");
    rmSync(path("drop.txt"));
    writeFileSync(path("empty"), "");
    writeFileSync(path("binary"), Buffer.from([0, 2, 3]));
    writeFileSync(path("more.txt"), "added\n");
    target = commit("target");
    git("switch", "-q", "-c", "other", baseline);
    writeFileSync(path("other.txt"), "other\n");
    branch = commit("branch");
    git("merge", "-q", "--no-ff", "-m", "tested merge", target);
    merge = git("rev-parse", "HEAD");
    writeFileSync(path("more.txt"), "staged\n");
    git("add", "more.txt");
    writeFileSync(path("change.txt"), "working\n");
    git("config", "diff.unsafe.textconv", "converter-must-not-run");
    git("config", "diff.external", "diff-must-not-run");
    git("config", "diff.relative", "true");
    const identity = "github.com/team/repo";
    const repo = {
      rootUri: Uri.file(root) as vscode.Uri,
      state: {
        remotes: [{ name: "origin", fetchUrl: `https://${identity}.git` }],
        onDidChange: vi.fn()
      }
    };
    reader = createGitReader(
      { path: exe, repositories: [repo] },
      repo,
      identity,
      vi.fn(),
      new AbortController().signal
    );
  }, 20000);
  afterAll(() => {
    if (root) rmSync(root, { recursive: true, force: true });
  });

  it("includes intermediate commits, exact stats and rename paths without touching a dirty checkout", async () => {
    const snapshot = () => [
      git("show-ref"),
      git("symbolic-ref", "HEAD"),
      readFileSync(path(".git/index")),
      readFileSync(path("change.txt")),
      readFileSync(path("more.txt"))
    ];
    const original = snapshot();
    const result = await compareRevisions(reader, baseline, target);
    expect(snapshot()).toEqual(original);
    expect(result).toMatchObject({
      ancestor: true,
      commitCount: 2,
      fileCount: 6,
      additions: 3,
      deletions: 2
    });
    expect(result.commits.map((c) => c.sha)).toEqual([target, intermediate]);
    expect(result.commits[1]).toMatchObject({
      author: "Test Author",
      timestamp: expect.any(Number),
      message: "rename\n\nDetails from [redacted URL]"
    });
    expect(JSON.stringify(result)).not.toContain("secret");
    expect(result.files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          status: "renamed",
          path: unusual,
          oldPath: "rename.txt",
          additions: 0,
          deletions: 0
        }),
        expect.objectContaining({
          status: "added",
          path: "empty",
          empty: true,
          after: { oid: git("rev-parse", `${target}:empty`), mode: "100644" }
        }),
        expect.objectContaining({ status: "added", path: "binary", binary: true }),
        expect.objectContaining({
          status: "deleted",
          path: "drop.txt",
          additions: 0,
          deletions: 1
        }),
        expect.objectContaining({
          status: "modified",
          path: "change.txt",
          additions: 2,
          deletions: 1
        }),
        expect.objectContaining({ status: "added", path: "more.txt", additions: 1, deletions: 0 })
      ])
    );
    expect(result.files.find((f) => f.path === "binary")?.additions).toBeUndefined();
  });

  it("reverses file status, paths, blob identities and reachability on swap", async () => {
    const result = await compareRevisions(reader, target, baseline);
    expect(result).toMatchObject({
      ancestor: false,
      commitCount: 0,
      commits: [],
      fileCount: 6,
      additions: 2,
      deletions: 3
    });
    expect(result.files.find((f) => f.status === "renamed")).toMatchObject({
      path: "rename.txt",
      oldPath: unusual
    });
    expect(result.files.find((f) => f.path === "more.txt")).toMatchObject({
      status: "deleted",
      before: { oid: git("rev-parse", `${target}:more.txt`) },
      after: undefined
    });
    expect(result.files.find((f) => f.path === "drop.txt")?.status).toBe("added");
  });

  it("diffs diverged endpoint trees directly and includes all reachable commits after merging", async () => {
    const result = await compareRevisions(reader, branch, target);
    expect(result).toMatchObject({ ancestor: false, commitCount: 2, fileCount: 7 });
    expect(result.files.find((f) => f.path === "other.txt")?.status).toBe("deleted");
    const merged = await compareRevisions(reader, branch, merge);
    expect(merged).toMatchObject({ ancestor: true, commitCount: 3, fileCount: 6 });
    expect(merged.commits.map((c) => c.sha)).toEqual([merge, target, intermediate]);
  });

  it("verifies identical endpoint objects before returning empty results", async () => {
    expect(await compareRevisions(reader, merge, merge)).toMatchObject({
      ancestor: true,
      files: [],
      commits: [],
      fileCount: 0,
      commitCount: 0
    });
    await expect(compareRevisions(reader, a, a)).rejects.toMatchObject({ code: "missing" });
    await expect(compareRevisions(reader, baseline, b)).rejects.toMatchObject({ code: "missing" });
    await expect(
      compareRevisions(reader, baseline, git("rev-parse", `${target}:empty`))
    ).rejects.toMatchObject({ code: "missing" });
  });

  it("retains exact tree differences when a shallow boundary makes reachability uncertain", async () => {
    const shallow = path(".git/shallow");
    writeFileSync(shallow, `${target}\n`);
    try {
      const result = await compareRevisions(reader, baseline, target);
      expect(result.fileCount).toBe(6);
      expect(result.commitCount).toBeUndefined();
      expect(result.ancestor).toBeUndefined();
      expect(result.notices.join(" ")).toContain("shallow");
    } finally {
      rmSync(shallow);
    }
  });
});

describe("Git output limits and validation", () => {
  const header = `:100644 100644 ${a} ${b} M\0`;
  const stub = (): GitReader => ({
    verify: vi.fn(),
    check: vi.fn(),
    read: vi.fn(async () => "false"),
    bytes: vi.fn(async () => Buffer.alloc(0)),
    isAncestor: vi.fn(async () => true)
  });
  it.each([
    "",
    "..",
    "../abc",
    "a/../b",
    "a/./b",
    "a//b",
    "c:/file",
    "/etc",
    "a\\b",
    "a\0b",
    "a\rb",
    "a\x7fb",
    "a".repeat(4097)
  ])("rejects unsafe path %#", (name) => expect(isGitPath(name)).toBe(false));
  it.each([
    `${header}../a\x001\t2\t../a\0`,
    `${header}a\x001\t2\tb\0`,
    `${header}a\x001\t-\ta\0`,
    `${header}a\x001\t2\ta`,
    `${header.replace(a, "invalid")}a\x001\t2\ta\0`
  ])("rejects invalid paths, raw IDs and inconsistent or incomplete numstats %#", (raw) =>
    expect(() => parseGitFiles(Buffer.from(raw), 40)).toThrow()
  );
  it("recognizes SHA-256 empty files, symlink type changes and renamed binary files", () => {
    const oldId = "a".repeat(64);
    const newId = "b".repeat(64);
    const emptyId = "473a0f4c3be8a93681a267e3b1e9a7dcda1185436fe141f7749120a303721813";
    const records = [
      `:000000 100644 ${"0".repeat(64)} ${emptyId} A`,
      "empty",
      `:100644 120000 ${oldId} ${newId} T`,
      "link",
      `:100644 100644 ${oldId} ${oldId} R100`,
      "before",
      "after",
      "0\t0\tempty",
      "1\t1\tlink",
      "-\t-\t",
      "before",
      "after",
      ""
    ];
    const result = parseGitFiles(Buffer.from(records.join("\0")), 64);
    expect(result.files).toMatchObject([
      { status: "added", empty: true },
      { status: "typeChanged", before: { mode: "100644" }, after: { mode: "120000" } },
      { status: "renamed", path: "after", oldPath: "before", binary: true }
    ]);
    expect(result.notices.join(" ")).toContain("binary");
  });
  it("limits displayed files but preserves complete stats", () => {
    const names = Array.from({ length: LIMITS.files + 1 }, (_, i) => String(i));
    const raw =
      names.map((name) => `${header}${name}\0`).join("") +
      names.map((name) => `2\t0\t${name}\0`).join("");
    const result = parseGitFiles(Buffer.from(raw), 40);
    expect(result.files).toHaveLength(LIMITS.files);
    expect(result.fileCount).toBe(names.length);
    expect(result.additions).toBe(names.length * 2);
    expect(result.notices.join(" ")).toContain("5000");
  });
  it("keeps repository locations out of commit metadata", async () => {
    const reader = stub();
    const log = [
      b,
      "Author https://internal.example/team git@internal.example:private.git git@[2001:db8::1]:repo.git internal:private -I/Users/private/include",
      "123",
      String.raw`Merge branch 'main' of /private/team/project.git
git@internal.example:team/project.git https://internal.example/org/repo.git
git@internal.example:private internal.example:private.git internal.example:project
-I/Users/user/private/include git@[2001:db8::1]:repo.git
ROOT=/Users/private/repo TEMP=C:\private\repo ` +
        "`/home/private/repo`" +
        String.raw`
ssh://internal.example/team/repo file:///private/team C:\private\repo`,
      ""
    ].join("\0");
    reader.read = vi.fn(async (cmd: string) =>
      cmd === "rev-parse" ? "false" : cmd === "rev-list" ? "1" : log
    );
    const { commits } = await compareRevisions(reader, a, b);
    expect(commits).toHaveLength(1);
    expect(JSON.stringify(commits)).not.toMatch(/internal|private|db8|Users/);
    expect(commits[0].message).toContain("Merge branch 'main'");
  });
  it("retains verified divergence and count when the log overflows", async () => {
    const reader = stub();
    reader.isAncestor = async () => false;
    reader.read = async (cmd) => {
      if (cmd === "rev-parse") return "false";
      if (cmd === "rev-list") return "2";
      throw new LocalGitError("limit", "Output limit reached.");
    };
    const result = await compareRevisions(reader, a, b);
    expect(result).toMatchObject({ ancestor: false, commitCount: 2, commits: [], fileCount: 0 });
    expect(result.notices).toEqual(["Commit details unavailable. Output limit reached."]);
  });

  it("limits commit metadata, reports partial results and retains history if file output overflows", async () => {
    const reader = stub();
    const logs = Array.from({ length: LIMITS.commits }, (_, i) =>
      [i.toString(16).padStart(40, "a"), "Author", "100", i ? "ok" : "x".repeat(9000), ""].join(
        "\0"
      )
    ).join("");
    reader.read = vi.fn(async (cmd: string) =>
      cmd === "rev-parse" ? "false" : cmd === "rev-list" ? "501" : logs
    );
    reader.bytes = vi.fn(async () => {
      throw new LocalGitError("limit", "Output limit reached.");
    });
    const result = await compareRevisions(reader, a, b);
    expect(result.commitCount).toBe(501);
    expect(result.commits).toHaveLength(500);
    expect(result.commits[0].truncated).toBe(true);
    expect(result.fileCount).toBeUndefined();
    expect(result.notices.join(" ")).toMatch(/Output limit.*500.*truncated/);
  });
  it("fails closed on incomplete history and does not expose arbitrary process errors", async () => {
    const reader = stub();
    reader.read = vi.fn(async () => {
      throw new Error("private Git stderr");
    });
    const result = await compareRevisions(reader, a, b);
    expect(result.commitCount).toBeUndefined();
    expect(result.fileCount).toBe(0);
    expect(result.notices.join(" ")).not.toContain("private");
    reader.bytes = vi.fn(async () => {
      throw new LocalGitError("timeout", "Timeout");
    });
    await expect(compareRevisions(reader, a, b)).rejects.toMatchObject({ code: "timeout" });
  });
  it("checks cancellation before delivering late results", async () => {
    const reader = stub();
    reader.check = vi.fn(() => {
      throw new Error("cancelled");
    });
    await expect(compareRevisions(reader, a, b)).rejects.toThrow("cancelled");
  });
  it.each(["--help", "abc", `${a}\n`, "a".repeat(64)])(
    "rejects malformed or mismatched revisions %# before invoking Git",
    async (value) => {
      const reader = stub();
      await expect(compareRevisions(reader, a, value)).rejects.toThrow("Invalid Git revisions");
      expect(reader.verify).not.toHaveBeenCalled();
    }
  );
});
