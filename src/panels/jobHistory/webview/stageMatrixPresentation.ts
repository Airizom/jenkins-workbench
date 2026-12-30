import { formatDurationMs } from "../../../formatters/DurationFormatters";
import type { StageCell, StageColumn, StageOutcome } from "../../../history/StageAnalysis";
import type { StageMatrix } from "../shared/StageHistoryContracts";
import { formatHistoryTimestamp } from "./historyPresentation";

const MIN_EARLIER_TIMINGS = 3;

export const stageLabels: Record<StageOutcome, string> = {
  success: "Success",
  failure: "Failed",
  unstable: "Unstable",
  aborted: "Aborted",
  skipped: "Skipped",
  unknown: "Unknown",
  unavailable: "Unavailable",
  absent: "Absent",
  error: "Error",
  loading: "Loading…"
};

function describeTiming(cell: StageCell, details: string[]): void {
  if (cell.baselineMs !== undefined && cell.deltaMs !== undefined) {
    const change = cell.deltaMs > 0 ? "+" : cell.deltaMs < 0 ? "−" : "";
    details.push(
      `${change}${formatDurationMs(Math.abs(cell.deltaMs))} vs median ${formatDurationMs(cell.baselineMs)} from ${cell.baselineCount} earlier timings`
    );
    if (cell.regression) details.push("Significant slowdown");
  } else if (cell.baselineCount !== undefined)
    details.push(
      `Insufficient history for regression detection (${cell.baselineCount} of ${MIN_EARLIER_TIMINGS} earlier timings)`
    );
  else if (
    ["success", "failure", "unstable"].includes(cell.status) &&
    cell.durationMs === undefined
  )
    details.push("Duration unavailable");
}

export function describeStageCell(
  row: StageMatrix["rows"][number],
  path: string,
  cell: StageCell
): string {
  const details = [`#${row.number} · ${path}`, stageLabels[cell.status]];
  if (cell.durationMs !== undefined) details.push(formatDurationMs(cell.durationMs));
  if (cell.startTimeMs) details.push(`Started ${formatHistoryTimestamp(cell.startTimeMs)}`);
  if (cell.pauseMs) details.push(`Paused ${formatDurationMs(cell.pauseMs)}`);
  if (cell.ambiguous) details.push("Ambiguous stage path. Excluded from statistics.");
  if (cell.incomplete) details.push("Incomplete workflow. Excluded from statistics.");
  if (cell.status === "absent") details.push("This stage was absent from the reported pipeline.");
  if ((cell.status === "unavailable" || cell.status === "error") && row.message)
    details.push(row.message);
  describeTiming(cell, details);
  if (cell.canOpen) details.push("Open stage log");
  else if (!["absent", "unavailable", "error", "loading"].includes(cell.status))
    details.push("Stage log unavailable");
  return details.join(" · ");
}

export function stageSummary(column: StageColumn): string {
  const summary = [
    column.path,
    column.durationCount
      ? `Median ${formatDurationMs(column.medianMs)} from ${column.durationCount} eligible timings`
      : "No eligible timings",
    `${column.available} of ${column.cells.length} eligible outcomes`
  ];
  if (column.failureRate !== undefined)
    summary.push(`${column.failed} failed (${Math.round(column.failureRate * 100)}%)`);
  if (column.unstable) summary.push(`${column.unstable} unstable`);
  if (column.intermittent) summary.push("Intermittent failure");
  if (column.regressions) summary.push(`${column.regressions} significant slowdowns`);
  if (column.durationCount < MIN_EARLIER_TIMINGS + 1)
    summary.push(`Regression detection needs ${MIN_EARLIER_TIMINGS} earlier timings`);
  return summary.join(" · ");
}

export function moveMatrixFocus(
  key: string,
  row: number,
  column: number,
  rows: number,
  columns: number,
  modifiers?: Pick<KeyboardEvent, "ctrlKey" | "metaKey" | "altKey">
) {
  if (modifiers && (modifiers.ctrlKey || modifiers.metaKey || modifiers.altKey)) return undefined;
  switch (key) {
    case "ArrowRight":
      return [row, Math.min(columns - 1, column + 1)];
    case "ArrowLeft":
      return [row, Math.max(0, column - 1)];
    case "ArrowUp":
      return [Math.max(0, row - 1), column];
    case "ArrowDown":
      return [Math.min(rows - 1, row + 1), column];
    case "Home":
      return [row, 0];
    case "End":
      return [row, columns - 1];
    default:
      return undefined;
  }
}
