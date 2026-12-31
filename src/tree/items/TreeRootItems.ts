import * as vscode from "vscode";
import { formatScopeLabel } from "../../formatters/ScopeFormatters";
import {
  formatEnvironmentDisplayName,
  formatEnvironmentLabel
} from "../../jenkins/EnvironmentLabels";
import type { JenkinsEnvironmentRef } from "../../jenkins/JenkinsEnvironmentRef";
import { trimToUndefined } from "../../shared/stringValues";
import type { EnvironmentAuthHint } from "../../storage/EnvironmentAuthHint";
import type {
  EnvironmentScope,
  EnvironmentSignInRequirement,
  JenkinsEnvironment
} from "../../storage/JenkinsEnvironmentStore";
import type { JobFilterMode } from "../../storage/JenkinsViewStateStore";
import type { ActivityDisplaySummary, ActivityGroupKind } from "../ActivityTypes";
import { formatActivityGroupLabel } from "../ActivityTypes";
import {
  AWAITING_INPUT_THEME_COLOR,
  STATUS_FAILURE_THEME_COLOR,
  STATUS_RUNNING_THEME_COLOR,
  STATUS_WARNING_THEME_COLOR
} from "../formatters";
import { formatBoundedCount, formatCountLabel } from "../TreeCountLabels";
import { formatEnvironmentIssueLabel, type TreeEnvironmentIssueKind } from "../TreeLoadErrors";
import { buildEnvironmentTreeItemId } from "./TreeItemIds";
import type {
  JobsFolderSummary,
  NodesFolderSummary,
  QueueFolderSummary
} from "./TreeItemSummaries";

const ACTIVITY_GROUP_AWAITING_INPUT_ICON = new vscode.ThemeIcon(
  "debug-pause",
  AWAITING_INPUT_THEME_COLOR
);
const ACTIVITY_GROUP_FAILING_ICON = new vscode.ThemeIcon("error", STATUS_FAILURE_THEME_COLOR);
const ACTIVITY_GROUP_RUNNING_ICON = new vscode.ThemeIcon("sync~spin", STATUS_RUNNING_THEME_COLOR);
const ACTIVITY_GROUP_UNSTABLE_ICON = new vscode.ThemeIcon("warning", STATUS_WARNING_THEME_COLOR);
const FOLDER_ICON = new vscode.ThemeIcon("folder");
const LIST_UNORDERED_ICON = new vscode.ThemeIcon("list-unordered");
const PINNED_ICON = new vscode.ThemeIcon("pinned");
const WATCHED_ICON = new vscode.ThemeIcon("bell");
const PULSE_ICON = new vscode.ThemeIcon("pulse");
const SIGN_IN_ICON = new vscode.ThemeIcon("sign-in");
const SERVER_ENVIRONMENT_ICON = new vscode.ThemeIcon("server-environment");
const SERVER_ENVIRONMENT_ISSUE_ICON = new vscode.ThemeIcon(
  "warning",
  new vscode.ThemeColor("list.warningForeground")
);
const SERVER_ICON = new vscode.ThemeIcon("server");
const SHARED_LABEL = "Shared";
const SIGN_IN_REQUIRED_LABEL = "Sign in required";

export class ViewsFolderTreeItem extends vscode.TreeItem {
  static buildId(environment: JenkinsEnvironmentRef): string {
    return buildEnvironmentTreeItemId("views", environment);
  }

  constructor(public readonly environment: JenkinsEnvironmentRef) {
    super("Views", vscode.TreeItemCollapsibleState.Collapsed);
    this.id = ViewsFolderTreeItem.buildId(environment);
    this.contextValue = "views";
    this.iconPath = FOLDER_ICON;
    this.tooltip = "Browse curated Jenkins views";
    this.accessibilityInformation = sectionAccessibility("Views");
  }
}

export interface InstanceTreeItemIssue {
  kind: TreeEnvironmentIssueKind;
  message: string;
}

interface InstanceTreeItemOptions {
  /** Anything other than "none" replaces the environment's children with a sign-in row. */
  signInRequirement?: EnvironmentSignInRequirement;
}

/**
 * `environment` (stored), `environmentSignIn` (stored, needs sign-in), `environmentDeclared`
 * (from settings), `environmentDeclaredSignIn` (from settings, needs sign-in).
 */
function resolveEnvironmentContextValue(
  declared: boolean,
  signInRequirement: EnvironmentSignInRequirement
): string {
  return `environment${declared ? "Declared" : ""}${signInRequirement === "none" ? "" : "SignIn"}`;
}

export class InstanceTreeItem extends vscode.TreeItem implements JenkinsEnvironmentRef {
  static buildId(environment: JenkinsEnvironmentRef): string {
    return buildEnvironmentTreeItemId("environment", environment);
  }

  public readonly environmentId: string;
  public readonly scope: EnvironmentScope;
  public readonly url: string;
  public readonly name?: string;
  public readonly username?: string;
  public readonly allowInsecureTls?: boolean;
  /** Declared in `jenkinsWorkbench.environments` rather than stored by this extension. */
  public readonly declared: boolean;
  public readonly signInRequirement: EnvironmentSignInRequirement;
  public readonly authHint?: EnvironmentAuthHint;

  constructor(
    environment: JenkinsEnvironment & { scope: EnvironmentScope },
    issue?: InstanceTreeItemIssue,
    options: InstanceTreeItemOptions = {}
  ) {
    super(formatEnvironmentDisplayName(environment), vscode.TreeItemCollapsibleState.Collapsed);
    this.environmentId = environment.id;
    this.scope = environment.scope;
    this.url = environment.url;
    this.name = trimToUndefined(environment.name);
    this.username = environment.username;
    this.allowInsecureTls = environment.allowInsecureTls === true ? true : undefined;
    this.declared = environment.source === "settings";
    this.signInRequirement = options.signInRequirement ?? "none";
    this.authHint = environment.authHint;
    this.id = InstanceTreeItem.buildId(this);
    this.contextValue = resolveEnvironmentContextValue(this.declared, this.signInRequirement);
    const needsSignIn = this.signInRequirement !== "none";
    this.description = [
      issue ? formatEnvironmentIssueLabel(issue.kind) : undefined,
      needsSignIn ? SIGN_IN_REQUIRED_LABEL : undefined,
      this.declared ? SHARED_LABEL : undefined,
      this.name ? formatEnvironmentLabel(environment.url) : undefined,
      formatScopeLabel(environment.scope),
      environment.username
    ]
      .filter(Boolean)
      .join(" • ");
    this.iconPath = issue
      ? SERVER_ENVIRONMENT_ISSUE_ICON
      : needsSignIn
        ? SIGN_IN_ICON
        : SERVER_ENVIRONMENT_ICON;
    this.tooltip = buildEnvironmentTooltip(environment, issue, {
      name: this.name,
      declared: this.declared,
      needsSignIn
    });
  }
}

export class JobsFolderTreeItem extends vscode.TreeItem {
  static buildId(environment: JenkinsEnvironmentRef): string {
    return buildEnvironmentTreeItemId("jobs", environment);
  }

  constructor(
    public readonly environment: JenkinsEnvironmentRef,
    summary?: JobsFolderSummary,
    mode: JobFilterMode = "all"
  ) {
    super("Jobs", vscode.TreeItemCollapsibleState.Collapsed);
    this.id = JobsFolderTreeItem.buildId(environment);
    this.contextValue = "jobs";
    this.iconPath = FOLDER_ICON;
    const totals = summary
      ? formatJobsSummaryTooltip(summary)
      : "Browse jobs, pipelines, and folders";
    if (mode === "all") {
      this.description = summary ? formatJobsSummaryDescription(summary) : undefined;
      this.tooltip = totals;
    } else {
      const filter = mode === "failing" ? "Failing" : "Running";
      this.description = summary
        ? `${filter} • ${formatCountLabel(summary[mode], "match", "matches")}`
        : filter;
      this.tooltip = `Filter: ${filter} jobs. Counts apply to this level only. Expand folders to check their jobs.\n\n${totals}`;
    }
    this.accessibilityInformation = sectionAccessibility("Jobs", this.description);
  }
}

export class ActivityFolderTreeItem extends vscode.TreeItem {
  static buildId(environment: JenkinsEnvironmentRef): string {
    return buildEnvironmentTreeItemId("activity", environment);
  }

  constructor(
    public readonly environment: JenkinsEnvironmentRef,
    summary?: ActivityDisplaySummary
  ) {
    super("Activity", vscode.TreeItemCollapsibleState.Collapsed);
    this.id = ActivityFolderTreeItem.buildId(environment);
    this.contextValue = "activity";
    this.iconPath = PULSE_ICON;
    this.updateSummary(summary);
  }

  updateSummary(summary?: ActivityDisplaySummary): void {
    const groups = (summary?.groups ?? [])
      .filter((group) => group.displayedCount > 0)
      .map((group) => ({
        label: formatActivityGroupLabel(group.kind),
        count: formatBoundedCount(group.displayedCount, group.isTruncated)
      }));
    this.description = summary ? formatActivitySummaryDescription(summary, groups) : undefined;
    this.accessibilityInformation = sectionAccessibility("Activity", this.description);
    this.tooltip = summary
      ? formatActivitySummaryTooltip(summary, groups)
      : "Current Jenkins activity and jobs needing attention";
  }
}

export class ActivityGroupTreeItem extends vscode.TreeItem {
  static buildId(environment: JenkinsEnvironmentRef, group: ActivityGroupKind): string {
    return buildEnvironmentTreeItemId("activity-group", environment, group);
  }

  constructor(
    public readonly environment: JenkinsEnvironmentRef,
    public readonly group: ActivityGroupKind,
    displayedCount: number,
    isTruncated = false
  ) {
    const groupLabel = formatActivityGroupLabel(group);
    super(groupLabel, vscode.TreeItemCollapsibleState.Collapsed);
    this.id = ActivityGroupTreeItem.buildId(environment, group);
    this.contextValue = "activityGroup";
    this.iconPath = resolveActivityGroupIcon(group);
    this.description = formatBoundedCount(displayedCount, isTruncated);
    this.accessibilityInformation = sectionAccessibility(groupLabel, this.description);
    this.tooltip = formatActivityGroupTooltip(groupLabel, displayedCount, isTruncated);
  }
}

export class NodesFolderTreeItem extends vscode.TreeItem {
  static buildId(environment: JenkinsEnvironmentRef): string {
    return buildEnvironmentTreeItemId("nodes", environment);
  }

  constructor(
    public readonly environment: JenkinsEnvironmentRef,
    summary?: NodesFolderSummary
  ) {
    super("Nodes", vscode.TreeItemCollapsibleState.Collapsed);
    this.id = NodesFolderTreeItem.buildId(environment);
    this.contextValue = "nodes";
    this.iconPath = SERVER_ICON;
    this.description = summary ? formatNodesSummaryDescription(summary) : undefined;
    this.accessibilityInformation = sectionAccessibility("Nodes", this.description);
    this.tooltip = summary
      ? `Online: ${summary.online}\nOffline: ${summary.offline}`
      : "View build agents and their status";
  }
}

export class BuildQueueFolderTreeItem extends vscode.TreeItem {
  static buildId(environment: JenkinsEnvironmentRef): string {
    return buildEnvironmentTreeItemId("queue", environment);
  }

  constructor(
    public readonly environment: JenkinsEnvironmentRef,
    summary?: QueueFolderSummary
  ) {
    super("Build Queue", vscode.TreeItemCollapsibleState.Collapsed);
    this.contextValue = "queueFolder";
    this.iconPath = LIST_UNORDERED_ICON;
    this.id = BuildQueueFolderTreeItem.buildId(environment);
    this.description = summary
      ? summary.total > 0
        ? `${summary.total} waiting`
        : "Empty"
      : undefined;
    this.accessibilityInformation = sectionAccessibility("Build Queue", this.description);
    this.tooltip = summary
      ? `${formatCountLabel(summary.total, "item")} waiting to be built`
      : "Items waiting to be built";
  }
}

export class PinnedJobsFolderTreeItem extends vscode.TreeItem {
  static buildId(environment: JenkinsEnvironmentRef): string {
    return buildEnvironmentTreeItemId("pinned-root", environment);
  }

  constructor(
    public readonly environment: JenkinsEnvironmentRef,
    count?: number
  ) {
    super("Pinned", vscode.TreeItemCollapsibleState.Collapsed);
    this.id = PinnedJobsFolderTreeItem.buildId(environment);
    this.contextValue = "pinnedRoot";
    this.iconPath = PINNED_ICON;
    this.description = typeof count === "number" ? formatCountLabel(count, "job") : undefined;
    this.tooltip = "Quick access to pinned jobs and pipelines";
    this.accessibilityInformation = sectionAccessibility("Pinned", this.description);
  }
}

export class WatchedJobsFolderTreeItem extends vscode.TreeItem {
  static buildId(environment: JenkinsEnvironmentRef): string {
    return buildEnvironmentTreeItemId("watched-root", environment);
  }

  constructor(
    public readonly environment: JenkinsEnvironmentRef,
    count: number
  ) {
    super("Watched", vscode.TreeItemCollapsibleState.Collapsed);
    this.id = WatchedJobsFolderTreeItem.buildId(environment);
    this.contextValue = "watchedRoot";
    this.iconPath = WATCHED_ICON;
    this.description = formatCountLabel(count, "job");
    this.tooltip = "Monitor watched jobs and configure notifications";
    this.accessibilityInformation = sectionAccessibility("Watched", this.description);
  }
}

export class PinnedSectionTreeItem extends vscode.TreeItem {
  constructor() {
    super("Pinned", vscode.TreeItemCollapsibleState.None);
    this.contextValue = "pinnedSection";
    this.iconPath = PINNED_ICON;
  }
}

function sectionAccessibility(
  label: string,
  description?: string
): vscode.AccessibilityInformation {
  return { label: description ? `${label}, ${description}` : label };
}

function buildEnvironmentTooltip(
  environment: JenkinsEnvironment & { scope: EnvironmentScope },
  issue: InstanceTreeItemIssue | undefined,
  state: { name: string | undefined; declared: boolean; needsSignIn: boolean }
): string {
  const scopeLabel = formatScopeLabel(environment.scope);
  const { name } = state;
  const parts = name ? [`Name: ${name}`] : [];
  parts.push(environment.url, `Scope: ${scopeLabel}`);
  if (environment.username) {
    parts.push(`User: ${environment.username}`);
  }
  if (environment.allowInsecureTls === true) {
    parts.push("TLS verification disabled");
  }
  if (state.declared) {
    parts.push("Shared through jenkinsWorkbench.environments settings");
  }
  if (state.needsSignIn) {
    parts.push(SIGN_IN_REQUIRED_LABEL);
  }
  if (issue) {
    parts.push("", `${formatEnvironmentIssueLabel(issue.kind)}: ${issue.message}`);
  }
  return parts.join("\n");
}

function formatJobsSummaryDescription(summary: JobsFolderSummary): string {
  const parts = [formatCountLabel(summary.total, "item")];
  if (summary.running > 0) {
    parts.push(`${summary.running} running`);
  }
  if (summary.disabled > 0) {
    parts.push(`${summary.disabled} disabled`);
  }
  return parts.join(" • ");
}

function formatJobsSummaryTooltip(summary: JobsFolderSummary): string {
  const parts = [
    `Total: ${summary.total}`,
    `Jobs: ${summary.jobs}`,
    `Pipelines: ${summary.pipelines}`,
    `Folders: ${summary.folders}`
  ];
  if (summary.failing > 0) parts.push(`Failing: ${summary.failing}`);
  if (summary.running > 0) {
    parts.push(`Running: ${summary.running}`);
  }
  if (summary.disabled > 0) {
    parts.push(`Disabled: ${summary.disabled}`);
  }
  return parts.join("\n");
}

function formatNodesSummaryDescription(summary: NodesFolderSummary): string {
  const parts = [`${summary.online} online`];
  if (summary.offline > 0) {
    parts.push(`${summary.offline} offline`);
  }
  return parts.join(" • ");
}

interface FormattedActivityGroup {
  label: string;
  count: string;
}

function formatActivitySummaryDescription(
  summary: ActivityDisplaySummary,
  groups: readonly FormattedActivityGroup[]
): string {
  // Keep the most urgent group visible, with a full breakdown on hover.
  const compact = groups.length > 2;
  const visible = compact ? groups.slice(0, 1) : groups;
  const parts = visible.map(({ label, count }) => `${count} ${label.toLowerCase()}`);
  if (compact) {
    parts.push(`${formatBoundedCount(summary.displayedTotal, summary.isTruncated)} total`);
  }
  if (summary.scanLimited) parts.unshift("Partial scan");
  return parts.length > 0 ? parts.join(" • ") : "No activity";
}

function formatActivitySummaryTooltip(
  summary: ActivityDisplaySummary,
  groups: readonly FormattedActivityGroup[]
): string {
  if (!summary.scanLimited && summary.displayedTotal === 0) {
    return "No jobs are failing, unstable, running, or awaiting input.";
  }
  const parts = groups.map(({ label, count }) => `${label}: ${count}`);
  if (summary.scanLimited)
    parts.push("The scan reached its job or folder limit. More activity may exist.");
  if (summary.isTruncated) {
    parts.push("", "Lists are capped; + means more may exist.");
  }
  return parts.join("\n");
}

function formatActivityGroupTooltip(
  groupLabel: string,
  displayedCount: number,
  isTruncated: boolean
): string {
  const jobs = formatCountLabel(displayedCount, "job");
  return isTruncated
    ? `Showing the first ${jobs} (${groupLabel.toLowerCase()}); more may exist.`
    : `${jobs} (${groupLabel.toLowerCase()})`;
}

function resolveActivityGroupIcon(group: ActivityGroupKind): vscode.ThemeIcon {
  switch (group) {
    case "awaitingInput":
      return ACTIVITY_GROUP_AWAITING_INPUT_ICON;
    case "failing":
      return ACTIVITY_GROUP_FAILING_ICON;
    case "unstable":
      return ACTIVITY_GROUP_UNSTABLE_ICON;
    case "running":
      return ACTIVITY_GROUP_RUNNING_ICON;
  }
}
