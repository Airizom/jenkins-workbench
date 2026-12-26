import type {
  PipelineLogTargetViewModel,
  PipelineStageViewModel
} from "../../../shared/BuildDetailsContracts";
import type { PipelinePresentation } from "../../../shared/BuildDetailsPanelWebviewState";
import {
  isLinkedPipelineTarget,
  resolvePipelineLogTarget
} from "../../../shared/PipelineLogTargetResolution";
import { hasPipelineLogTarget } from "./pipelineLogTargets";

export type PipelineSectionBodyKind = "placeholder" | "graph" | "list";

export interface PipelineSectionView {
  hidden: boolean;
  hasStages: boolean;
  canValidateLogTarget: boolean;
  showLoadingBanner: boolean;
  body: PipelineSectionBodyKind;
}

export function derivePipelineSectionView(
  loading: boolean,
  stageCount: number,
  presentation: PipelinePresentation
): PipelineSectionView {
  const hasStages = stageCount > 0;
  const showPlaceholder = loading && !hasStages;
  const body: PipelineSectionBodyKind = showPlaceholder ? "placeholder" : presentation;

  return {
    hidden: !loading && !hasStages,
    hasStages,
    // An empty stage list (loading or not) cannot prove a persisted log target
    // is gone, so keep it until stages arrive instead of consuming it.
    canValidateLogTarget: hasStages,
    showLoadingBanner: loading && hasStages,
    body
  };
}

/** Keep a requested link for retries, but only restore it against the original run. */
export function resolveInitialPipelineLog(
  saved: PipelineLogTargetViewModel | undefined,
  stages: PipelineStageViewModel[],
  runChanged = false
) {
  const explicitLink = isLinkedPipelineTarget(saved) ? saved : undefined;
  const linkedTarget =
    explicitLink && !runChanged ? resolvePipelineLogTarget(stages, explicitLink) : undefined;
  const restoredLogTarget = runChanged
    ? undefined
    : explicitLink && stages.length
      ? linkedTarget
      : saved;
  return { explicitLink, unresolvedLink: !!explicitLink && !linkedTarget, restoredLogTarget };
}

/** Keep the incoming link through validation and local key resolution. A user
 * close or a switch to another node releases it for the rest of this mount. */
export function retainPipelineLink(
  link: PipelineLogTargetViewModel | undefined,
  current: PipelineLogTargetViewModel | undefined,
  userClosed: boolean
) {
  if (!link || userClosed) return undefined;
  if (current && (link.kind !== current.kind || link.nodeId !== current.nodeId)) return undefined;
  return link;
}

export function resolvePersistedPipelineLogTarget({
  currentTarget,
  restoredTarget,
  canValidateLogTarget,
  stages
}: {
  currentTarget: PipelineLogTargetViewModel | undefined;
  restoredTarget: PipelineLogTargetViewModel | undefined;
  canValidateLogTarget: boolean;
  stages: PipelineStageViewModel[];
}): PipelineLogTargetViewModel | undefined {
  if (currentTarget && (!canValidateLogTarget || hasPipelineLogTarget(stages, currentTarget))) {
    return currentTarget;
  }
  return canValidateLogTarget ? undefined : restoredTarget;
}

export interface RestoredLogTargetPlan {
  consume: boolean;
  targetToRestore?: PipelineLogTargetViewModel;
}

export function planRestoredLogTarget({
  alreadyConsumed,
  restoredTarget,
  canValidateLogTarget,
  currentTarget,
  stages
}: {
  alreadyConsumed: boolean;
  restoredTarget: PipelineLogTargetViewModel | undefined;
  canValidateLogTarget: boolean;
  currentTarget: PipelineLogTargetViewModel | undefined;
  stages: PipelineStageViewModel[];
}): RestoredLogTargetPlan {
  if (alreadyConsumed || !restoredTarget || !canValidateLogTarget) {
    return { consume: false };
  }
  const hasValidCurrentTarget = !!currentTarget && hasPipelineLogTarget(stages, currentTarget);
  const shouldRestore = !hasValidCurrentTarget && hasPipelineLogTarget(stages, restoredTarget);
  return { consume: true, targetToRestore: shouldRestore ? restoredTarget : undefined };
}

export function findStagePath(
  stages: PipelineStageViewModel[],
  key: string
): PipelineStageViewModel[] | undefined {
  for (const stage of stages) {
    if (stage.key === key) return [stage];
    const branch = findStagePath(stage.parallelBranches, key);
    if (branch) return [stage, ...branch];
  }
  return undefined;
}

export function findStageByKey(
  stages: PipelineStageViewModel[],
  key: string
): PipelineStageViewModel | undefined {
  return findStagePath(stages, key)?.at(-1);
}

export function findStageLogTarget(
  stages: PipelineStageViewModel[],
  stageKey: string | undefined
): PipelineLogTargetViewModel | undefined {
  const stage = stageKey ? findStageByKey(stages, stageKey) : undefined;
  return stage?.logTarget;
}

/**
 * The stage worth showing when the Pipeline tab opens with nothing selected:
 * the running stage of a running build, otherwise the first failed (then
 * unstable) stage. Successful runs have no default.
 */
export function findDefaultPipelineStage(
  stages: PipelineStageViewModel[],
  isRunning: boolean
): PipelineStageViewModel | undefined {
  const firstByStatus = new Map<string, PipelineStageViewModel>();
  for (const stage of stages) {
    if (!firstByStatus.has(stage.statusClass)) {
      firstByStatus.set(stage.statusClass, stage);
    }
  }
  return (
    (isRunning ? firstByStatus.get("running") : undefined) ??
    firstByStatus.get("failure") ??
    firstByStatus.get("unstable")
  );
}
