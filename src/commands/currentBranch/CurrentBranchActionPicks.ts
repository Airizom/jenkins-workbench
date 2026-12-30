import type * as vscode from "vscode";
import type { CurrentBranchState } from "../../currentBranch/CurrentBranchTypes";

type ActionPickDefinition = vscode.QuickPickItem & { action: string };

const COMMON_ACTION_PICKS = [
  { label: "Refresh Current Branch Status", action: "refresh" },
  { label: "Relink Repository", action: "relink" },
  { label: "Unlink Repository", action: "unlink" }
] as const satisfies readonly ActionPickDefinition[];

const BRANCH_MISSING_ACTION_PICKS = [
  { label: "Open Linked Multibranch in Jenkins", action: "openMultibranch" },
  { label: "Scan Linked Multibranch Now", action: "scanMultibranch" },
  ...COMMON_ACTION_PICKS
] as const satisfies readonly ActionPickDefinition[];

const MATCHED_ACTION_PICKS = [
  { label: "Open Build for Current Commit", action: "openCurrentCommitBuild" },
  { label: "Notify When Current Commit Finishes", action: "watchCurrentCommit" },
  { label: "Manage Commit Watches", action: "manageCommitWatches" },
  { label: "Open Current Jenkins Job", action: "openBranch" },
  { label: "Trigger Current Jenkins Build", action: "triggerBuild" },
  { label: "Open Latest Build Details", action: "openLatestBuild" },
  { label: "Open Last Failed Build", action: "openLastFailed" },
  ...COMMON_ACTION_PICKS
] as const satisfies readonly ActionPickDefinition[];

export type CurrentBranchAction =
  | (typeof MATCHED_ACTION_PICKS)[number]["action"]
  | (typeof BRANCH_MISSING_ACTION_PICKS)[number]["action"];

export type CurrentBranchActionPick = vscode.QuickPickItem & {
  action: CurrentBranchAction;
};

export function buildActionPicks(state: CurrentBranchState): readonly CurrentBranchActionPick[] {
  if (state.kind === "matched") {
    return state.lastBuild?.url
      ? MATCHED_ACTION_PICKS
      : MATCHED_ACTION_PICKS.filter((pick) => pick.action !== "openLatestBuild");
  }

  if (state.kind === "branchMissing") {
    return BRANCH_MISSING_ACTION_PICKS;
  }

  return COMMON_ACTION_PICKS;
}
