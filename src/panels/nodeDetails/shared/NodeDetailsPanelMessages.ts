import { isFiniteNumber } from "../../../shared/numbers";
import type { OpenExternalMessage } from "../../../shared/runtimeGuards";
import {
  asRecord,
  hasMessageType,
  isOpenExternalMessage,
  isPlainRecord,
  parseSetLoadingOutgoingMessage
} from "../../../shared/runtimeGuards";
import type { NodeAgentLogState } from "./NodeAgentLogContracts";
import type { NodeDetailsViewModel, NodeStatusClass } from "./NodeDetailsContracts";
import { isNodeDetailsTab, type NodeDetailsTab } from "./NodeDetailsTabs";

export interface NodeDetailsUpdateMessage {
  type: "updateNodeDetails";
  payload: NodeDetailsViewModel;
}

export interface NodeDetailsCopyJsonResultMessage {
  type: "copyNodeJsonResult";
  success: boolean;
}

export type NodeDetailsOutgoingMessage =
  | NodeDetailsUpdateMessage
  | NodeDetailsCopyJsonResultMessage
  | { type: "updateNodeAgentLog"; payload: NodeAgentLogState }
  | { type: "copyNodeAgentLogResult"; success: boolean }
  | { type: "setLoading"; value: boolean };

export interface RefreshNodeDetailsMessage {
  type: "refreshNodeDetails";
}

export interface LoadAdvancedNodeDetailsMessage {
  type: "loadAdvancedNodeDetails";
}

export interface TakeNodeOfflineMessage {
  type: "takeNodeOffline";
}

export interface BringNodeOnlineMessage {
  type: "bringNodeOnline";
}

export interface LaunchNodeAgentMessage {
  type: "launchNodeAgent";
}

export type { OpenExternalMessage };

export interface CopyNodeJsonMessage {
  type: "copyNodeJson";
  content: string;
}

const NODE_MANAGEMENT_ACTIONS = [
  "editNodeLabels",
  "disconnectNodeAgent",
  "copyNode",
  "deleteNode"
] as const;

export type NodeManagementAction = (typeof NODE_MANAGEMENT_ACTIONS)[number];

const NODE_MANAGEMENT_ACTION_VALUES: readonly string[] = NODE_MANAGEMENT_ACTIONS;

export type NodeDetailsIncomingMessage =
  | { type: NodeManagementAction }
  | { type: "setNodeDetailsTab"; tab: NodeDetailsTab }
  | { type: "setNodeAgentLogFollowing"; following: boolean }
  | { type: "refreshNodeAgentLog" }
  | { type: "copyNodeAgentLog" }
  | RefreshNodeDetailsMessage
  | LoadAdvancedNodeDetailsMessage
  | TakeNodeOfflineMessage
  | BringNodeOnlineMessage
  | LaunchNodeAgentMessage
  | OpenExternalMessage
  | CopyNodeJsonMessage;

const NODE_STATUS_CLASSES: ReadonlySet<string> = new Set<NodeStatusClass>([
  "online",
  "offline",
  "idle",
  "temporary",
  "unknown"
]);

const REQUIRED_STRING_FIELDS = [
  "environmentLabel",
  "displayName",
  "name",
  "updatedAt",
  "statusLabel",
  "activityLabel",
  "executorsLabel",
  "rawJson"
] as const;

const OPTIONAL_STRING_FIELDS = [
  "description",
  "url",
  "offlineReason",
  "jnlpAgentLabel",
  "launchSupportedLabel",
  "manualLaunchLabel"
] as const;

const REQUIRED_BOOLEAN_FIELDS = [
  "detailsAvailable",
  "refreshFailed",
  "isOffline",
  "isTemporarilyOffline",
  "canTakeOffline",
  "canBringOnline",
  "canLaunchAgent",
  "canOpenAgentInstructions",
  "advancedLoaded"
] as const;

const QUEUED_WORK_ARRAY_FIELDS = [
  "matchingQueueItems",
  "anyQueueItems",
  "selfLabelQueueItems"
] as const;

function isString(value: unknown): boolean {
  return typeof value === "string";
}

function isArrayOf(value: unknown, isEntry: (entry: unknown) => boolean): boolean {
  return Array.isArray(value) && value.every(isEntry);
}

function isNodeExecutorViewModel(value: unknown): boolean {
  return (
    isPlainRecord(value) &&
    typeof value.id === "string" &&
    typeof value.statusLabel === "string" &&
    typeof value.isIdle === "boolean" &&
    (value.progressPercent === undefined || typeof value.progressPercent === "number") &&
    (value.progressLabel === undefined || typeof value.progressLabel === "string") &&
    (value.workDurationLabel === undefined || typeof value.workDurationLabel === "string") &&
    (value.workDurationMs === undefined || typeof value.workDurationMs === "number")
  );
}

function isNodeMonitorViewModel(value: unknown): boolean {
  return (
    isPlainRecord(value) &&
    typeof value.key === "string" &&
    typeof value.summary === "string" &&
    (value.warning === undefined || typeof value.warning === "boolean")
  );
}

export function isNodeDetailsViewModel(value: unknown): value is NodeDetailsViewModel {
  if (!isPlainRecord(value)) {
    return false;
  }
  if (!REQUIRED_STRING_FIELDS.every((field) => typeof value[field] === "string")) {
    return false;
  }
  if (
    !OPTIONAL_STRING_FIELDS.every(
      (field) => value[field] === undefined || typeof value[field] === "string"
    )
  ) {
    return false;
  }
  if (
    !["canManageNode", "canDisconnectAgent"].every(
      (field) => value[field] === undefined || typeof value[field] === "boolean"
    )
  ) {
    return false;
  }
  if (!REQUIRED_BOOLEAN_FIELDS.every((field) => typeof value[field] === "boolean")) {
    return false;
  }
  if (value.offlineSinceMs !== undefined && !isFiniteNumber(value.offlineSinceMs)) {
    return false;
  }
  if (typeof value.statusClass !== "string" || !NODE_STATUS_CLASSES.has(value.statusClass)) {
    return false;
  }
  if (!isArrayOf(value.labels, isString) || !isArrayOf(value.errors, isString)) {
    return false;
  }
  if (
    !isArrayOf(value.executors, isNodeExecutorViewModel) ||
    !isArrayOf(value.oneOffExecutors, isNodeExecutorViewModel) ||
    !isArrayOf(value.monitorData, isNodeMonitorViewModel) ||
    !isArrayOf(value.loadStatistics, isNodeMonitorViewModel)
  ) {
    return false;
  }
  const queuedWork = value.queuedWork;
  if (queuedWork === null) return true;
  if (!isPlainRecord(queuedWork)) {
    return false;
  }
  return QUEUED_WORK_ARRAY_FIELDS.every((field) => isArrayOf(queuedWork[field], isPlainRecord));
}

export function parseNodeDetailsOutgoingMessage(
  message: unknown
): NodeDetailsOutgoingMessage | undefined {
  const record = asRecord(message);
  if (!record) {
    return undefined;
  }

  switch (record.type) {
    case "setLoading": {
      return parseSetLoadingOutgoingMessage(record);
    }
    case "updateNodeDetails": {
      const payload = record.payload;
      if (!isNodeDetailsViewModel(payload)) {
        return undefined;
      }
      return { type: "updateNodeDetails", payload };
    }
    case "updateNodeAgentLog": {
      const payload = record.payload;
      if (!isNodeAgentLogState(payload)) {
        return undefined;
      }
      return { type: "updateNodeAgentLog", payload };
    }
    case "copyNodeAgentLogResult":
    case "copyNodeJsonResult": {
      if (typeof record.success !== "boolean") {
        return undefined;
      }
      return { type: record.type, success: record.success };
    }
    default:
      return undefined;
  }
}

export function isRefreshNodeDetailsMessage(
  message: unknown
): message is RefreshNodeDetailsMessage {
  return hasMessageType(message, "refreshNodeDetails");
}

export function isLoadAdvancedNodeDetailsMessage(
  message: unknown
): message is LoadAdvancedNodeDetailsMessage {
  return hasMessageType(message, "loadAdvancedNodeDetails");
}

export { isOpenExternalMessage };

export function isTakeNodeOfflineMessage(message: unknown): message is TakeNodeOfflineMessage {
  return hasMessageType(message, "takeNodeOffline");
}

export function isBringNodeOnlineMessage(message: unknown): message is BringNodeOnlineMessage {
  return hasMessageType(message, "bringNodeOnline");
}

export function isLaunchNodeAgentMessage(message: unknown): message is LaunchNodeAgentMessage {
  return hasMessageType(message, "launchNodeAgent");
}

export function isCopyNodeJsonMessage(message: unknown): message is CopyNodeJsonMessage {
  if (!hasMessageType(message, "copyNodeJson")) {
    return false;
  }
  return typeof message.content === "string";
}

function isNodeAgentLogState(value: unknown): value is NodeAgentLogState {
  return (
    isPlainRecord(value) &&
    typeof value.text === "string" &&
    typeof value.loading === "boolean" &&
    typeof value.following === "boolean" &&
    typeof value.omitted === "boolean" &&
    (value.catchingUp === undefined || typeof value.catchingUp === "boolean") &&
    (value.error === undefined || typeof value.error === "string")
  );
}

export function isNodeManagementMessage(
  message: unknown
): message is { type: NodeManagementAction } {
  return (
    isPlainRecord(message) &&
    typeof message.type === "string" &&
    NODE_MANAGEMENT_ACTION_VALUES.includes(message.type)
  );
}

export function isSetNodeDetailsTabMessage(
  message: unknown
): message is { type: "setNodeDetailsTab"; tab: NodeDetailsTab } {
  return (
    hasMessageType(message, "setNodeDetailsTab") &&
    typeof message.tab === "string" &&
    isNodeDetailsTab(message.tab)
  );
}

export function isSetNodeAgentLogFollowingMessage(
  message: unknown
): message is { type: "setNodeAgentLogFollowing"; following: boolean } {
  return (
    hasMessageType(message, "setNodeAgentLogFollowing") && typeof message.following === "boolean"
  );
}
