import {
  STAGE_OUTCOMES,
  type StageColumn,
  type StageWorkflow
} from "../../../history/StageAnalysis";
import { isPlainRecord } from "../../../shared/runtimeGuards";

export interface StageMatrix {
  rows: Array<{
    number: number;
    result?: string;
    timestamp?: number;
    status: StageWorkflow["status"];
    message?: string;
  }>;
  columns: StageColumn[];
}

export interface StageUiState {
  search: string;
  failures: boolean;
  regressions: boolean;
  compare: number[];
  scrollLeft: number;
  scrollTop: number;
  focusedBuild?: number;
  focusedStage?: string;
}

export function isBuildNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function normalizeStageUi(value: unknown): StageUiState {
  const state = isPlainRecord(value) ? value : {};
  const scroll = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);
  return {
    search: typeof state.search === "string" ? state.search.slice(0, 1000) : "",
    failures: state.failures === true,
    regressions: state.regressions === true,
    compare: Array.isArray(state.compare)
      ? [...new Set(state.compare.filter(isBuildNumber))].slice(0, 2)
      : [],
    scrollLeft: scroll(state.scrollLeft),
    scrollTop: scroll(state.scrollTop),
    focusedBuild: isBuildNumber(state.focusedBuild) ? state.focusedBuild : undefined,
    focusedStage:
      typeof state.focusedStage === "string" ? state.focusedStage.slice(0, 8192) : undefined
  };
}

function optionalText(value: unknown) {
  return value === undefined || typeof value === "string";
}

function isColumn(value: unknown, length: number) {
  if (
    !isPlainRecord(value) ||
    typeof value.key !== "string" ||
    typeof value.path !== "string" ||
    ![value.available, value.failed, value.unstable, value.durationCount, value.regressions].every(
      isBuildNumber
    ) ||
    typeof value.intermittent !== "boolean" ||
    ![value.medianMs, value.failureRate].every((n) => n === undefined || Number.isFinite(n)) ||
    !Array.isArray(value.cells) ||
    value.cells.length !== length
  )
    return false;
  return value.cells.every(
    (cell) =>
      isPlainRecord(cell) &&
      typeof cell.status === "string" &&
      (STAGE_OUTCOMES as readonly string[]).includes(cell.status) &&
      typeof cell.canOpen === "boolean" &&
      [cell.regression, cell.ambiguous, cell.incomplete].every(
        (v) => v === undefined || typeof v === "boolean"
      ) &&
      [
        cell.durationMs,
        cell.startTimeMs,
        cell.pauseMs,
        cell.baselineMs,
        cell.baselineCount,
        cell.deltaMs
      ].every((n) => n === undefined || Number.isFinite(n))
  );
}

export function isStageMatrix(value: unknown, count: number): value is StageMatrix {
  if (
    !isPlainRecord(value) ||
    !Array.isArray(value.rows) ||
    value.rows.length > count ||
    !Array.isArray(value.columns)
  )
    return false;
  const length = value.rows.length;
  return (
    value.rows.every(
      (row) =>
        isPlainRecord(row) &&
        isBuildNumber(row.number) &&
        typeof row.status === "string" &&
        ["available", "partial", "unavailable", "error", "loading"].includes(row.status) &&
        optionalText(row.message) &&
        optionalText(row.result) &&
        (row.timestamp === undefined || Number.isFinite(row.timestamp))
    ) && value.columns.every((column) => isColumn(column, length))
  );
}
