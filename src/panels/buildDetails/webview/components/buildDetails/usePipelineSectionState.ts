import * as React from "react";
import type {
  PipelineLogTargetViewModel,
  PipelineStageViewModel
} from "../../../shared/BuildDetailsContracts";
import {
  isPipelinePresentation,
  type PipelinePresentation
} from "../../../shared/BuildDetailsPanelWebviewState";
import {
  getBuildDetailsPanelUiState,
  setBuildDetailsPanelUiState
} from "../../lib/buildDetailsPanelState";
import {
  derivePipelineSectionView,
  findStageByKey,
  findStageLogTarget,
  planRestoredLogTarget,
  resolveInitialPipelineLog,
  resolvePersistedPipelineLogTarget,
  retainPipelineLink
} from "./pipelineSectionModel";
import {
  isDefaultStageSelectionDue,
  isSamePersistedPipelineUiState,
  normalizeInitialPipelineState,
  type PersistedPipelineUiState,
  type PipelineStageRequest,
  pickDefaultStageToOpen,
  planStageRequest
} from "./pipelineSectionState";

const { useCallback, useEffect, useRef, useState } = React;

const GRAPH_FALLBACK_NOTICE =
  "Graph layout failed for the current pipeline. Showing list view instead.";

type SelectPipelineLog = (target: PipelineLogTargetViewModel) => void;

interface PipelineLogContext {
  restoredLogTarget?: PipelineLogTargetViewModel;
  canValidateLogTarget: boolean;
  currentTarget?: PipelineLogTargetViewModel;
  stages: PipelineStageViewModel[];
}

function readInitialPipelineState() {
  return normalizeInitialPipelineState(getBuildDetailsPanelUiState());
}

function usePersistPipelineUiState({
  explicitLink,
  restoredLogTarget,
  canValidateLogTarget,
  currentTarget,
  stages,
  presentation,
  selectedStageKey
}: PipelineLogContext & {
  explicitLink?: PipelineLogTargetViewModel;
  presentation: PipelinePresentation;
  selectedStageKey?: string;
}) {
  const lastPersistedUiStateRef = useRef<PersistedPipelineUiState | undefined>(undefined);

  const link = useRef(explicitLink);
  // A host-side verification failure clears the displayed log too. Only
  // the explicit close action should release the requested link.
  const userClosed = useRef(false);
  useEffect(() => {
    link.current = retainPipelineLink(link.current, currentTarget, userClosed.current);
    const nextUiState: PersistedPipelineUiState = {
      pipelinePresentation: presentation,
      selectedGraphStageKey: selectedStageKey,
      selectedPipelineLogTarget:
        link.current ??
        resolvePersistedPipelineLogTarget({
          currentTarget,
          restoredTarget: explicitLink ? undefined : restoredLogTarget,
          canValidateLogTarget,
          stages
        })
    };
    // Polling replaces stages/target identities on every update; skip the
    // vscode setState + host postMessage when the payload is unchanged.
    if (isSamePersistedPipelineUiState(lastPersistedUiStateRef.current, nextUiState)) {
      return;
    }
    lastPersistedUiStateRef.current = nextUiState;
    setBuildDetailsPanelUiState(nextUiState);
  }, [
    explicitLink,
    canValidateLogTarget,
    presentation,
    restoredLogTarget,
    selectedStageKey,
    stages,
    currentTarget
  ]);
  return () => {
    userClosed.current = true;
    setBuildDetailsPanelUiState({ selectedPipelineLogTarget: undefined });
  };
}

interface RestoredLogSelection {
  consumedRef: React.RefObject<boolean>;
  selectedRef: React.RefObject<boolean>;
}

function useRestoredPipelineLogSelection({
  restoredLogTarget,
  canValidateLogTarget,
  currentTarget,
  stages,
  onSelectPipelineLog
}: PipelineLogContext & { onSelectPipelineLog: SelectPipelineLog }): RestoredLogSelection {
  const consumedRef = useRef(false);
  const selectedRef = useRef(false);

  useEffect(() => {
    // Restore the persisted log selection at most once; marking it consumed
    // before firing keeps a later user close (target -> undefined) from
    // reopening the pane and avoids reposting the selection on every render.
    const plan = planRestoredLogTarget({
      alreadyConsumed: consumedRef.current,
      restoredTarget: restoredLogTarget,
      canValidateLogTarget,
      currentTarget,
      stages
    });
    if (!plan.consume) {
      return;
    }
    consumedRef.current = true;
    if (plan.targetToRestore) {
      selectedRef.current = true;
      // eslint-disable-next-line react-doctor/no-pass-data-to-parent -- Request the saved log from the extension host after the first valid snapshot.
      onSelectPipelineLog(plan.targetToRestore);
    }
  }, [canValidateLogTarget, currentTarget, restoredLogTarget, stages, onSelectPipelineLog]);

  return { consumedRef, selectedRef };
}

function useDefaultPipelineStageSelection(
  { restoredLogTarget, canValidateLogTarget, currentTarget, stages }: PipelineLogContext,
  { consumedRef, selectedRef }: RestoredLogSelection,
  { isActive, isRunning }: { isActive: boolean; isRunning: boolean },
  { doneRef, openStage }: Pick<PipelineStageSelection, "doneRef" | "openStage">
): void {
  useEffect(() => {
    // The first time the tab is shown with nothing selected, open the stage
    // that explains the run: the running stage, else the first failure. Any
    // existing or restored selection wins, and this never runs twice.
    const due = isDefaultStageSelectionDue({
      done: doneRef.current,
      isActive,
      canValidateLogTarget,
      stageCount: stages.length,
      hasRestoredTarget: Boolean(restoredLogTarget),
      restoreConsumed: consumedRef.current
    });
    if (!due) {
      return;
    }
    doneRef.current = true;
    const stage = pickDefaultStageToOpen({
      stages,
      isRunning,
      hasCurrentTarget: Boolean(currentTarget),
      restoredLogSelected: selectedRef.current
    });
    if (stage) {
      // eslint-disable-next-line react-doctor/no-pass-data-to-parent -- Opening the default stage can request its log from the extension host.
      openStage(stage);
    }
  }, [
    isActive,
    isRunning,
    canValidateLogTarget,
    stages,
    restoredLogTarget,
    currentTarget,
    consumedRef,
    selectedRef,
    doneRef,
    openStage
  ]);
}

function usePipelinePresentation(initialPresentation: PipelinePresentation) {
  const [presentation, setPresentation] = useState<PipelinePresentation>(initialPresentation);
  const [fallbackNotice, setFallbackNotice] = useState<string | undefined>();

  const changePresentation = (value: string) => {
    if (isPipelinePresentation(value)) {
      setFallbackNotice(undefined);
      setPresentation(value);
    }
  };
  const fallBackToList = () => {
    setFallbackNotice(GRAPH_FALLBACK_NOTICE);
    setPresentation("list");
  };

  return { presentation, fallbackNotice, changePresentation, fallBackToList };
}

function usePipelineStageSelection(
  initialStageKey: string | undefined,
  stages: PipelineStageViewModel[],
  onSelectPipelineLog: SelectPipelineLog
) {
  // Set once the default stage was opened or the user picked something, so the
  // default selection never overrides (or repeats after) an explicit choice.
  const doneRef = useRef(false);
  const [selectedStageKey, setSelectedStageKey] = useState(initialStageKey);
  // The id lets the list re-expand a stage the user collapsed since the last
  // request for the same key.
  const [expandRequest, setExpandRequest] = useState<PipelineStageRequest | undefined>();
  const openStage = useCallback(
    (stage: PipelineStageViewModel) => {
      setSelectedStageKey(stage.key);
      setExpandRequest((previous) => ({ stageKey: stage.key, id: (previous?.id ?? 0) + 1 }));
      if (stage.logTarget) {
        onSelectPipelineLog(stage.logTarget);
      }
    },
    [onSelectPipelineLog]
  );

  return {
    doneRef,
    openStage,
    selectedStageKey,
    expandRequest,
    selectGraphStage: (stageKey: string | undefined) => {
      doneRef.current = true;
      setSelectedStageKey(stageKey);
      const target = findStageLogTarget(stages, stageKey);
      if (target) {
        onSelectPipelineLog(target);
      }
    },
    markUserSelection: () => {
      doneRef.current = true;
    }
  };
}

/**
 * Opens stages requested from outside the tab (the hero stage strip) through
 * the same path as a user selection. Declared before the default-selection
 * effect so a request that also activates the tab wins over the default pick.
 */
function useExternalStageRequest(
  stageRequest: PipelineStageRequest | undefined,
  stages: PipelineStageViewModel[],
  { doneRef, openStage }: Pick<PipelineStageSelection, "doneRef" | "openStage">
): void {
  // Requests made before this mount are stale (the strip only exists once the
  // stages, and so this section, do), so they are never replayed.
  const lastHandledIdRef = useRef<number | undefined>(stageRequest?.id);

  useEffect(() => {
    const plan = planStageRequest({
      request: stageRequest,
      lastHandledId: lastHandledIdRef.current,
      stages
    });
    if (!plan.consume) {
      return;
    }
    lastHandledIdRef.current = stageRequest?.id;
    if (!plan.stage) {
      return;
    }
    doneRef.current = true;
    // eslint-disable-next-line react-doctor/no-pass-data-to-parent -- Handle the external stage request, which can fetch its log from the extension host.
    openStage(plan.stage);
  }, [stageRequest, stages, doneRef, openStage]);
}

type PipelineStageSelection = ReturnType<typeof usePipelineStageSelection>;

/**
 * Owns the pipeline presentation and stage/log selection, including the
 * one-time restore of the persisted log target and the default stage pick.
 */
export function usePipelineSectionState({
  runChanged,
  stages,
  currentTarget,
  loading,
  isActive,
  isRunning,
  stageRequest,
  onSelectPipelineLog,
  onStageRequestOpened
}: {
  runChanged?: boolean;
  stages: PipelineStageViewModel[];
  currentTarget?: PipelineLogTargetViewModel;
  loading: boolean;
  isActive: boolean;
  isRunning: boolean;
  stageRequest?: PipelineStageRequest;
  onSelectPipelineLog: SelectPipelineLog;
  /** Called after a stage request opened its stage, to reveal it on screen. */
  onStageRequestOpened?: (stage: PipelineStageViewModel) => void;
}) {
  // Single vscode-state read per mount, validated and normalized once.
  const [initial] = useState(readInitialPipelineState);
  const presentationState = usePipelinePresentation(initial.presentation);
  const { doneRef, openStage, ...selection } = usePipelineStageSelection(
    initial.selectedStageKey,
    stages,
    onSelectPipelineLog
  );
  const revealStage = useCallback(
    (stage: PipelineStageViewModel) => {
      openStage(stage);
      onStageRequestOpened?.(stage);
    },
    [openStage, onStageRequestOpened]
  );
  useExternalStageRequest(stageRequest, stages, { doneRef, openStage: revealStage });
  const view = derivePipelineSectionView(loading, stages.length, presentationState.presentation);
  const { explicitLink, unresolvedLink, restoredLogTarget } = React.useMemo(
    () => resolveInitialPipelineLog(initial.restoredLogTarget, stages, runChanged),
    [initial.restoredLogTarget, stages, runChanged]
  );
  const linked = !!explicitLink;
  const logContext: PipelineLogContext = {
    restoredLogTarget,
    canValidateLogTarget: view.canValidateLogTarget,
    currentTarget,
    stages
  };

  const closeLink = usePersistPipelineUiState({
    ...logContext,
    explicitLink,
    presentation: presentationState.presentation,
    selectedStageKey: selection.selectedStageKey
  });
  const restoreLog = useCallback(
    (target: PipelineLogTargetViewModel) => {
      const stage =
        linked && target.kind === "stage" ? findStageByKey(stages, target.key) : undefined;
      if (stage) {
        revealStage(stage);
      } else {
        onSelectPipelineLog(target);
      }
    },
    [linked, stages, revealStage, onSelectPipelineLog]
  );
  const restored = useRestoredPipelineLogSelection({
    ...logContext,
    onSelectPipelineLog: restoreLog
  });
  useDefaultPipelineStageSelection(
    logContext,
    restored,
    { isActive: isActive && !linked, isRunning },
    { doneRef, openStage }
  );

  const linkedLogUnavailable = unresolvedLink && !loading && !currentTarget;
  return { ...presentationState, ...selection, view, linkedLogUnavailable, closeLink };
}
