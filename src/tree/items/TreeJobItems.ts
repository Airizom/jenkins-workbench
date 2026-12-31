import * as vscode from "vscode";
import { isJobColorDisabled } from "../../formatters/JobColorFormatters";
import type { JenkinsJobKind } from "../../jenkins/JenkinsClient";
import type { JenkinsEnvironmentRef } from "../../jenkins/JenkinsEnvironmentRef";
import { trimToUndefined } from "../../shared/stringValues";
import { isWatchMuted, type WatchPreferences } from "../../storage/WatchPreferences";
import { WATCH_CATEGORY_LABELS } from "../../watch/WatchCategoryLabels";
import { type ActivityGroupKind, formatActivityGroupLabel } from "../ActivityTypes";
import { classifyActivityGroup } from "../activity/ActivityClassifier";
import {
  formatMultibranchFolderDescription,
  formatMultibranchFolderTooltip
} from "../branchFilters";
import {
  AWAITING_INPUT_THEME_COLOR,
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
const PENDING_INPUT_ICON = new vscode.ThemeIcon("debug-pause", AWAITING_INPUT_THEME_COLOR);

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
    | {
        variant: "watched";
        notifications?: WatchPreferences;
        pendingInput?: boolean;
        unavailable?: boolean;
      }
    | { variant: "activity"; group: ActivityGroupKind; pathContext?: string }
  );

type WatchedJobOptions = Extract<JobTreeItemOptions, { variant: "watched" }>;
function watchedDescription(
  watched: WatchedJobOptions,
  status: string | undefined,
  isPinned: boolean
) {
  return (
    [
      status,
      !watched.unavailable && watched.pendingInput && "Awaiting input",
      isWatchMuted(watched.notifications) && "Muted",
      watched.notifications?.categories && "Custom notifications",
      isPinned && "Pinned"
    ]
      .filter(Boolean)
      .join(" • ") || undefined
  );
}

function jobAppearance(
  options: JobTreeItemOptions,
  watched: WatchedJobOptions | undefined,
  groupStatus?: string
) {
  const unavailable = watched?.unavailable;
  const color = unavailable ? undefined : options.color;
  const iconPath = unavailable
    ? WARNING_ICON
    : watched?.pendingInput
      ? PENDING_INPUT_ICON
      : jobIcon(options.presentation, color);
  const status = unavailable ? "Unavailable" : groupStatus ? undefined : formatJobColor(color);
  return { color, iconPath, status };
}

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
    const watched = options.variant === "watched" ? options : undefined;
    const unavailable = watched?.unavailable;
    super(
      options.label,
      unavailable ? vscode.TreeItemCollapsibleState.None : vscode.TreeItemCollapsibleState.Collapsed
    );
    const { scope, path, groupStatus } = resolveJobPresentation(options);
    const { color, iconPath, status } = jobAppearance(options, watched, groupStatus);
    this.jobScope = scope;
    this.presentation = options.presentation;
    this.environment = options.environment;
    this.jobUrl = options.jobUrl;
    this.isWatched = !!watched || !!options.isWatched;
    this.isPinned = options.isPinned ?? options.variant === "quickAccess";
    this.isDisabled = isJobColorDisabled(color);
    this.canTrigger = !unavailable && !this.isDisabled && options.buildable !== false;
    this.id = buildEnvironmentTreeItemId(
      options.presentation,
      options.environment,
      this.jobScope,
      options.jobUrl
    );
    this.contextValue = unavailable ? "unavailableWatch watched" : buildJobContextValue(this);
    this.iconPath = iconPath;
    const parent = watched ? path : path?.split(" / ").at(-1);
    if (parent) this.qualifiedLabel = `${parent} / ${options.label}`;
    this.description = watched
      ? watchedDescription(watched, status, this.isPinned)
      : formatJobDescription({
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
    case "watched":
      return {
        scope: withTreeJobPresentation(scope, "watched"),
        path: formatPinnedJobPathContext(options.jobUrl, options.environment.url)
      };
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
  if (options.variant === "watched") {
    const { notifications } = options;
    const categories = notifications?.categories;
    const expiry = notifications?.mutedUntil;
    const preference = categories
      ? categories.map((category) => WATCH_CATEGORY_LABELS[category]).join(", ") ||
        "No categories selected"
      : "Inherits global notification settings";
    const muted = isWatchMuted(notifications)
      ? typeof expiry === "number"
        ? `Muted until ${new Date(expiry).toLocaleString()}`
        : "Muted indefinitely"
      : undefined;
    return [
      fullName,
      description,
      preference,
      muted,
      options.unavailable && "Keeping the watch and retrying."
    ]
      .filter(Boolean)
      .join("\n");
  }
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
