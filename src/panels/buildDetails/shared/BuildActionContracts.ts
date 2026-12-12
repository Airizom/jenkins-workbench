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

function positiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function isBuildActionMenu(value: unknown): value is BuildActionMenu {
  return (
    !!value &&
    typeof value === "object" &&
    "targetToken" in value &&
    positiveInteger(value.targetToken) &&
    (!("inputRevision" in value) || positiveInteger(value.inputRevision)) &&
    "actions" in value &&
    Array.isArray(value.actions) &&
    value.actions.every(isBuildAction)
  );
}

export function isBuildActionRequest(
  value: Record<string, unknown>
): value is Record<string, unknown> & BuildActionRequest {
  return (
    positiveInteger(value.loadToken) &&
    positiveInteger(value.targetToken) &&
    typeof value.requestId === "string" &&
    value.requestId.length > 0 &&
    value.requestId.length <= 64
  );
}
