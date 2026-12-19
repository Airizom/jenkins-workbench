import * as vscode from "vscode";
import { isJobColorDisabled } from "../../formatters/JobColorFormatters";
import type { JenkinsJobKind } from "../../jenkins/JenkinsClient";
import type { JenkinsEnvironmentRef } from "../../jenkins/JenkinsEnvironmentRef";
import { trimToUndefined } from "../../shared/stringValues";
import { type ActivityGroupKind, formatActivityGroupLabel } from "../ActivityTypes";
import { classifyActivityGroup } from "../activity/ActivityClassifier";
import {
  formatMultibranchFolderDescription,
  formatMultibranchFolderTooltip
} from "../branchFilters";
import {
  formatJobColor,
  formatJobDescription,
  formatPinnedJobPathContext,
  formatPinnedJobTooltip,
  jobIcon
} from "../formatters";
import {
  createViewTreeJobScope,
  ROOT_TREE_JOB_SCOPE,
  type TreeJobScope,
  withTreeJobPresentation
} from "../TreeJobScope";
import { buildEnvironmentTreeItemId } from "./TreeItemIds";

const EYE_ICON = new vscode.ThemeIcon("eye");
const FOLDER_ICON = new vscode.ThemeIcon("folder");
const GIT_BRANCH_ICON = new vscode.ThemeIcon("git-branch");
const WARNING_ICON = new vscode.ThemeIcon("warning");

export class JenkinsViewTreeItem extends vscode.TreeItem {
  static buildId(environment: JenkinsEnvironmentRef, viewUrl: string): string {
    return buildEnvironmentTreeItemId("view", environment, viewUrl);
  }

  public readonly jobScope: TreeJobScope;

  constructor(
    public readonly environment: JenkinsEnvironmentRef,
    label: string,
    public readonly viewUrl: string
  ) {
    super(label, vscode.TreeItemCollapsibleState.Collapsed);
    this.jobScope = createViewTreeJobScope(viewUrl);
    this.id = JenkinsViewTreeItem.buildId(environment, viewUrl);
    this.contextValue = "view";
    this.iconPath = EYE_ICON;
    this.tooltip = `Browse jobs in view "${label}"`;
  }
}

export class JenkinsFolderTreeItem extends vscode.TreeItem {
  static buildId(
    environment: JenkinsEnvironmentRef,
    folderUrl: string,
    scope: TreeJobScope
  ): string {
    return buildEnvironmentTreeItemId("folder", environment, scope, folderUrl);
  }

  constructor(
    public readonly environment: JenkinsEnvironmentRef,
    label: string,
    public readonly folderUrl: string,
    public readonly folderKind: JenkinsJobKind,
    public readonly jobScope: TreeJobScope = ROOT_TREE_JOB_SCOPE,
    options?: {
      branchFilter?: string;
    }
  ) {
    super(label, vscode.TreeItemCollapsibleState.Collapsed);
    this.id = JenkinsFolderTreeItem.buildId(environment, folderUrl, jobScope);
    this.contextValue =
      folderKind === "multibranch"
        ? trimToUndefined(options?.branchFilter)
          ? "multibranchFolder branchFiltered"
          : "multibranchFolder"
        : "folder";
    this.description =
      folderKind === "multibranch"
        ? formatMultibranchFolderDescription(options?.branchFilter)
        : undefined;
    this.tooltip =
      folderKind === "multibranch"
        ? formatMultibranchFolderTooltip(options?.branchFilter)
        : undefined;
    this.iconPath = folderKind === "multibranch" ? GIT_BRANCH_ICON : FOLDER_ICON;
    if (folderKind === "multibranch") {
      this.accessibilityInformation = {
        label: [label, "Multibranch", this.tooltip].filter(Boolean).join(", ")
      };
    }
  }
}

export type JobTreePresentation = "job" | "pipeline";

type JobTreeItemCommonOptions = {
  presentation: JobTreePresentation;
  environment: JenkinsEnvironmentRef;
  label: string;
  jobUrl: string;
  jobScope?: TreeJobScope;
  color?: string;
  buildable?: boolean;
  isWatched?: boolean;
  isPinned?: boolean;
};

export type JobTreeItemOptions = JobTreeItemCommonOptions &
  (
    | { variant: "default" }
    | { variant: "quickAccess" }
    | { variant: "activity"; group: ActivityGroupKind; pathContext?: string }
  );

export class JobTreeItem extends vscode.TreeItem {
  public readonly presentation: JobTreePresentation;
  public readonly environment: JenkinsEnvironmentRef;
  public readonly jobUrl: string;
  public readonly isWatched: boolean;
  public readonly isPinned: boolean;
  public readonly isDisabled: boolean;
  public readonly canTrigger: boolean;
  private readonly qualifiedLabel?: string;
  public readonly jobScope: TreeJobScope;

  constructor(options: JobTreeItemOptions) {
    super(options.label, vscode.TreeItemCollapsibleState.Collapsed);
    const { scope, path, groupStatus } = resolveJobPresentation(options);
    const color = options.color;
    this.jobScope = scope;
    this.presentation = options.presentation;
    this.environment = options.environment;
    this.jobUrl = options.jobUrl;
    this.isWatched = options.isWatched ?? false;
    this.isPinned = options.isPinned ?? options.variant === "quickAccess";
    this.isDisabled = isJobColorDisabled(color);
    this.canTrigger = !this.isDisabled && options.buildable !== false;
    this.id = buildEnvironmentTreeItemId(
      options.presentation,
      options.environment,
      this.jobScope,
      options.jobUrl
    );
    this.contextValue = buildJobContextValue(this);
    this.iconPath = jobIcon(options.presentation, color);
    const status = groupStatus ? undefined : formatJobColor(color);
    const parent = path?.split(" / ").at(-1);
    if (parent) this.qualifiedLabel = `${parent} / ${options.label}`;
    this.description = formatJobDescription({
      status,
      isWatched: this.isWatched,
      isPinned: this.isPinned && options.variant !== "quickAccess",
      isDisabled: this.isDisabled
    });

    const fullName = path ? `${path} / ${options.label}` : options.label;
    this.tooltip = buildJobTooltip(options, fullName, groupStatus, this.description);
    this.accessibilityInformation = {
      label: buildJobAccessibilityLabel(fullName, groupStatus ?? status, this.description)
    };
  }

  // Preserve the leaf name on the command target (rename, copy, pin, watch).
  toTreeItem(): vscode.TreeItem {
    return this.qualifiedLabel ? { ...this, label: this.qualifiedLabel } : this;
  }
}

export type PipelineTreeItem = JobTreeItem;

export class StalePinnedJobTreeItem extends vscode.TreeItem {
  constructor(
    public readonly environment: JenkinsEnvironmentRef,
    label: string,
    public readonly jobUrl: string,
    public readonly jobKind: "job" | "pipeline" = "job"
  ) {
    super(label, vscode.TreeItemCollapsibleState.None);
    this.id = buildEnvironmentTreeItemId("stale-pinned", environment, jobUrl);
    this.contextValue = "stalePinnedItem pinned";
    const pathContext = formatPinnedJobPathContext(jobUrl, environment.url);
    this.description = pathContext
      ? `${pathContext} • Missing from Jenkins`
      : "Missing from Jenkins";
    this.tooltip = formatPinnedJobTooltip(
      label,
      jobUrl,
      "Pinned entry no longer resolves in Jenkins.",
      environment.url
    );
    this.iconPath = WARNING_ICON;
  }
}

function resolveJobPresentation(options: JobTreeItemOptions): {
  scope: TreeJobScope;
  path?: string;
  groupStatus?: string;
} {
  const scope = options.jobScope ?? ROOT_TREE_JOB_SCOPE;
  switch (options.variant) {
    case "quickAccess":
      return {
        scope: withTreeJobPresentation(scope, "pinned"),
        path: formatPinnedJobPathContext(options.jobUrl, options.environment.url)
      };
    case "activity": {
      const { group, color } = options;
      const inGroup = group === "awaitingInput" || classifyActivityGroup({ color }) === group;
      return {
        scope: withTreeJobPresentation(scope, `activity:${group}`),
        path: options.pathContext,
        groupStatus: inGroup ? formatActivityGroupLabel(group) : undefined
      };
    }
    case "default":
      return { scope };
  }
}

function buildJobTooltip(
  options: JobTreeItemOptions,
  fullName: string,
  groupStatus: string | undefined,
  description: string | undefined
): string | undefined {
  if (options.variant === "quickAccess") {
    return formatPinnedJobTooltip(
      options.label,
      options.jobUrl,
      description,
      options.environment.url
    );
  }
  if (options.variant === "activity") {
    return [fullName, groupStatus, description, options.jobUrl].filter(Boolean).join("\n");
  }
  return undefined;
}

// Include quiet and group statuses even when the visual row omits them.
function buildJobAccessibilityLabel(
  fullName: string,
  status: string | undefined,
  description: string | undefined
): string {
  const extraStatus = status && !description?.includes(status) ? status : undefined;
  return [fullName, extraStatus, description].filter(Boolean).join(", ");
}

function buildJobContextValue(job: JobTreeItem): string {
  let contextValue = job.presentation === "pipeline" ? "pipelineItem" : "jobItem";
  if (job.isPinned) {
    contextValue += " pinned";
  }
  if (job.isWatched) {
    contextValue += " watched";
  }
  contextValue += job.isDisabled ? " disabled" : " enabled";
  return job.canTrigger ? `${contextValue} buildable` : contextValue;
}
