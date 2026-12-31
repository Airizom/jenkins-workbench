import * as vscode from "vscode";
import type { JenkinsEnvironmentRef } from "../../jenkins/JenkinsEnvironmentRef";
import { trimToUndefined } from "../../shared/stringValues";
import { formatQueueItemDescription } from "../formatters";
import { buildEnvironmentTreeItemId } from "./TreeItemIds";

const CLOCK_ICON = new vscode.ThemeIcon("clock");

type QueueTreeItemData = {
  id: number;
  name: string;
  position: number;
  reason?: string;
  inQueueSince?: number;
  taskUrl?: string;
};

export class QueueItemTreeItem extends vscode.TreeItem {
  static buildId(environment: JenkinsEnvironmentRef, queueId: number): string {
    return buildEnvironmentTreeItemId("queue-item", environment, queueId);
  }

  public readonly queueId: number;
  public readonly inQueueSince?: number;
  public readonly taskUrl?: string;

  constructor(
    public readonly environment: JenkinsEnvironmentRef,
    item: QueueTreeItemData
  ) {
    super(item.name, vscode.TreeItemCollapsibleState.None);
    this.queueId = item.id;
    this.inQueueSince = item.inQueueSince;
    this.taskUrl = item.taskUrl;
    this.id = QueueItemTreeItem.buildId(environment, item.id);
    this.contextValue = "queueItem";
    this.description = formatQueueItemDescription(item.position, item.inQueueSince);
    this.tooltip = this.buildTooltip(item);
    this.accessibilityInformation = {
      label: [item.name, this.description, trimToUndefined(item.reason), `Queue ID ${item.id}`]
        .filter(Boolean)
        .join(", ")
    };
    this.iconPath = CLOCK_ICON;
  }

  private buildTooltip(item: QueueTreeItemData): string {
    const parts: string[] = [];
    const normalizedReason = trimToUndefined(item.reason);
    if (normalizedReason) {
      parts.push(normalizedReason);
    } else {
      parts.push("Waiting in queue");
    }
    if (item.taskUrl) {
      parts.push(item.taskUrl);
    }
    parts.push(`Queue ID: ${item.id}`);
    if (typeof item.inQueueSince === "number") {
      parts.push(`Queued since: ${new Date(item.inQueueSince).toLocaleString()}`);
    }
    return parts.join("\n");
  }
}
