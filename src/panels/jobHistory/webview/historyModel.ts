import * as React from "react";
import { isPlainRecord } from "../../../shared/runtimeGuards";
import {
  emptyHistory,
  HISTORY_STATUSES,
  type HistorySelectionUpdate,
  type HistoryViewModel,
  isHistoryWindowSize
} from "../shared/HistoryContracts";
import { isStageMatrix } from "../shared/StageHistoryContracts";

export const HistoryContext = React.createContext<HistoryViewModel>(emptyHistory());

function applySelection(state: HistoryViewModel, value: Record<string, unknown>): HistoryViewModel {
  if (
    value.jobUrl !== state.jobUrl ||
    !state.builds.some((item) => item.build.number === value.selectedBuild) ||
    (value.baseline !== undefined && !isPlainRecord(value.baseline)) ||
    (value.baselineOutcomes !== undefined && !isPlainRecord(value.baselineOutcomes))
  )
    return state;
  const { revision, selectedBuild, evidence, baseline, baselineOutcomes } =
    value as unknown as HistorySelectionUpdate;
  return { ...state, revision, selectedBuild, evidence, baseline, baselineOutcomes };
}

export function historyReducer(state: HistoryViewModel, value: unknown): HistoryViewModel {
  if (
    !isPlainRecord(value) ||
    typeof value.revision !== "number" ||
    !Number.isSafeInteger(value.revision) ||
    value.revision < state.revision ||
    !isPlainRecord(value.evidence)
  )
    return state;
  if (value.type === "historySelection") {
    return applySelection(state, value);
  }
  if (
    value.type !== "historyUpdate" ||
    typeof value.jobUrl !== "string" ||
    !isHistoryWindowSize(value.count) ||
    !(HISTORY_STATUSES as readonly string[]).includes(String(value.status)) ||
    !Array.isArray(value.builds) ||
    (value.stages !== undefined && !isStageMatrix(value.stages, value.count)) ||
    !Array.isArray(value.tests)
  )
    return state;
  return value as unknown as HistoryViewModel;
}
