import { isPositiveSafeInteger } from "../../../shared/runtimeGuards";

const BUILD_ACTIONS = [
  "stop",
  "terminate",
  "kill",
  "rebuild",
  "rebuildWithChanges",
  "replay",
  "quickReplay",
  "localReplay",
  "comparePrevious",
  "compareSuccessful",
  "compareWithBuild",
  "jobHistory",
  "revealJob",
  "revealBuild",
  "keepForever",
  "releaseKeep",
  "editBuild",
  "deleteBuild"
] as const;

export type BuildAction = (typeof BUILD_ACTIONS)[number];

export function isBuildAction(value: unknown): value is BuildAction {
  return BUILD_ACTIONS.some((action) => action === value);
}

export interface BuildActionMenu {
  inputRevision?: number;
  targetToken: number;
  actions: BuildAction[];
}

export interface BuildActionRequest {
  loadToken: number;
  targetToken: number;
  requestId: string;
}

export function isBuildActionMenu(value: unknown): value is BuildActionMenu {
  return (
    !!value &&
    typeof value === "object" &&
    "targetToken" in value &&
    isPositiveSafeInteger(value.targetToken) &&
    (!("inputRevision" in value) || isPositiveSafeInteger(value.inputRevision)) &&
    "actions" in value &&
    Array.isArray(value.actions) &&
    value.actions.every(isBuildAction)
  );
}

export function isBuildActionRequest(
  value: Record<string, unknown>
): value is Record<string, unknown> & BuildActionRequest {
  return (
    isPositiveSafeInteger(value.loadToken) &&
    isPositiveSafeInteger(value.targetToken) &&
    typeof value.requestId === "string" &&
    value.requestId.length > 0 &&
    value.requestId.length <= 64
  );
}
