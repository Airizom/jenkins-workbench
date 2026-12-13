import type * as React from "react";
import { Progress } from "../../../../shared/webview/components/ui/progress";
import { TableCell, TableRow } from "../../../../shared/webview/components/ui/table";
import { cn } from "../../../../shared/webview/lib/utils";
import type { NodeDetailsState } from "../../state/nodeDetailsState";
import { formatExecutorName, formatFreeExecutorLabel } from "./executorUtilization";

type ExecutorEntry = NodeDetailsState["executors"][number];

type ExecutorTableRowProps = {
  entry: ExecutorEntry;
  /** A free executor on an offline node is unavailable, not idle. */
  isOffline?: boolean;
  onOpenExternal: (url: string) => void;
};

function ExecutorStatusCell({
  busy,
  freeLabel
}: {
  busy: boolean;
  freeLabel: string;
}): React.JSX.Element {
  return (
    <TableCell className="py-1.5 pl-3 pr-0">
      <span
        aria-hidden="true"
        className={cn(
          "inline-block h-2 w-2 rounded-full",
          busy ? "bg-progress" : "bg-muted-foreground/40"
        )}
      />
      <span className="sr-only">{busy ? "Busy" : freeLabel}</span>
    </TableCell>
  );
}

function ExecutorProgressCell({ entry }: { entry: ExecutorEntry }): React.JSX.Element {
  const progressPercent = entry.progressPercent;
  if (progressPercent === undefined) {
    return (
      <TableCell className="hidden sm:table-cell py-1.5 px-3">
        <span className="text-xs text-muted-foreground">—</span>
      </TableCell>
    );
  }
  return (
    <TableCell className="py-1.5 px-3">
      <div className="flex items-center gap-1.5">
        {/* Narrow panels keep the percent and drop the bar. */}
        <Progress
          aria-label="Build progress"
          value={progressPercent}
          className="hidden h-1.5 w-24 shrink-0 md:block"
        />
        <span className="truncate text-caption text-muted-foreground">
          {entry.progressLabel ?? `${progressPercent}%`}
        </span>
      </div>
    </TableCell>
  );
}

function ExecutorOpenCell({
  entry,
  onOpenExternal
}: {
  entry: ExecutorEntry;
  onOpenExternal: (url: string) => void;
}): React.JSX.Element {
  const workUrl = entry.workUrl;
  if (!workUrl) {
    return (
      <TableCell className="hidden sm:table-cell py-1.5 px-3">
        <span className="text-xs text-muted-foreground">—</span>
      </TableCell>
    );
  }
  return (
    <TableCell className="py-1.5 px-3 max-sm:ml-auto">
      <button
        type="button"
        className="focus-ring inline-flex items-center gap-0.5 rounded-sm text-caption text-link hover:text-link-hover hover:underline"
        aria-label={`Open ${entry.workLabel ?? `${formatExecutorName(entry.id)} build`} in Jenkins`}
        onClick={() => onOpenExternal(workUrl)}
      >
        Open
      </button>
    </TableCell>
  );
}

export function ExecutorTableRow({
  entry,
  isOffline = false,
  onOpenExternal
}: ExecutorTableRowProps): React.JSX.Element {
  const busy = !entry.isIdle;
  const freeLabel = formatFreeExecutorLabel(isOffline);
  const buildLabel = busy ? entry.workLabel || entry.statusLabel || "Busy" : freeLabel;

  return (
    <TableRow className="max-sm:flex max-sm:flex-wrap max-sm:items-center max-sm:gap-x-3 max-sm:gap-y-1 max-sm:px-3 max-sm:py-2">
      <ExecutorStatusCell busy={busy} freeLabel={freeLabel} />
      <TableCell
        className="truncate font-mono text-caption text-muted-foreground py-1.5 px-3"
        title={entry.id}
      >
        <span className="sm:hidden">{formatExecutorName(entry.id)}</span>
        <span className="hidden sm:inline">{entry.id}</span>
      </TableCell>
      <TableCell
        className={cn(
          "py-1.5 text-xs wrap-anywhere",
          busy ? "max-sm:order-first max-sm:w-full max-sm:font-medium" : "text-muted-foreground"
        )}
      >
        {buildLabel}
      </TableCell>
      <TableCell
        className={cn(
          "text-xs text-muted-foreground py-1.5 px-3",
          !entry.workDurationLabel && "hidden sm:table-cell"
        )}
      >
        {entry.workDurationLabel ?? "—"}
      </TableCell>
      <ExecutorProgressCell entry={entry} />
      <ExecutorOpenCell entry={entry} onOpenExternal={onOpenExternal} />
    </TableRow>
  );
}
