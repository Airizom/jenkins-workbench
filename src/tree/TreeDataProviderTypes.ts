import type * as vscode from "vscode";
import type { JenkinsEnvironmentRef } from "../jenkins/JenkinsEnvironmentRef";
import type { WorkbenchTreeElement } from "./items/WorkbenchTreeElement";
import type { TreeJobScope } from "./TreeJobScope";

export type TreeViewSummary = {
  running: number;
  queue: number;
  watchErrors: number;
  hasData: boolean;
};

export type TreeExpansionPath = string[];

export type TreeExpansionResolveResult = {
  element?: WorkbenchTreeElement;
  pending: boolean;
  pendingElement?: WorkbenchTreeElement;
};

/** Only shared by paths in one restore. Keys are parent instances (undefined for the root). */
export type ExpansionChildIndex = Map<
  WorkbenchTreeElement | undefined,
  Map<string, WorkbenchTreeElement>
>;

export interface TreeExpansionResolver {
  buildExpansionPath(element: WorkbenchTreeElement): Promise<TreeExpansionPath | undefined>;
  resolveExpansionPath(
    path: TreeExpansionPath,
    index?: ExpansionChildIndex
  ): Promise<TreeExpansionResolveResult>;
  onDidChangeTreeData: vscode.Event<WorkbenchTreeElement | undefined>;
}

export type FullEnvironmentRefreshRequest = {
  environmentId?: string;
  trigger?: "manual" | "system";
  refreshToken?: number;
};

export type RefreshViewOnlyRequest = {
  clearDataCache?: boolean;
};

export type InvalidateBuildArtifactsRequest = {
  environment: JenkinsEnvironmentRef;
  buildUrl: string;
  jobScope?: TreeJobScope;
  refreshTree?: boolean;
};
