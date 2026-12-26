import * as React from "react";
import { EmptyState } from "../../shared/webview/components/EmptyState";
import { Alert, AlertDescription } from "../../shared/webview/components/ui/alert";
import { Button } from "../../shared/webview/components/ui/button";
import { Input } from "../../shared/webview/components/ui/input";
import { Toggle } from "../../shared/webview/components/ui/toggle";
import { TooltipProvider } from "../../shared/webview/components/ui/tooltip";
import { postVsCodeMessage } from "../../shared/webview/lib/vscodeApi";
import type { HistoryAction, HistoryViewModel } from "../shared/HistoryContracts";
import type { StageMatrix, StageUiState } from "../shared/StageHistoryContracts";
import { StageMatrixTable } from "./StageMatrixTable";

export function filterStages(
  matrix: StageMatrix,
  ui: Pick<StageUiState, "search" | "failures" | "regressions">
) {
  const search = ui.search.trim().toLowerCase();
  return matrix.columns.filter(
    (column) =>
      (!search || column.path.toLowerCase().includes(search)) &&
      (!ui.failures || column.failed > 0) &&
      (!ui.regressions || column.regressions > 0)
  );
}

function StageNotice({ model, matrix }: { model: HistoryViewModel; matrix: StageMatrix }) {
  const groups = new Map<string, number[]>();
  for (const row of matrix.rows) {
    if (!row.message) continue;
    const numbers = groups.get(row.message) ?? [];
    numbers.push(row.number);
    groups.set(row.message, numbers);
  }
  const errors = Array.from(groups, ([message, numbers]) => {
    const affected =
      numbers.length > 6
        ? `${numbers.length} builds`
        : numbers.map((number) => `#${number}`).join(", ");
    return `${affected} · ${message}`;
  });
  if (model.message) errors.unshift(model.message);
  if (model.truncated) errors.push("Lookup capped at 500 build summaries.");
  if (!errors.length) return null;
  return (
    <Alert
      variant={model.status === "error" ? "destructive" : "default"}
      role="note"
      className="py-2"
    >
      <AlertDescription className="text-xs">{errors.join(" ")}</AlertDescription>
    </Alert>
  );
}

function stageProgress(status: HistoryViewModel["status"], matrix: StageMatrix, visible: number) {
  const { rows, columns } = matrix;
  if (status === "loading") {
    if (!rows.length) return "Loading stages…";
    const ready = rows.filter((row) => row.status !== "loading").length;
    return `Loading stages · ${ready} of ${rows.length} builds`;
  }
  if (status === "paused") return "Stage history paused";
  if (status === "error") return "Stage history failed to load";
  const suffix = status === "partial" ? " · Partial results" : "";
  return `${visible} of ${columns.length} stages · ${rows.length} builds${suffix}`;
}

export function StageHistoryView({
  model,
  matrix,
  ui,
  onChange,
  toolbar
}: {
  model: HistoryViewModel;
  matrix: StageMatrix;
  ui: StageUiState;
  onChange: (changes: Partial<StageUiState>) => void;
  toolbar: React.ReactNode;
}) {
  const restoreFocus = React.useRef(false);
  const loading = model.status === "loading";
  const { rows } = matrix;
  const { search, failures, regressions } = ui;
  const columns = React.useMemo(
    () => filterStages(matrix, { search, failures, regressions }),
    [matrix, search, failures, regressions]
  );
  const compare = React.useMemo(
    () => ui.compare.filter((number) => rows.some((row) => row.number === number)),
    [rows, ui.compare]
  );
  React.useEffect(() => {
    if (rows.length && compare.length !== ui.compare.length) onChange({ compare });
  }, [compare, onChange, ui.compare.length, rows.length]);
  const send = (action: HistoryAction) => postVsCodeMessage(action);
  const revision = model.revision;
  const openStage = React.useCallback(
    (value: number, key: string) =>
      postVsCodeMessage({
        type: "historyAction",
        action: "openStage",
        revision,
        value,
        key
      } satisfies HistoryAction),
    [revision]
  );
  return (
    <TooltipProvider>
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          {toolbar}
          <Input
            type="search"
            className="min-w-32 flex-1 basis-40"
            aria-label="Filter stages by name"
            maxLength={1000}
            placeholder="Filter stages…"
            value={ui.search}
            onChange={(e) => onChange({ search: e.target.value, scrollLeft: 0 })}
          />
          <Toggle
            pressed={ui.failures}
            onPressedChange={(failures) => onChange({ failures, scrollLeft: 0 })}
            title="Only stages with failures"
          >
            Failures
          </Toggle>
          <Toggle
            pressed={ui.regressions}
            onPressedChange={(regressions) => onChange({ regressions, scrollLeft: 0 })}
            title="Only stages with significant slowdowns"
          >
            Slowdowns
          </Toggle>
          <Button
            variant="outline"
            size="sm"
            disabled={compare.length !== 2}
            title="Select two builds to compare, older first"
            onClick={() =>
              send({
                type: "historyAction",
                revision,
                action: "compareStages",
                value: compare[0],
                other: compare[1]
              })
            }
          >
            {compare.length === 2
              ? `Compare #${Math.min(...compare)} → #${Math.max(...compare)}`
              : `Compare (${compare.length}/2)`}
          </Button>
        </div>
        <div className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
          <span role="status" aria-live="polite">
            {stageProgress(model.status, matrix, columns.length)}
          </span>
          <span>Slowdowns require ≥15s and ≥10% above the median of at least 3 earlier runs.</span>
        </div>
        <StageNotice model={model} matrix={matrix} />
        {columns.length ? (
          <StageMatrixTable
            matrix={{ rows, columns }}
            restoreFocus={restoreFocus}
            loading={loading}
            ui={{ ...ui, compare }}
            onChange={onChange}
            onBuild={(value) =>
              send({ type: "historyAction", action: "openBuild", revision, value })
            }
            onStage={openStage}
          />
        ) : !["loading", "paused", "error"].includes(model.status) ? (
          matrix.columns.length ? (
            <EmptyState
              title="No matching stages"
              action={
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    onChange({ failures: false, regressions: false, search: "", scrollLeft: 0 })
                  }
                >
                  Clear filters
                </Button>
              }
            />
          ) : (
            <EmptyState
              title={rows.length ? "No pipeline stages available" : "No completed builds"}
            />
          )
        ) : null}
      </div>
    </TooltipProvider>
  );
}
