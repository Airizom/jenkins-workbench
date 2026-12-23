import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { dirname, isAbsolute } from "node:path";
import { promisify } from "node:util";
import * as vscode from "vscode";
import { captureCheckout } from "../currentBranch/CurrentBranchCheckout";
import { fullGitRevision } from "../jenkins/JenkinsRevisionEvidence";
import { type GitRepository, getGitApi } from "./GitExtensionApi";

type RevisionAction = "history" | "files" | "diff" | "compare";
const run = promisify(execFile);

async function localGit() {
  if (!vscode.workspace.isTrusted) return;
  const api = await getGitApi().catch(() => undefined);
  const path = api?.git?.path;
  if (!api || !path || !isAbsolute(path)) return;
  const repositories = api.repositories.filter((repo) => repo.rootUri.scheme === "file");
  return { path, repositories };
}

export async function localRevisionRepositories(): Promise<ReadonlySet<string>> {
  const git = await localGit();
  return new Set(git?.repositories.flatMap((repo) => captureCheckout(repo).repositories));
}

async function selectRepository(repositories: GitRepository[], identity: string) {
  const matches = repositories.filter((repo) =>
    captureCheckout(repo).repositories.includes(identity)
  );
  if (matches.length === 0) {
    void vscode.window.showInformationMessage("No matching local repository is open.");
    return;
  }
  if (matches.length === 1) return matches[0];
  const selected = await vscode.window.showQuickPick(
    matches.map((repo) => ({ label: repo.rootUri.fsPath, repo })),
    { placeHolder: "Select the checkout to inspect" }
  );
  return selected?.repo;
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
  const git = await localGit();
  assertCurrent();
  if (!git || signal?.aborted) return;
  const repo = await selectRepository(git.repositories, repository);
  if (!repo) return;

  const check = () => {
    signal?.throwIfAborted();
    assertCurrent();
    if (!vscode.workspace.isTrusted || !captureCheckout(repo).repositories.includes(repository)) {
      throw new Error("Repository changed");
    }
  };
  // The Git extension's history and diff APIs may fetch missing objects from
  // a partial clone. Use its selected executable with lazy fetching disabled.
  // Ignore inherited GIT_DIR and similar overrides from VS Code's launcher.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))
  );
  const read = async (...args: string[]) => {
    check();
    const result = await run(
      git.path,
      [
        "--no-lazy-fetch",
        "--no-pager",
        "--no-replace-objects",
        "-c",
        "core.fsmonitor=false",
        ...args
      ],
      {
        cwd: repo.rootUri.fsPath,
        env: {
          ...env,
          GIT_CEILING_DIRECTORIES: dirname(repo.rootUri.fsPath),
          GIT_OPTIONAL_LOCKS: "0",
          GIT_ALLOW_PROTOCOL: "",
          GIT_TERMINAL_PROMPT: "0"
        },
        maxBuffer: 4 * 1024 * 1024,
        timeout: 15000,
        signal
      }
    );
    return result.stdout;
  };

  try {
    // Also rejects abbreviated SHA-256 IDs and tags resolving to a different commit.
    if ((await read("rev-parse", "--verify", `${sha}^{commit}`)).trim() !== sha) {
      throw new Error("Unknown commit");
    }
    const { name, text } = await readRevision(read, sha, action);
    check();
    if (!text.trim()) {
      void vscode.window.showInformationMessage("No file differences for this comparison.");
      return;
    }
    await showRevision(name, text, check);
  } catch {
    if (signal?.aborted) return;
    assertCurrent();
    // Never echo Git stderr, command-line arguments or remote URLs.
    void vscode.window.showInformationMessage(
      "Local revision unavailable. Check that Git supports --no-lazy-fetch, all required objects are local and the output is under 4 MB."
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
