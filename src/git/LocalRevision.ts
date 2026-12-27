import { randomUUID } from "node:crypto";
import * as vscode from "vscode";
import { captureCheckout } from "../currentBranch/CurrentBranchCheckout";
import { fullGitRevision } from "../jenkins/JenkinsRevisionEvidence";
import { createGitReader, LocalGitError, localGit, selectRepository } from "./LocalGit";

type RevisionAction = "history" | "files" | "diff" | "compare";

export async function localRevisionRepositories(): Promise<ReadonlySet<string>> {
  const git = await localGit().catch(() => undefined);
  return new Set(git?.repositories.flatMap((repo) => captureCheckout(repo).repositories));
}

export async function openLocalRevision(
  repository: string,
  revision: string,
  action: RevisionAction,
  assertCurrent: () => void,
  signal?: AbortSignal
): Promise<void> {
  const sha = fullGitRevision(revision);
  if (!sha) return;
  const git = await localGit(signal).catch(() => undefined);
  assertCurrent();
  if (!git || signal?.aborted) return;
  try {
    const repo = await selectRepository(git, repository, signal);
    if (!repo) return;
    const { check, read, verify } = createGitReader(
      git,
      repo,
      repository,
      assertCurrent,
      signal ?? new AbortController().signal
    );
    await verify(sha);
    const { name, text } = await readRevision(read, sha, action);
    check();
    if (!text.trim()) {
      void vscode.window.showInformationMessage("No file differences for this comparison.");
      return;
    }
    await showRevision(name, text, check);
  } catch (error) {
    if (signal?.aborted) return;
    assertCurrent();
    // Never echo Git stderr, command-line arguments or remote URLs.
    void vscode.window.showInformationMessage(
      error instanceof LocalGitError && error.code === "unavailable"
        ? error.message
        : "Local revision unavailable. Check that Git supports --no-lazy-fetch, all required objects are local and the output is under 4 MB."
    );
  }
}

async function readRevision(
  read: (...args: string[]) => Promise<string>,
  sha: string,
  action: RevisionAction
) {
  const short = sha.slice(0, 12);
  if (action === "history") {
    const text = await read(
      "log",
      "--max-count=50",
      "--format=fuller",
      "--no-notes",
      "--no-show-signature",
      "--no-color",
      sha,
      "--"
    );
    return { name: `history-from-${short}.txt`, text };
  }
  const options = [
    "--no-ext-diff",
    "--no-textconv",
    "--no-color",
    "--submodule=short",
    action === "files" ? "--name-status" : "--patch"
  ];
  if (action === "compare") {
    const head = fullGitRevision((await read("rev-parse", "--verify", "HEAD^{commit}")).trim());
    if (!head) throw new Error("Unknown HEAD");
    return {
      name: `${short}-to-HEAD-${head.slice(0, 12)}.diff`,
      text: await read("diff", ...options, sha, head, "--")
    };
  }
  // Read the actual first parent. Git show treats a shallow boundary as a
  // root commit, which would misleadingly list every file as newly added.
  const commit = await read("cat-file", "commit", sha);
  const parent = /^parent (.+)$/m.exec(commit.split("\n\n", 1)[0])?.[1];
  if (parent && !fullGitRevision(parent)) throw new Error("Invalid parent");
  const text = parent
    ? await read("diff", ...options, parent, sha, "--")
    : await read("diff-tree", "--root", "--no-commit-id", "-r", ...options, sha, "--");
  return { name: action === "files" ? `files-${short}.txt` : `${short}.diff`, text };
}

/** Keep the read-only snapshot only for the lifetime of this editor document. */
async function showRevision(name: string, text: string, check: () => void) {
  const uri = vscode.Uri.parse(`jenkins-revision-${randomUUID()}:/${name}`);
  const provider = vscode.workspace.registerTextDocumentContentProvider(uri.scheme, {
    provideTextDocumentContent: (value) => (value.toString() === uri.toString() ? text : undefined)
  });
  const close = vscode.workspace.onDidCloseTextDocument((document) => {
    if (document.uri.toString() === uri.toString()) dispose();
  });
  function dispose() {
    close.dispose();
    provider.dispose();
  }
  try {
    const document = await vscode.workspace.openTextDocument(uri);
    check();
    await vscode.window.showTextDocument(document, { preview: true });
  } catch (error) {
    dispose();
    throw error;
  }
}
