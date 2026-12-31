import { execFile } from "node:child_process";
import { dirname, isAbsolute } from "node:path";
import { promisify } from "node:util";
import * as vscode from "vscode";
import { captureCheckout } from "../currentBranch/CurrentBranchCheckout";
import { fullGitRevision } from "../jenkins/JenkinsRevisionEvidence";
import { type GitApi, type GitRepository, getGitApi } from "./GitExtensionApi";
import { LIMITS } from "./GitLimits";

const run = promisify(execFile);

export class LocalGitError extends Error {
  constructor(
    readonly code: "limit" | "unavailable" | "missing" | "timeout",
    message: string
  ) {
    super(message);
  }
}

export interface LocalGit {
  readonly path: string;
  readonly repositories: GitRepository[];
}

export interface GitReader {
  check(): void;
  read(...args: string[]): Promise<string>;
  bytes(...args: string[]): Promise<Buffer>;
  verify(sha: string): Promise<void>;
  isAncestor(base: string, target: string): Promise<boolean>;
}

function requireTrust() {
  if (!vscode.workspace.isTrusted) {
    throw new LocalGitError("unavailable", "Local Git inspection requires a trusted workspace.");
  }
}

export async function localGit(signal?: AbortSignal): Promise<LocalGit & { api: GitApi }> {
  signal?.throwIfAborted();
  requireTrust();
  const api = await getGitApi().catch(() => undefined);
  signal?.throwIfAborted();
  requireTrust();
  const path = api?.git?.path;
  if (!api || !path || !isAbsolute(path)) {
    throw new LocalGitError("unavailable", "Git is unavailable. Check VS Code’s Git integration.");
  }
  return {
    path,
    api,
    get repositories() {
      requireTrust();
      if (api.git?.path !== path) {
        throw new LocalGitError(
          "unavailable",
          "The selected Git executable changed. Retry to reload."
        );
      }
      return api.repositories.filter((repo) => repo.rootUri.scheme === "file");
    }
  };
}

export function matchingRepositories(git: LocalGit, identity: string): GitRepository[] {
  requireTrust();
  return git.repositories.filter(
    (repo) =>
      repo.rootUri.scheme === "file" && captureCheckout(repo).repositories.includes(identity)
  );
}

export async function selectRepository(git: LocalGit, identity: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const matches = matchingRepositories(git, identity);
  if (!matches.length) {
    throw new LocalGitError("unavailable", "No matching local repository is open.");
  }
  if (matches.length === 1) return matches[0];
  const token = signal && new vscode.CancellationTokenSource();
  const abort = () => token?.cancel();
  signal?.addEventListener("abort", abort, { once: true });
  try {
    const selected = await vscode.window.showQuickPick(
      matches.map((repo) => ({ label: repo.rootUri.fsPath, repo })),
      { placeHolder: "Select the checkout to inspect" },
      token?.token
    );
    signal?.throwIfAborted();
    return selected?.repo;
  } finally {
    signal?.removeEventListener("abort", abort);
    token?.dispose();
  }
}

// Do not propagate process errors. They can include command arguments, stderr and remote URLs.
function gitFailure(error: { code?: string | number; killed?: boolean }): LocalGitError {
  if (error.code === 129)
    return new LocalGitError("unavailable", "Check that VS Code’s Git supports --no-lazy-fetch.");
  if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER")
    return new LocalGitError("limit", "Git output exceeded the comparison size limit.");
  if (error.killed) return new LocalGitError("timeout", "The local Git operation timed out.");
  if (error.code === "ENOENT" || error.code === "EACCES")
    return new LocalGitError(
      "unavailable",
      "Check the local checkout and VS Code’s Git executable."
    );
  return new LocalGitError(
    "missing",
    "Git could not read the required objects. Check that they are local and Git supports --no-lazy-fetch."
  );
}

function requireRevision(sha: string) {
  if (!fullGitRevision(sha)) throw new LocalGitError("unavailable", "Invalid Git revision.");
}

/** Host-owned read commands only. The Git extension's history and diff APIs can fetch missing objects. */
export function createGitReader(
  git: LocalGit,
  repo: GitRepository,
  identity: string,
  assertCurrent: () => void,
  signal: AbortSignal
): GitReader {
  return createReader(git, repo, assertCurrent, signal, () => matchingRepositories(git, identity));
}

/** Suggestions refer to an open checkout, which need not have any remote. */
export async function readRecentCommits(
  repo: GitRepository,
  head: string,
  signal: AbortSignal
): Promise<string> {
  requireRevision(head);
  const git = await localGit(signal);
  return createReader(git, repo, requireTrust, signal, () => git.repositories).read(
    "log",
    "--no-show-signature",
    "--no-notes",
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
    "--no-patch",
    "--no-mailmap",
    "--encoding=UTF-8",
    "--max-count=20",
    "-z",
    "--format=%H%x00%s",
    head,
    "--"
  );
}

function createReader(
  git: LocalGit,
  repo: GitRepository,
  assertCurrent: () => void,
  signal: AbortSignal,
  openRepositories: () => GitRepository[]
): GitReader {
  const cwd = repo.rootUri.fsPath;
  const path = git.path;
  const check = () => {
    signal.throwIfAborted();
    assertCurrent();
    // Git can return fresh wrappers for the same open checkout.
    if (
      !isAbsolute(path) ||
      path !== git.path ||
      !isAbsolute(cwd) ||
      !openRepositories().some(
        (entry) => entry.rootUri.scheme === "file" && entry.rootUri.fsPath === cwd
      )
    ) {
      throw new LocalGitError("unavailable", "The local repository changed. Retry to reload.");
    }
  };

  // Ignore GIT_DIR, GIT_CONFIG_* and other overrides inherited from VS Code's launcher.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))
  );
  async function execute(args: string[], ancestry = false) {
    check();
    try {
      const result = await run(
        path,
        [
          "--no-lazy-fetch",
          "--no-pager",
          "--no-replace-objects",
          "-c",
          "core.fsmonitor=false",
          ...args
        ],
        {
          cwd,
          env: {
            ...env,
            GIT_CEILING_DIRECTORIES: dirname(cwd),
            GIT_OPTIONAL_LOCKS: "0",
            GIT_ALLOW_PROTOCOL: "",
            GIT_TERMINAL_PROMPT: "0"
          },
          encoding: "buffer",
          maxBuffer: LIMITS.output,
          timeout: LIMITS.timeout,
          signal
        }
      );
      return result.stdout;
    } catch (error) {
      const failure = error as { code?: number | string; killed?: boolean };
      if (ancestry && failure.code === 1 && !failure.killed) return;
      throw gitFailure(failure);
    } finally {
      check();
    }
  }
  const bytes = async (...args: string[]) => {
    const data = await execute(args);
    if (data === undefined) throw new LocalGitError("unavailable", "Git returned no output.");
    return data;
  };
  const read = async (...args: string[]) => (await bytes(...args)).toString("utf8");
  return {
    check,
    bytes,
    read,
    async verify(sha) {
      requireRevision(sha);
      // Reject abbreviated SHA-256 IDs and tags resolving to a different commit.
      if ((await read("rev-parse", "--verify", `${sha}^{commit}`)).trim() !== sha.toLowerCase()) {
        throw new LocalGitError("missing", "The exact commit is unavailable locally.");
      }
    },
    async isAncestor(base, target) {
      requireRevision(base);
      requireRevision(target);
      return (await execute(["merge-base", "--is-ancestor", base, target], true)) !== undefined;
    }
  };
}
