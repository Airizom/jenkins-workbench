import * as vscode from "vscode";
import { captureCheckout, isCheckoutCurrent } from "../currentBranch/CurrentBranchCheckout";
import type { CurrentBranchRepositoryResolver } from "../currentBranch/CurrentBranchRepositoryResolver";
import type { CurrentBranchWorkflowService } from "../currentBranch/CurrentBranchWorkflowService";
import { safeMetadata } from "../git/GitComparison";
import { getAttachedBranchName } from "../git/GitExtensionApi";
import { readRecentCommits } from "../git/LocalGit";
import { fullGitRevision } from "../jenkins/JenkinsRevisionEvidence";
import type {
  JenkinsRepositoryLink,
  JenkinsRepositoryLinkStore
} from "../storage/JenkinsRepositoryLinkStore";

export interface CommitSuggestionDependencies {
  repositories: Pick<CurrentBranchRepositoryResolver, "resolveActiveRepository">;
  links: Pick<JenkinsRepositoryLinkStore, "getLink">;
  branch: Pick<CurrentBranchWorkflowService, "getCachedState">;
}

export interface CommitSuggestions {
  repositoryLabel?: string;
  repositories: string[];
  branchName?: string;
  link?: JenkinsRepositoryLink;
  jobUrl?: string;
  commits: { sha: string; head: boolean; subject?: string }[];
}

function recentCommits(head: string, output: string): CommitSuggestions["commits"] {
  const records = output.split("\0");
  const commits: CommitSuggestions["commits"] = [];
  for (let i = 0; i + 2 < records.length; i += 2) {
    const sha = fullGitRevision(records[i]);
    if (!sha || sha.length !== head.length || (!i && sha !== head)) break;
    const subject = safeMetadata(records[i + 1])
      .replace(/[\p{Cc}\p{Cf}]/gu, " ")
      .trim()
      .slice(0, 160);
    commits.push({ sha, head: sha === head, subject });
  }
  return commits.length ? commits : [{ sha: head, head: true }];
}

/** Reuse the active checkout and already resolved branch or PR. Never refresh Jenkins for hints. */
export async function getCommitSuggestions(
  deps: CommitSuggestionDependencies,
  signal: AbortSignal
): Promise<CommitSuggestions> {
  const empty: CommitSuggestions = { repositories: [], commits: [] };
  if (!vscode.workspace.isTrusted || signal.aborted) return empty;
  const active = deps.repositories.resolveActiveRepository();
  if (!active) return empty;
  const { repository, repositoryLabel, repositoryUriString } = active;
  const checkout = captureCheckout(repository);
  const branchName = getAttachedBranchName(repository.state.HEAD);
  const { head, repositories } = checkout;
  const log =
    head && repository.rootUri.scheme === "file"
      ? await readRecentCommits(repository, head, signal).catch(() => "")
      : "";
  if (!vscode.workspace.isTrusted || signal.aborted) return empty;
  const current = deps.repositories.resolveActiveRepository();
  if (
    current?.repositoryUriString !== repositoryUriString ||
    !isCheckoutCurrent(checkout, current.repository)
  )
    return empty;
  const link = deps.links.getLink(repositoryUriString);
  function cachedJobUrl() {
    const cached = deps.branch.getCachedState();
    return link &&
      branchName &&
      cached.kind === "matched" &&
      cached.repository.repositoryUriString === repositoryUriString &&
      (cached.checkout?.branch ?? cached.branchName) === branchName &&
      cached.link.multibranchFolderUrl === link.multibranchFolderUrl &&
      cached.environment.scope === link.environment.scope &&
      cached.environment.environmentId === link.environment.environmentId
      ? cached.jobUrl
      : undefined;
  }
  const jobUrl = cachedJobUrl();
  return {
    repositoryLabel,
    branchName,
    repositories,
    link,
    jobUrl,
    commits: head ? recentCommits(head, log) : []
  };
}
