import type { Disposable } from "vscode";
import { captureCheckout } from "../currentBranch/CurrentBranchCheckout";
import type { localGit } from "./LocalGit";

/** Watch only open checkout identities. HEAD, index and worktree changes do
 * not invalidate a comparison between two immutable commits. */
export function observeCheckouts(
  git: Awaited<ReturnType<typeof localGit>>,
  identities: Set<string>,
  invalidate: () => void
) {
  const fingerprint = () =>
    JSON.stringify(
      git.repositories
        .flatMap((repo) =>
          captureCheckout(repo)
            .repositories.filter((id) => identities.has(id))
            .map((id) => JSON.stringify([id, repo.rootUri.fsPath]))
        )
        .sort()
    );
  const original = fingerprint();
  const changed = () => {
    try {
      return original !== fingerprint();
    } catch {
      // The workspace or selected executable is no longer usable.
      return true;
    }
  };
  const states: Disposable[] = [];
  const check = () => {
    if (changed()) invalidate();
  };
  const subscribe = () => {
    for (const listener of states.splice(0)) listener.dispose();
    for (const repo of git.api.repositories) states.push(repo.state.onDidChange(check));
    check();
  };
  const opened = git.api.onDidOpenRepository(subscribe);
  const closed = git.api.onDidCloseRepository(subscribe);
  subscribe();
  return {
    changed,
    dispose() {
      opened.dispose();
      closed.dispose();
      for (const listener of states) listener.dispose();
    }
  };
}
