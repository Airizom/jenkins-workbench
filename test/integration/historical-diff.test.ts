import * as assert from "node:assert/strict";
import * as vscode from "vscode";

describe("Build Compare historical diff", () => {
  it("opens a native diff with the two historical snapshots", async () => {
    const extension = vscode.extensions.getExtension("airizom.jenkins-workbench");
    assert.ok(extension);
    const { openHistoricalDiff } = await import(
      vscode.Uri.joinPath(extension.extensionUri, "out-test", "host", "git", "HistoricalDiff.js")
        .fsPath
    );
    const before = { oid: "a".repeat(40), mode: "100644" };
    const after = { oid: "b".repeat(40), mode: "100644" };
    const text = (id: string) => (id === before.oid ? "first" : "second");
    const reader = {
      check() {},
      read: async (_cmd: string, option: string, id: string) =>
        option === "-t" ? "blob" : String(text(id).length),
      bytes: async (_cmd: string, _type: string, id: string) => Buffer.from(text(id))
    };
    await openHistoricalDiff(
      reader,
      {
        status: "renamed",
        oldPath: "lib/first.txt",
        path: "lib/second.txt",
        before,
        after
      },
      "c".repeat(40),
      "d".repeat(40)
    );
    const tab = vscode.window.tabGroups.all
      .flatMap((group) => group.tabs)
      .find(
        ({ input }) =>
          input instanceof vscode.TabInputTextDiff &&
          input.original.scheme.startsWith("jenkins-diff-") &&
          input.original.path.endsWith("/first.txt")
      );
    assert.ok(tab, "Expected a native historical diff tab");
    try {
      assert.ok(tab.input instanceof vscode.TabInputTextDiff);
      const { original, modified } = tab.input;
      assert.equal(modified.scheme, original.scheme);
      assert.equal(modified.path, "/target/second.txt");
      const left = await vscode.workspace.openTextDocument(original);
      const right = await vscode.workspace.openTextDocument(modified);
      assert.equal(left.getText(), "first");
      assert.equal(right.getText(), "second");
      assert.equal(vscode.workspace.fs.isWritableFileSystem(original.scheme), undefined);
    } finally {
      await vscode.window.tabGroups.close(tab, true);
    }
  });
});
