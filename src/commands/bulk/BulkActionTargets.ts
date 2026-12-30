import { resolveBuildMutationTarget, resolveExactJobUrlForEnvironment } from "../../jenkins/urls";
import type { FollowedQueueItem } from "../../services/buildFollow/BuildFollowTypes";
import { isBuildQueueId } from "../../shared/build/BuildCompletionEvidence";
import { resolveTreeItemLabel } from "../../tree/TreeItemLabels";
import {
  BuildTreeItem,
  JobTreeItem,
  QueueItemTreeItem,
  StalePinnedJobTreeItem,
  type WorkbenchTreeElement
} from "../../tree/TreeItems";
import {
  type BuildActionTarget,
  type JenkinsJobTarget,
  treeBuildActionTarget
} from "../build/BuildCommandTargets";

export const BULK_ACTIONS = [
  "stop",
  "terminate",
  "kill",
  "cancel",
  "watch",
  "unwatch",
  "pin",
  "unpin"
] as const;

export type BulkAction = (typeof BULK_ACTIONS)[number];

export type QueueSelection = FollowedQueueItem & { inQueueSince?: number };
type JobSelection = JenkinsJobTarget & { jobKind?: "job" | "pipeline"; aliases?: string[] };
export type BulkSelection =
  | { picked: "build"; item: BuildActionTarget }
  | { picked: "queue"; item: QueueSelection }
  | { picked: "job"; item: JobSelection };
export type BulkItem = WorkbenchTreeElement | BulkSelection;

export type BulkActionTarget = Target<string[]>;
type PendingTarget = Target<Set<string>>;

type Target<Aliases> =
  | { kind: "build"; item: BuildActionTarget; url: string }
  | { kind: "queue"; item: QueueSelection }
  | { kind: "job"; item: JobSelection; url: string; aliases: Aliases };

export function isBulkActionEligible(action: BulkAction, item: BulkItem): boolean {
  if ("picked" in item) {
    if (item.picked === "build")
      return (
        (action === "stop" || action === "terminate" || action === "kill") && !!item.item.isBuilding
      );
    if (item.picked === "queue") return action === "cancel";
    return action === "watch" || action === "unwatch" || action === "pin" || action === "unpin";
  }
  switch (action) {
    case "stop":
    case "terminate":
    case "kill":
      return item instanceof BuildTreeItem && item.isBuilding;
    case "cancel":
      return item instanceof QueueItemTreeItem;
    case "unpin":
      return item instanceof JobTreeItem || item instanceof StalePinnedJobTreeItem;
    default:
      return item instanceof JobTreeItem;
  }
}

export function resolveBulkActionTargets(action: BulkAction, items: readonly BulkItem[]) {
  const incompatible: BulkReportItem[] = [];
  const duplicates: BulkReportItem[] = [];
  // A conflicting identity stays excluded even if a third alias is selected.
  const seen = new Map<string, PendingTarget | null>();
  for (const item of items) {
    const report = "picked" in item ? item.item : item;
    const resolved = isBulkActionEligible(action, item) ? resolveTarget(item) : undefined;
    if (!resolved) {
      incompatible.push(report);
      continue;
    }
    const { target, identity } = resolved;
    const key = JSON.stringify([
      target.item.environment.scope,
      target.item.environment.environmentId,
      target.kind,
      identity
    ]);
    const existing = seen.get(key);
    if (existing !== undefined) {
      duplicates.push(report);
      if (existing && !mergeDuplicate(existing, target)) {
        incompatible.push(existing.item);
        seen.set(key, null);
      }
      continue;
    }
    seen.set(key, target);
  }
  return { targets: finalizeTargets(seen.values()), incompatible, duplicates };
}

function finalizeTargets(pending: Iterable<PendingTarget | null>): BulkActionTarget[] {
  const targets: BulkActionTarget[] = [];
  for (const target of pending) {
    if (!target) continue;
    targets.push(target.kind === "job" ? { ...target, aliases: [...target.aliases] } : target);
  }
  return targets;
}

/** Merge stronger queue evidence or job aliases. Conflicting runs cannot be combined. */
function mergeDuplicate(existing: PendingTarget, target: PendingTarget): boolean {
  if (existing.kind === "build" && target.kind === "build" && isBuildQueueId(target.item.queueId)) {
    const queueId = target.item.queueId;
    if (isBuildQueueId(existing.item.queueId)) return existing.item.queueId === queueId;
    existing.item = { ...existing.item, queueId };
  }
  if (existing.kind === "job" && target.kind === "job") {
    for (const alias of target.aliases) existing.aliases.add(alias);
  }
  return true;
}

export function resolveStopTarget(item: BuildActionTarget) {
  if (!item.isBuilding) return undefined;
  const run = resolveBuildMutationTarget(
    item.environment.url,
    item.buildUrl,
    item.buildNumber,
    item.sourceUrlKind
  );
  if (!run) return undefined;
  return { target: { kind: "build" as const, item, url: run.url }, identity: run.identity };
}

export type BulkReportItem = WorkbenchTreeElement | BulkActionTarget["item"];

function resolveTarget(source: BulkItem): { target: PendingTarget; identity: string } | undefined {
  const picked = "picked" in source ? source : toSelection(source);
  if (!picked) return;
  if (picked.picked === "build") {
    return resolveStopTarget(picked.item);
  }
  if (picked.picked === "queue")
    return {
      target: { kind: "queue", item: picked.item },
      identity: String(picked.item.queueId)
    };
  const item = picked.item;
  const url =
    resolveExactJobUrlForEnvironment(item.environment.url, item.jobUrl, "comparison") ??
    item.jobUrl;
  return {
    target: {
      kind: "job",
      item,
      url,
      aliases: new Set([item.jobUrl, url, ...(item.aliases ?? [])])
    },
    identity: url
  };
}

function toSelection(item: WorkbenchTreeElement): BulkSelection | undefined {
  if (item instanceof BuildTreeItem) {
    const build = treeBuildActionTarget(item);
    return build && { picked: "build", item: build };
  }
  const label = resolveTreeItemLabel(item) ?? "item";
  if (item instanceof QueueItemTreeItem) {
    const { environment, queueId, taskUrl } = item;
    return { picked: "queue", item: { environment, queueId, label, taskUrl } };
  }
  if (item instanceof JobTreeItem || item instanceof StalePinnedJobTreeItem) {
    return {
      picked: "job",
      item: {
        environment: item.environment,
        jobUrl: item.jobUrl,
        label,
        jobKind: "presentation" in item ? item.presentation : item.jobKind
      }
    };
  }
  return undefined;
}
