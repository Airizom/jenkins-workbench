import { afterEach, describe, expect, it, vi } from "vitest";
import type { GitReader } from "../src/git/LocalGit";
import type { GitFile } from "../src/git/GitComparisonTypes";
import { EventEmitter, Uri } from "./helpers/vscodeStub";

const events = new EventEmitter<{ closed: unknown[] }>();
const tabs: Array<{ input: { original?: Uri; modified?: Uri; uri?: Uri } }> = [];
const executeCommand = vi.fn(
  async (_command: string, original: Uri, modified: Uri, _title: string) => {
    tabs.push({ input: { original, modified } });
  }
);
const dispose = vi.fn();
const register = vi.fn(
  (
    _scheme: string,
    _provider: { provideTextDocumentContent: (uri: Uri) => string | undefined }
  ) => ({ dispose })
);
vi.doMock("vscode", () => ({
  Uri,
  window: { tabGroups: { all: [{ tabs }], onDidChangeTabs: events.event } },
  commands: { executeCommand },
  workspace: { registerTextDocumentContentProvider: register }
}));
const { openHistoricalDiff, HistoricalDiffError } = await import("../src/git/HistoricalDiff");
const base = "a".repeat(40);
const target = "b".repeat(40);
const before = { oid: "c".repeat(40), mode: "100644" };
const after = { oid: "d".repeat(40), mode: "100644" };
const file: GitFile = { path: "a/file.ts", status: "modified", before, after };

function reader(old = Buffer.from("before"), current = Buffer.from("after")) {
  const lookup = (id: string) => (id === before.oid ? old : current);
  return {
    read: vi.fn(async (_cmd: string, option: string, id: string) =>
      option === "-t" ? "blob\n" : String(lookup(id).length)
    ),
    bytes: vi.fn(async (_cmd: string, _type: string, id: string) => lookup(id)),
    verify: vi.fn(),
    isAncestor: vi.fn(),
    check: vi.fn()
  } satisfies GitReader;
}

function result() {
  const provide = register.mock.calls[0][1].provideTextDocumentContent;
  const [command, left, right, title] = executeCommand.mock.calls[0];
  expect(command).toBe("vscode.diff");
  return { left, right, title, provide, contents: [provide(left), provide(right)] };
}

afterEach(() => {
  events.fire({ closed: tabs.splice(0) });
  vi.clearAllMocks();
});

describe("historical diff", () => {
  it("uses opaque exact-match document URIs and pins both sides until the last tab closes", async () => {
    const git = reader();
    await openHistoricalDiff(
      git,
      { ...file, status: "renamed", oldPath: "nested/b #.ts" },
      base,
      target
    );
    const { left, right, title, provide, contents } = result();
    expect(contents).toEqual(["before", "after"]);
    expect(left.scheme).toMatch(/^jenkins-diff-[a-f0-9-]+$/);
    expect(left.path).toBe("/baseline/b__.ts");
    expect(right.path).toBe("/target/file.ts");
    expect(title).toBe("nested/b #.ts (aaaaaaaaaaaa) → a/file.ts (bbbbbbbbbbbb)");
    expect(provide(left.with({ query: "other" }))).toBeUndefined();
    expect(git.bytes.mock.calls).toEqual([
      ["cat-file", "blob", before.oid],
      ["cat-file", "blob", after.oid]
    ]);
    tabs.push({ input: { uri: right } });
    events.fire({ closed: tabs.splice(0, 1) });
    expect(dispose).not.toHaveBeenCalled();
    expect(provide(left)).toBe("before");
    events.fire({ closed: tabs.splice(0) });
    expect(dispose).toHaveBeenCalledOnce();
    expect(provide(right)).toBeUndefined();
  });

  it("reverses the contents when the build pair is swapped", async () => {
    await openHistoricalDiff(reader(), { ...file, before: after, after: before }, target, base);
    expect(result().contents).toEqual(["after", "before"]);
  });

  it.each(["added", "deleted"] as const)(
    "represents the absent side of %s files with an empty document",
    async (status) => {
      const added = status === "added";
      const git = reader();
      await openHistoricalDiff(
        git,
        { ...file, status, ...(added ? { before: undefined } : { after: undefined }) },
        base,
        target
      );
      expect(result().contents).toEqual(added ? ["", "after"] : ["before", ""]);
      expect(result().title).toContain("absent");
      expect(git.bytes).toHaveBeenCalledOnce();
    }
  );

  it("distinguishes actual empty content from a missing side", async () => {
    await openHistoricalDiff(reader(Buffer.alloc(0)), file, base, target);
    expect(result().contents).toEqual(["", "after"]);
    expect(result().title).not.toContain("absent");
  });

  it("compares binary metadata even for large blobs without reading their contents", async () => {
    const git = reader(Buffer.alloc(3 * 1024 * 1024));
    await openHistoricalDiff(git, { ...file, binary: true }, base, target);
    expect(git.bytes).not.toHaveBeenCalled();
    expect(result().contents[0]).toContain(`Blob: ${before.oid}\nSize: 3145728 bytes`);
    expect(result().contents[1]).toContain(`Blob: ${after.oid}\nSize: 5 bytes`);
    expect(result().contents[1]).toContain("Path: a/file.ts\nPresent: yes");
    expect(result().right.path).toMatch(/\.txt$/);
  });

  it.each([0, 255])("detects unsupported text bytes such as %d", async (byte) => {
    await openHistoricalDiff(reader(Buffer.from([byte])), file, base, target);
    expect(result().contents.every((text) => text?.includes("unsupported text encoding"))).toBe(
      true
    );
  });

  it("shows gitlinks as metadata without reading submodule objects", async () => {
    const git = reader();
    await openHistoricalDiff(
      git,
      { ...file, before: { ...before, mode: "160000" }, after: { ...after, mode: "160000" } },
      base,
      target
    );
    expect(result().contents[0]).toContain(`Submodule commit: ${before.oid}`);
    expect(git.read).not.toHaveBeenCalled();
    expect(git.bytes).not.toHaveBeenCalled();
  });

  it("shows the link target string and changed mode without resolving a symlink", async () => {
    const git = reader(Buffer.from("../../secret"));
    await openHistoricalDiff(
      git,
      { ...file, status: "typeChanged", before: { ...before, mode: "120000" } },
      base,
      target
    );
    expect(result().title).toContain("symlink");
    expect(result().title).toContain("100644");
    expect(result().contents[0]).toBe("../../secret");
    expect(git.bytes).toHaveBeenCalledWith("cat-file", "blob", before.oid);
  });

  it("rejects malformed paths, revisions and object IDs before any read", async () => {
    const git = reader();
    for (const invalid of [
      { path: "../danger" },
      { oldPath: "/absolute" },
      { before: { ...before, oid: "--help" } },
      { after: { ...after, mode: "040000" } }
    ])
      await expect(openHistoricalDiff(git, { ...file, ...invalid }, base, target)).rejects.toThrow(
        HistoricalDiffError
      );
    await expect(openHistoricalDiff(git, file, base, "HEAD")).rejects.toThrow(HistoricalDiffError);
    expect(git.read).not.toHaveBeenCalled();
    expect(register).not.toHaveBeenCalled();
  });

  it("rejects wrong types and oversize text before loading contents", async () => {
    const git = reader(Buffer.alloc(3 * 1024 * 1024));
    await expect(openHistoricalDiff(git, file, base, target)).rejects.toThrow("2 MiB");
    git.read.mockResolvedValueOnce("tree");
    await expect(openHistoricalDiff(git, file, base, target)).rejects.toThrow(HistoricalDiffError);
    expect(git.bytes).not.toHaveBeenCalled();
    expect(register).not.toHaveBeenCalled();
  });

  it("guards a stale or cancelled file read before opening", async () => {
    const git = reader();
    git.check
      .mockImplementationOnce(() => {})
      .mockImplementation(() => {
        throw new Error("aborted");
      });
    await expect(openHistoricalDiff(git, file, base, target)).rejects.toThrow("aborted");
    expect(register).not.toHaveBeenCalled();
    expect(executeCommand).not.toHaveBeenCalled();
  });

  it("sanitizes editor failures and releases the provider", async () => {
    executeCommand.mockRejectedValueOnce(new Error("private"));
    await expect(openHistoricalDiff(reader(), file, base, target)).rejects.toThrow(
      "VS Code could not open the historical diff."
    );
    expect(dispose).toHaveBeenCalledOnce();
  });
});
