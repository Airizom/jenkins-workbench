import type * as vscode from "vscode";
import type { JobSearchEntry } from "../jenkins/JenkinsDataService";
import type { JenkinsEnvironmentRef } from "../jenkins/JenkinsEnvironmentRef";
import { type BuildActionGuard, observeBuildSource } from "../shared/build/BuildCompletionEvidence";
import type { BuildTreeItem } from "./items/TreeBuildItems";
import type { JobTreeItem } from "./items/TreeJobItems";
import type { WorkbenchTreeElement } from "./items/WorkbenchTreeElement";

export interface JenkinsTreeNavigator {
  revealJobPath(environment: JenkinsEnvironmentRef, entry: JobSearchEntry): Promise<boolean>;
}

export interface TreeBuildRevealTarget {
  buildUrl: string;
  buildNumber: number;
  queueId?: number;
  completion?: { result?: string };
}

export type TreeBuildResolution = BuildTreeItem | "history-limit" | "missing-build";

export function toBuildSourceObservation(row: BuildTreeItem) {
  return {
    number: row.buildNumber,
    queueId: row.queueId,
    building: row.isBuilding,
    result: row.result
  };
}

export interface JenkinsTreeRevealProvider {
  resolveJobElement(
    environment: JenkinsEnvironmentRef,
    entry: JobSearchEntry,
    active?: () => boolean
  ): Promise<JobTreeItem | undefined>;
  resolveBuildElement(
    job: JobTreeItem,
    target: TreeBuildRevealTarget,
    active: () => boolean
  ): Promise<TreeBuildResolution>;
}

export class DefaultJenkinsTreeNavigator implements JenkinsTreeNavigator {
  constructor(
    private readonly treeView: vscode.TreeView<WorkbenchTreeElement>,
    private readonly provider: JenkinsTreeRevealProvider
  ) {}

  async revealJobPath(
    environment: JenkinsEnvironmentRef,
    entry: JobSearchEntry,
    active: () => boolean = () => true
  ): Promise<boolean> {
    try {
      const element = await this.provider.resolveJobElement(environment, entry, active);
      if (!element || !active()) return false;
      await this.treeView.reveal(element, { select: true, focus: true, expand: true });
      return true;
    } catch {
      return false;
    }
  }

  async revealBuildPath(
    environment: JenkinsEnvironmentRef,
    entry: JobSearchEntry,
    target: TreeBuildRevealTarget,
    active: BuildActionGuard
  ): Promise<"build" | "history-limit" | "missing-build" | "missing-job" | "cancelled"> {
    const job = await this.provider.resolveJobElement(environment, entry, active);
    if (!active()) return "cancelled";
    if (!job) return "missing-job";
    const resolved = await this.provider.resolveBuildElement(job, target, active);
    if (!active()) return "cancelled";
    // The panel can learn the queue or terminal result while folders and
    // pages are loading. A cached row cannot override that newer evidence.
    if (
      typeof resolved === "string" ||
      (active.evidence && !observeBuildSource(active.evidence, toBuildSourceObservation(resolved)))
    ) {
      await this.treeView.reveal(job, { select: true, focus: true, expand: true });
      return typeof resolved === "string" ? resolved : "missing-build";
    }
    // VS Code expands the ancestor chain via getParent. Expanding the build itself
    // would also fetch its artifacts.
    await this.treeView.reveal(resolved, { select: true, focus: true, expand: false });
    return "build";
  }
}
