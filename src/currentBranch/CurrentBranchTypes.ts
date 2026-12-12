import type * as vscode from "vscode";
import type { GitRepository } from "../git/GitExtensionApi";
import type { JenkinsEnvironmentRef } from "../jenkins/JenkinsEnvironmentRef";
import type { JenkinsRepositoryLink } from "../storage/JenkinsRepositoryLinkStore";
import type { CurrentBranchCheckout } from "./CurrentBranchCheckout";
import type { CommitAssessment, CommitHistory } from "./CurrentBranchCommitHistory";

export interface CurrentBranchRepositoryInfo {
  repositoryUriString: string;
  repositoryLabel: string;
  repositoryPath: string;
}

export interface CurrentBranchRepositoryContext extends CurrentBranchRepositoryInfo {
  repository: GitRepository;
  repositoryUri: vscode.Uri;
}

export interface CurrentBranchBuildInfo {
  queueId?: number;
  url?: string;
  number?: number;
  result?: string;
  building?: boolean;
  timestamp?: number;
}

export interface CurrentBranchPullRequestInfo {
  number: number;
  title?: string;
  url?: string;
  headBranch?: string;
}

export type CurrentBranchTargetKind = "pullRequest" | "branch";

export interface CurrentBranchSelectedTargetInfo {
  kind: CurrentBranchTargetKind;
  jobName: string;
  jobUrl: string;
  jobColor?: string;
  pullRequest?: CurrentBranchPullRequestInfo;
}

type CurrentBranchBaseState = {
  repository?: CurrentBranchRepositoryInfo;
  branchName?: string;
};

export type CurrentBranchState =
  | (CurrentBranchBaseState & { kind: "resolving" })
  | (CurrentBranchBaseState & {
      kind: "noGit" | "noRepository" | "ambiguousRepository" | "unlinked";
    })
  | (CurrentBranchBaseState & {
      kind: "detachedHead";
      repository: CurrentBranchRepositoryInfo;
      link: JenkinsRepositoryLink;
      environment: JenkinsEnvironmentRef;
    })
  | (CurrentBranchBaseState & {
      kind: "branchMissing";
      repository: CurrentBranchRepositoryInfo;
      branchName: string;
      link: JenkinsRepositoryLink;
      environment: JenkinsEnvironmentRef;
    })
  | (CurrentBranchBaseState & {
      kind: "requestFailed";
      repository: CurrentBranchRepositoryInfo;
      branchName?: string;
      link?: JenkinsRepositoryLink;
      environment?: JenkinsEnvironmentRef;
      message: string;
      selectedTarget?: CurrentBranchSelectedTargetInfo;
    })
  | (CurrentBranchBaseState & {
      kind: "matched";
      repository: CurrentBranchRepositoryInfo;
      branchName: string;
      link: JenkinsRepositoryLink;
      environment: JenkinsEnvironmentRef;
      resolvedTargetKind: CurrentBranchTargetKind;
      jobName: string;
      jobUrl: string;
      jobColor?: string;
      lastBuild?: CurrentBranchBuildInfo;
      checkout?: CurrentBranchCheckout;
      commit?: CommitAssessment;
      history?: CommitHistory;
      pullRequest?: CurrentBranchPullRequestInfo;
    });

export interface CurrentBranchLinkedContext {
  kind: "linked";
  checkout?: CurrentBranchCheckout;
  repository: CurrentBranchRepositoryContext;
  branchName: string;
  link: JenkinsRepositoryLink;
  environment: JenkinsEnvironmentRef;
}

type CurrentBranchRemoteStateKind = "branchMissing" | "requestFailed" | "matched";

type CurrentBranchRemoteResolvedRequirements = {
  branchName: string;
  link: JenkinsRepositoryLink;
  environment: JenkinsEnvironmentRef;
};

type CurrentBranchRemotePublicState = Extract<
  CurrentBranchState,
  { kind: CurrentBranchRemoteStateKind }
>;

type CurrentBranchRemoteResolvedStateFor<State extends CurrentBranchRemotePublicState> =
  State extends CurrentBranchRemotePublicState
    ? Omit<State, "repository" | keyof CurrentBranchRemoteResolvedRequirements> &
        CurrentBranchRemoteResolvedRequirements
    : never;

export type CurrentBranchRemoteResolvedState =
  CurrentBranchRemoteResolvedStateFor<CurrentBranchRemotePublicState>;

export type CurrentBranchRefreshOptions = {
  force?: boolean;
};
