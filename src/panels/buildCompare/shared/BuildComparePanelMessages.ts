import { asRecord, hasMessageType, isPlainRecord } from "../../../shared/runtimeGuards";
import {
  type BuildCompareConsoleSectionViewModel,
  type BuildCompareParametersSectionViewModel,
  type BuildCompareViewModel,
  type CompareSectionStatus,
  compareSectionStatuses
} from "./BuildCompareContracts";
import {
  type BuildComparePanelSerializedState,
  isBuildComparePanelState
} from "./BuildComparePanelWebviewState";
import { isSourceModel, type SourceActionMessage, type SourceUpdateMessage } from "./SourceChanges";

const comparisonActions = [
  "baseline",
  "target",
  "previous",
  "successful",
  "copy",
  "history"
] as const;
export type ComparisonAction = (typeof comparisonActions)[number];

export interface ComparisonActionMessage {
  type: "comparisonAction";
  revision: number;
  action: ComparisonAction;
  retry?: true;
}

export interface SwapBuildsMessage {
  revision?: number;
  type: "swapBuilds";
}

/** Posted by the webview after mount so the host can re-send pending sections. */
export interface BuildCompareReadyMessage {
  type: "buildCompareReady";
}

/** Posted by the webview to re-run the comparison load, e.g. after errors. */
export interface RefreshBuildCompareMessage {
  type: "refreshBuildCompare";
  revision?: number;
}

export interface OpenBuildDetailsMessage {
  type: "openBuildDetails";
  revision?: number;
  side: "baseline" | "target";
}

export interface UpdateConsoleSectionMessage {
  type: "updateConsoleSection";
  revision?: number;
  console: BuildCompareConsoleSectionViewModel;
}

/**
 * Replaces the rendered comparison after a refresh or swap without reloading
 * the webview, so scroll position, collapsed sections, and toasts survive.
 */
export interface UpdateBuildCompareMessage {
  type: "updateBuildCompare";
  external?: boolean;
  model: BuildCompareViewModel;
  panelState: BuildComparePanelSerializedState;
}

/** A refresh or swap failed; the webview keeps the last good comparison. */
export interface BuildCompareRefreshFailedMessage {
  type: "buildCompareRefreshFailed";
  external?: boolean;
  revision?: number;
  message: string;
}

export interface UpdateParameterSectionMessage {
  type: "updateParameterSection";
  revision: number;
  parameters: BuildCompareParametersSectionViewModel;
}

export type BuildCompareOutgoingMessage =
  | UpdateParameterSectionMessage
  | { type: "comparisonActionEnded"; revision: number }
  | { type: "replacementStarted"; revision: number }
  | SourceUpdateMessage
  | UpdateConsoleSectionMessage
  | UpdateBuildCompareMessage
  | BuildCompareRefreshFailedMessage;
export type BuildCompareIncomingMessage =
  | SourceActionMessage
  | ComparisonActionMessage
  | SwapBuildsMessage
  | OpenBuildDetailsMessage
  | BuildCompareReadyMessage
  | RefreshBuildCompareMessage;

export function createComparisonActionMessage(
  action: ComparisonAction | "refresh" | "swap",
  revision: number | undefined,
  retry: boolean
): BuildCompareIncomingMessage | undefined {
  if (action === "refresh") return { type: "refreshBuildCompare", revision };
  if (action === "swap") return { type: "swapBuilds", revision };
  if (revision === undefined) return;
  return { type: "comparisonAction", action, revision, ...(retry && { retry: true }) };
}

export function parseBuildCompareOutgoingMessage(
  message: unknown
): BuildCompareOutgoingMessage | undefined {
  const record = asRecord(message);
  if (!record) {
    return undefined;
  }

  if (record.revision !== undefined && !isRevision(record.revision)) return undefined;
  const revision = record.revision === undefined ? {} : { revision: record.revision };
  if (record.external !== undefined && typeof record.external !== "boolean") return;
  const source = record.external ? { external: true } : {};
  switch (record.type) {
    case "replacementStarted":
    case "comparisonActionEnded":
      return isRevision(record.revision)
        ? { type: record.type, revision: record.revision }
        : undefined;
    case "updateSourceChanges":
      return parseSourceUpdate(record);
    case "updateParameterSection":
      return parseParameterUpdate(record);
    case "updateConsoleSection":
      return isBuildCompareConsoleSectionViewModel(record.console)
        ? { type: "updateConsoleSection", console: record.console, ...revision }
        : undefined;
    case "updateBuildCompare":
      return parseComparisonUpdate(record, source);
    case "buildCompareRefreshFailed":
      return typeof record.message === "string"
        ? { type: "buildCompareRefreshFailed", message: record.message, ...revision, ...source }
        : undefined;
    default:
      return undefined;
  }
}

function parseParameterUpdate(
  record: Record<string, unknown>
): UpdateParameterSectionMessage | undefined {
  return isRevision(record.revision) && isParameterSection(record.parameters)
    ? { type: "updateParameterSection", revision: record.revision, parameters: record.parameters }
    : undefined;
}

function parseSourceUpdate(record: Record<string, unknown>): SourceUpdateMessage | undefined {
  return isRevision(record.revision) && isSourceModel(record.source)
    ? { type: "updateSourceChanges", revision: record.revision, source: record.source }
    : undefined;
}

function parseComparisonUpdate(
  record: Record<string, unknown>,
  source: { external?: boolean }
): UpdateBuildCompareMessage | undefined {
  return isBuildCompareViewModelShape(record.model) && isBuildComparePanelState(record.panelState)
    ? {
        type: "updateBuildCompare",
        model: record.model,
        panelState: record.panelState,
        ...source
      }
    : undefined;
}

const LIST_FIELDS_BY_SECTION = {
  tests: [
    "newFailures",
    "stillFailing",
    "newPasses",
    "addedTests",
    "removedTests",
    "otherChanges",
    "ambiguousTests"
  ],
  parameters: ["items"],
  changesets: ["baselineItems", "targetItems"],
  stages: ["items"]
} as const;

/**
 * Structural check for host-produced view models: validates the fields the
 * webview dereferences unconditionally, not every leaf value.
 */
function isBuildCompareViewModelShape(value: unknown): value is BuildCompareViewModel {
  if (!isPlainRecord(value)) {
    return false;
  }
  if (value.revision !== undefined && !isRevision(value.revision)) return false;
  if (
    value.access !== undefined &&
    value.access !== "history" &&
    value.access !== "sameJob" &&
    value.access !== "readOnly"
  )
    return false;
  if (!isBuildShape(value.baseline) || !isBuildShape(value.target)) {
    return false;
  }
  if (!Array.isArray(value.errors) || !value.errors.every((error) => typeof error === "string")) {
    return false;
  }
  for (const [sectionKey, listFields] of Object.entries(LIST_FIELDS_BY_SECTION)) {
    const section = value[sectionKey];
    if (!isSectionBaseShape(section)) {
      return false;
    }
    if (!listFields.every((field) => Array.isArray(section[field]))) {
      return false;
    }
  }
  return isSourceModel(value.source) && isBuildCompareConsoleSectionViewModel(value.console);
}

function isBuildShape(value: unknown): boolean {
  return (
    isPlainRecord(value) &&
    typeof value.displayName === "string" &&
    typeof value.buildNumberLabel === "string" &&
    typeof value.buildUrl === "string"
  );
}

function isSectionBaseShape(value: unknown): value is Record<string, unknown> {
  return (
    isPlainRecord(value) &&
    compareSectionStatuses.includes(value.status as CompareSectionStatus) &&
    typeof value.summaryLabel === "string"
  );
}

function isParameterSection(value: unknown): value is BuildCompareParametersSectionViewModel {
  return (
    isSectionBaseShape(value) &&
    Number.isSafeInteger(value.unchangedCount) &&
    Array.isArray(value.items) &&
    value.items.every(
      (item) =>
        isPlainRecord(item) &&
        typeof item.name === "string" &&
        (item.changeType === "added" ||
          item.changeType === "removed" ||
          item.changeType === "changed" ||
          item.changeType === "notCompared") &&
        isOptionalString(item.baselineValue) &&
        isOptionalString(item.targetValue)
    )
  );
}

function isBuildCompareConsoleSectionViewModel(
  value: unknown
): value is BuildCompareConsoleSectionViewModel {
  return (
    isSectionBaseShape(value) &&
    isOptionalString(value.detail) &&
    isOptionalString(value.divergenceLineLabel) &&
    isConsoleSnippetLines(value.baselineLines) &&
    isConsoleSnippetLines(value.targetLines)
  );
}

function isOptionalString(value: unknown): boolean {
  return value === undefined || typeof value === "string";
}

function isConsoleSnippetLines(value: unknown): boolean {
  return Array.isArray(value) && value.every(isConsoleSnippetLine);
}

function isConsoleSnippetLine(value: unknown): boolean {
  return (
    isPlainRecord(value) &&
    typeof value.lineNumber === "number" &&
    typeof value.text === "string" &&
    typeof value.highlight === "boolean"
  );
}

function isRevision(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isActionShape(message: Record<string, unknown>, ...fields: string[]) {
  return (
    isPlainRecord(message) &&
    (message.revision === undefined || isRevision(message.revision)) &&
    Object.keys(message).every(
      (key) => key === "type" || key === "revision" || fields.includes(key)
    )
  );
}

export function isComparisonActionMessage(message: unknown): message is ComparisonActionMessage {
  return (
    hasMessageType(message, "comparisonAction") &&
    isActionShape(message, "action", "retry") &&
    (message.retry === undefined || message.retry === true) &&
    isRevision(message.revision) &&
    comparisonActions.includes(message.action as ComparisonAction)
  );
}

export function isSwapBuildsMessage(message: unknown): message is SwapBuildsMessage {
  return hasMessageType(message, "swapBuilds") && isActionShape(message);
}

export function isBuildCompareReadyMessage(message: unknown): message is BuildCompareReadyMessage {
  return hasMessageType(message, "buildCompareReady") && isActionShape(message);
}

export function isRefreshBuildCompareMessage(
  message: unknown
): message is RefreshBuildCompareMessage {
  return hasMessageType(message, "refreshBuildCompare") && isActionShape(message);
}

export function isOpenBuildDetailsMessage(message: unknown): message is OpenBuildDetailsMessage {
  return (
    hasMessageType(message, "openBuildDetails") &&
    isActionShape(message, "side") &&
    (message.side === "baseline" || message.side === "target")
  );
}
