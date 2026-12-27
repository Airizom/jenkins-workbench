import type { JenkinsEnvironmentRef } from "../../../jenkins/JenkinsEnvironmentRef";
import { isBuildQueueId } from "../../../shared/build/BuildCompletionEvidence";
import { isPlainRecord } from "../../../shared/runtimeGuards";
import type { SerializedEnvironmentState } from "../../shared/webview/WebviewPanelState";
import {
  createEnvironmentScopedPanelState,
  isNonEmptyString,
  validateEnvironmentScopedPanelState
} from "../../shared/webview/WebviewPanelState";

import type { SourceLayout, SourceView } from "./SourceChanges";

const BUILD_COMPARE_SECTION_IDS = [
  "tests",
  "parameters",
  "source",
  "changesets",
  "stages",
  "console"
] as const;

export type BuildCompareSectionId = (typeof BUILD_COMPARE_SECTION_IDS)[number];

/**
 * Webview-owned UI state persisted alongside the build pair. Sections the user
 * toggled away from their default (open, or collapsed when nothing changed) are
 * recorded explicitly.
 */
export interface BuildComparePanelUiState {
  sourceView?: SourceView;
  sourceLayout?: SourceLayout;
  collapsedSections?: BuildCompareSectionId[];
  expandedSections?: BuildCompareSectionId[];
}

export interface BuildComparePanelSerializedState extends SerializedEnvironmentState {
  baselineBuildUrl: string;
  targetBuildUrl: string;
  /** Corroborate saved runs after reload. Older panels had only the URLs. */
  controllerUrl?: string;
  /** Route hint only. Restoration rechecks the owner's identity and authorization. */
  historyJobUrl?: string;
  baselineQueueId?: number;
  targetQueueId?: number;
  baselineResult?: string;
  targetResult?: string;
  /**
   * Best-effort UI state written by the webview, possibly by an older version.
   * Read it through normalizeBuildComparePanelUiState.
   */
  compareUi?: unknown;
}

export function createBuildComparePanelState(
  environment: JenkinsEnvironmentRef,
  baselineBuildUrl: string,
  targetBuildUrl: string
): BuildComparePanelSerializedState {
  return createEnvironmentScopedPanelState(environment, {
    baselineBuildUrl,
    targetBuildUrl
  });
}

export function isBuildComparePanelState(
  value: unknown
): value is BuildComparePanelSerializedState {
  return validateEnvironmentScopedPanelState(
    value,
    (record) =>
      isNonEmptyString(record.baselineBuildUrl) &&
      isNonEmptyString(record.targetBuildUrl) &&
      (record.historyJobUrl === undefined || isNonEmptyString(record.historyJobUrl)) &&
      (record.controllerUrl === undefined || isNonEmptyString(record.controllerUrl)) &&
      (record.baselineQueueId === undefined || isBuildQueueId(record.baselineQueueId)) &&
      (record.targetQueueId === undefined || isBuildQueueId(record.targetQueueId)) &&
      (record.baselineResult === undefined || isNonEmptyString(record.baselineResult)) &&
      (record.targetResult === undefined || isNonEmptyString(record.targetResult)) &&
      (typeof record.compareUi === "undefined" || isPlainRecord(record.compareUi))
  );
}

export function updateBuildComparePanelState(
  state: BuildComparePanelSerializedState,
  baselineBuildUrl: string,
  targetBuildUrl: string
): BuildComparePanelSerializedState {
  const baseline = savedRun(state, baselineBuildUrl);
  const target = savedRun(state, targetBuildUrl);
  return {
    ...state,
    baselineQueueId: baseline?.queueId,
    targetQueueId: target?.queueId,
    baselineResult: baseline?.result,
    targetResult: target?.result,
    baselineBuildUrl,
    targetBuildUrl
  };
}

function savedRun(state: BuildComparePanelSerializedState, url: string) {
  if (url === state.baselineBuildUrl)
    return { queueId: state.baselineQueueId, result: state.baselineResult };
  if (url === state.targetBuildUrl)
    return { queueId: state.targetQueueId, result: state.targetResult };
  return undefined;
}

function isBuildCompareSectionId(value: unknown): value is BuildCompareSectionId {
  return BUILD_COMPARE_SECTION_IDS.includes(value as BuildCompareSectionId);
}

function normalizeSectionIds(value: unknown): BuildCompareSectionId[] {
  return Array.isArray(value) ? [...new Set(value.filter(isBuildCompareSectionId))] : [];
}

export function normalizeBuildComparePanelUiState(value: unknown): BuildComparePanelUiState {
  if (!isPlainRecord(value)) {
    return {};
  }
  const collapsedSections = normalizeSectionIds(value.collapsedSections);
  // A section is either explicitly collapsed or explicitly expanded, never both.
  const expandedSections = normalizeSectionIds(value.expandedSections).filter(
    (id) => !collapsedSections.includes(id)
  );
  return {
    ...((value.sourceView === "commits" || value.sourceView === "files") && {
      sourceView: value.sourceView
    }),
    ...((value.sourceLayout === "flat" || value.sourceLayout === "tree") && {
      sourceLayout: value.sourceLayout
    }),
    ...(collapsedSections.length > 0 ? { collapsedSections } : {}),
    ...(expandedSections.length > 0 ? { expandedSections } : {})
  };
}
