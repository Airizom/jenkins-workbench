import * as React from "react";
import { formatDurationMs } from "../../../formatters/DurationFormatters";
import type { StageCell, StageColumn } from "../../../history/StageAnalysis";
import { BuildResultStatusIcon } from "../../shared/webview/components/BuildResultStatusIcon";
import { Button } from "../../shared/webview/components/ui/button";
import { Checkbox } from "../../shared/webview/components/ui/checkbox";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow
} from "../../shared/webview/components/ui/table";
import { AccessibleTooltip } from "../../shared/webview/components/ui/tooltip";
import { ArrowUpIcon } from "../../shared/webview/icons";
import { focusRingInsetClassName } from "../../shared/webview/lib/focus";
import { resolveBuildResultStyle } from "../../shared/webview/lib/statusStyles";
import { cn } from "../../shared/webview/lib/utils";
import type { StageMatrix, StageUiState } from "../shared/StageHistoryContracts";
import { formatHistoryTimestamp } from "./historyPresentation";
import {
  describeStageCell,
  moveMatrixFocus,
  stageLabels,
  stageSummary
} from "./stageMatrixPresentation";

interface Props {
  matrix: StageMatrix;
  ui: StageUiState;
  onChange: (changes: Partial<StageUiState>) => void;
  onBuild: (number: number) => void;
  onStage: (number: number, key: string) => void;
  loading: boolean;
  restoreFocus: React.RefObject<boolean>;
}

const StageHeading = React.memo(function StageHeading({ column }: { column: StageColumn }) {
  const rate = column.failureRate === undefined ? undefined : Math.round(column.failureRate * 100);
  return (
    <TableHead
      scope="col"
      className="min-w-36 border-l border-border px-2 py-1.5 align-top font-normal"
    >
      <AccessibleTooltip content={stageSummary(column)} contentClassName="[overflow-wrap:anywhere]">
        <span className="line-clamp-2 max-w-44 font-semibold text-foreground [overflow-wrap:anywhere]">
          {column.path}
        </span>
      </AccessibleTooltip>
      <div className="mt-1 whitespace-nowrap tabular-nums">
        Median{" "}
        <span className="text-foreground">
          {column.durationCount ? formatDurationMs(column.medianMs) : "—"}
        </span>
      </div>
      <div
        className={cn(
          "whitespace-nowrap tabular-nums",
          column.failed > 0 && "font-medium text-failure-foreground"
        )}
      >
        {rate === undefined
          ? "No eligible runs"
          : `${column.failed}/${column.available} failed · ${rate}%`}
      </div>
      {column.unstable > 0 ? (
        <div className="text-warning-foreground">{column.unstable} unstable</div>
      ) : null}
      {column.intermittent ? (
        <div className="font-medium text-failure-foreground">Intermittent</div>
      ) : null}
      {column.regressions > 0 ? (
        <div className="font-medium text-warning-foreground">{column.regressions} slower</div>
      ) : null}
    </TableHead>
  );
});

function ObservationContent({ cell, executed }: { cell: StageCell; executed: boolean }) {
  return (
    <>
      {executed ? (
        <BuildResultStatusIcon status={cell.status} className="h-3.5 w-3.5 shrink-0" />
      ) : null}
      {!executed || cell.durationMs === undefined ? <span>{stageLabels[cell.status]}</span> : null}
      {cell.durationMs !== undefined ? <span>{formatDurationMs(cell.durationMs)}</span> : null}
      {cell.ambiguous || cell.incomplete ? <span className="font-semibold">?</span> : null}
      {cell.regression ? (
        <span className="inline-flex items-center font-semibold">
          <ArrowUpIcon className="h-3 w-3" aria-hidden="true" />
          Slow
        </span>
      ) : null}
    </>
  );
}

// A native title and an accessible name keep even large matrices light. The
// focused cell's full description also appears below the scroll area.
const Observation = React.memo(function Observation({
  row,
  cell,
  column,
  rowIndex,
  active,
  index,
  onOpen,
  onFocus,
  onKeyDown,
  onBlur
}: {
  row: StageMatrix["rows"][number];
  cell: StageCell;
  column: StageColumn;
  rowIndex: number;
  active: boolean;
  index: number;
  onOpen: Props["onStage"];
  onFocus: (build: number, key: string) => void;
  onBlur: () => void;
  onKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>, row: number, index: number) => void;
}) {
  const detail = describeStageCell(row, column.path, cell);
  const executed = ["success", "failure", "unstable", "aborted"].includes(cell.status);
  return (
    <TableCell className="border-l border-border p-0.5">
      <button
        type="button"
        className={cn(
          "flex min-h-8 w-full flex-wrap items-center justify-center gap-x-1 rounded-sm border px-1 py-1 tabular-nums",
          focusRingInsetClassName,
          cell.canOpen && "cursor-pointer hover:underline",
          executed
            ? resolveBuildResultStyle(cell.status).badge
            : "border-transparent text-muted-foreground",
          cell.ambiguous && "border-dashed"
        )}
        data-stage-cell=""
        data-column={index}
        onKeyDown={(event) => onKeyDown(event, rowIndex, index)}
        onFocus={() => onFocus(row.number, column.key)}
        onBlur={onBlur}
        tabIndex={active ? 0 : -1}
        aria-disabled={!cell.canOpen || undefined}
        aria-label={detail}
        title={detail}
        onClick={cell.canOpen ? () => onOpen(row.number, column.key) : undefined}
      >
        <ObservationContent cell={cell} executed={executed} />
      </button>
    </TableCell>
  );
});

function focusedStageCell(element: HTMLElement) {
  const active = document.activeElement;
  return active instanceof HTMLElement &&
    element.contains(active) &&
    active.hasAttribute("data-stage-cell")
    ? active
    : undefined;
}

function restoreMatrixFocus(element: HTMLElement, requested: boolean): boolean {
  if (!requested || document.activeElement !== document.body) return false;
  const cell = element.querySelector<HTMLButtonElement>('[data-stage-cell][tabindex="0"]');
  if (!cell) return false;
  cell.focus({ preventScroll: true });
  return true;
}

function syncMatrixFocus(element: HTMLElement, requested: boolean, wasLoading: boolean) {
  const restored = restoreMatrixFocus(element, requested);
  if (wasLoading || restored)
    focusedStageCell(element)?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

export function StageMatrixTable({
  matrix: { rows, columns },
  ui,
  onChange,
  onBuild,
  onStage,
  restoreFocus,
  loading
}: Props) {
  const viewport = React.useRef<HTMLDivElement>(null);
  const [focused, setFocused] = React.useState(false);
  const rowIndex = Math.max(
    0,
    rows.findIndex((row) => row.number === ui.focusedBuild)
  );
  const colIndex = Math.max(
    0,
    columns.findIndex((column) => column.key === ui.focusedStage)
  );
  const selected = columns[colIndex];
  const help = React.useId();

  // Reload temporarily removes the table. Only restore focus it actually owned.
  React.useLayoutEffect(() => {
    const element = viewport.current;
    return () => {
      if (element && focusedStageCell(element)) {
        restoreFocus.current = true;
        // A refresh can detach the focused table before scrollend fires.
        onChange({ scrollLeft: element.scrollLeft, scrollTop: element.scrollTop });
      }
    };
  }, [restoreFocus, onChange]);
  const canRestore =
    rows[rowIndex]?.number === ui.focusedBuild && selected?.key === ui.focusedStage;
  const previouslyLoading = React.useRef(loading);
  // During progressive loading the first batch may be narrower than the
  // eventual table. Wait for the full extent before clamping a saved offset.
  React.useLayoutEffect(() => {
    const element = viewport.current;
    if (!element) return;
    if (loading) return;
    element.scrollLeft = ui.scrollLeft;
    element.scrollTop = ui.scrollTop;
  }, [loading, ui.scrollLeft, ui.scrollTop]);

  React.useLayoutEffect(() => {
    const wasLoading = previouslyLoading.current;
    previouslyLoading.current = loading;
    const element = viewport.current;
    if (loading || !element) return;
    const requested = restoreFocus.current && canRestore;
    restoreFocus.current = false;
    syncMatrixFocus(element, requested, wasLoading);
  }, [loading, restoreFocus, canRestore]);

  const focus = React.useCallback(
    (focusedBuild: number, focusedStage: string) => {
      setFocused(true);
      onChange({ focusedBuild, focusedStage });
    },
    [onChange]
  );
  const blur = React.useCallback(() => setFocused(false), []);
  const move = React.useCallback(
    (event: React.KeyboardEvent<HTMLButtonElement>, row: number, index: number) => {
      const next = moveMatrixFocus(event.key, row, index, rows.length, columns.length, event);
      if (!next) return;
      event.preventDefault();
      const target = viewport.current?.querySelector<HTMLButtonElement>(
        `[data-row="${next[0]}"] [data-column="${next[1]}"]`
      );
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: "nearest", inline: "nearest" });
    },
    [rows.length, columns.length]
  );

  return (
    <div>
      <p id={help} className="mb-1 text-xs text-muted-foreground">
        Use arrows or Home and End to move. Enter opens the stage log. A question mark flags data
        excluded from statistics.
      </p>
      <div
        ref={viewport}
        className="max-h-[max(15rem,65vh)] overflow-auto scroll-pt-36 scroll-pl-24 rounded-md border border-border"
        onScrollEnd={(event) => {
          const { scrollLeft, scrollTop } = event.currentTarget;
          if (scrollLeft !== ui.scrollLeft || scrollTop !== ui.scrollTop)
            onChange({ scrollLeft, scrollTop });
        }}
      >
        <Table
          aria-label="Pipeline stage history"
          aria-describedby={help}
          className="w-max min-w-full border-separate border-spacing-0 text-xs"
        >
          <TableHeader sticky>
            <TableRow className="hover:bg-transparent">
              <TableHead
                scope="col"
                aria-sort="descending"
                className="sticky left-0 z-10 w-24 bg-surface-raised px-2 align-bottom"
              >
                Build
              </TableHead>
              {columns.map((column) => (
                <StageHeading key={column.key} column={column} />
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row, r) => {
              const checked = ui.compare.includes(row.number);
              return (
                <TableRow key={row.number} data-row={r}>
                  <TableHead scope="row" className="sticky left-0 z-[1] bg-surface px-2 py-0">
                    <div className="flex items-center gap-2">
                      <Checkbox
                        checked={checked}
                        disabled={!checked && ui.compare.length >= 2}
                        aria-label={`Select build #${row.number} for comparison`}
                        onCheckedChange={() =>
                          onChange({
                            compare: checked
                              ? ui.compare.filter((n) => n !== row.number)
                              : [...ui.compare, row.number]
                          })
                        }
                      />
                      <Button
                        data-column={-1}
                        variant="link"
                        className="tabular-nums"
                        aria-label={`Open build #${row.number} details`}
                        title={[
                          `#${row.number}`,
                          row.result,
                          formatHistoryTimestamp(row.timestamp),
                          row.message
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                        onClick={() => onBuild(row.number)}
                        onKeyDown={(event) => move(event, r, -1)}
                      >
                        #{row.number}
                      </Button>
                    </div>
                  </TableHead>
                  {columns.map((column, c) => (
                    <Observation
                      key={column.key}
                      row={row}
                      cell={column.cells[r]}
                      column={column}
                      rowIndex={r}
                      index={c}
                      active={r === rowIndex && c === colIndex}
                      onOpen={onStage}
                      onKeyDown={move}
                      onFocus={focus}
                      onBlur={blur}
                    />
                  ))}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
      {focused && selected && rows[rowIndex] ? (
        <p className="mt-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">
          {describeStageCell(rows[rowIndex], selected.path, selected.cells[rowIndex])}
        </p>
      ) : null}
    </div>
  );
}
