import { ActionMenu, type MenuAction } from "../../../../shared/webview/components/ActionMenu";
import { PanelHeader } from "../../../../shared/webview/components/PanelHeader";
import { Button } from "../../../../shared/webview/components/ui/button";
import { RefreshIcon } from "../../../../shared/webview/icons";
import { cn } from "../../../../shared/webview/lib/utils";
import type {
  BuildCompareBuildViewModel,
  ComparisonAccess
} from "../../../shared/BuildCompareContracts";
import type { BuildCompareBusyAction } from "../../state/buildCompareState";
import { resolveSharedJobName } from "./buildIdentity";

function BuildReference({
  build,
  showJob
}: {
  build: BuildCompareBuildViewModel;
  showJob: boolean;
}) {
  const jobName = showJob ? build.jobDisplayName : undefined;
  return (
    // Only a visible job name may shrink (wrapping on narrow panels); "#N" is never clipped.
    <span
      className={cn("flex max-w-full items-baseline gap-1", jobName ? "min-w-0" : "shrink-0")}
      title={build.displayName}
    >
      <span className="shrink-0 text-caption font-medium text-muted-foreground">
        {build.roleLabel}
      </span>
      {jobName ? (
        <span className="min-w-0 font-normal [overflow-wrap:anywhere]">{jobName}</span>
      ) : null}
      <span className="shrink-0 tabular-nums">{build.buildNumberLabel}</span>
    </span>
  );
}

export function BuildCompareHeader({
  baseline,
  target,
  busy,
  busyAction,
  access,
  onAction,
  onOpenDetails,
  className
}: {
  baseline: BuildCompareBuildViewModel;
  target: BuildCompareBuildViewModel;
  /** A refresh, swap, or section load that blocks both actions; the console scan does not. */
  busy: boolean;
  busyAction?: BuildCompareBusyAction;
  access?: ComparisonAccess;
  onAction: (action: BuildCompareBusyAction) => void;
  onOpenDetails: (side: "baseline" | "target") => void;
  className?: string;
}) {
  const sharedJobName = resolveSharedJobName(baseline, target);
  const refreshing = busyAction === "refresh";
  const swapping = busyAction === "swap";
  const actions: MenuAction[] = [];
  if (access === "sameJob") {
    actions.push(
      { id: "baseline", label: "Change Baseline…", run: () => onAction("baseline") },
      { id: "target", label: "Change Target…", run: () => onAction("target") },
      {
        id: "previous",
        label: "Compare with Previous Build",
        separatorBefore: true,
        run: () => onAction("previous")
      },
      {
        id: "successful",
        label: "Compare with Last Successful Build",
        run: () => onAction("successful")
      }
    );
  } else if (access === "history") {
    actions.push({ id: "history", label: "Open Job History", run: () => onAction("history") });
  }
  actions.push(
    {
      id: "openBaseline",
      label: "Open Baseline Build Details",
      separatorBefore: actions.length > 0,
      run: () => onOpenDetails("baseline")
    },
    { id: "openTarget", label: "Open Target Build Details", run: () => onOpenDetails("target") }
  );
  if (access === "sameJob")
    actions.push({
      id: "copy",
      label: "Copy Comparison Link…",
      separatorBefore: true,
      run: () => onAction("copy")
    });
  return (
    <PanelHeader
      className={className}
      maxWidthClassName="max-w-7xl"
      eyebrow="Build Compare"
      // Long job paths wrap instead of being clipped on narrow panels.
      wrapTitle
      titleTooltip={`${baseline.displayName} vs ${target.displayName}`}
      title={
        <span className="flex min-w-0 flex-col items-start gap-x-3 gap-y-0.5 sm:flex-row sm:flex-wrap sm:items-baseline">
          {sharedJobName ? (
            // Narrow panels put the job on its own line so it wraps instead of truncating away.
            <span className="min-w-0 basis-full [overflow-wrap:anywhere] sm:basis-auto">
              {sharedJobName}
            </span>
          ) : null}
          <BuildReference build={baseline} showJob={!sharedJobName} />
          <BuildReference build={target} showJob={!sharedJobName} />
        </span>
      }
      actions={
        <>
          <Button
            variant="outline"
            size="sm"
            onClick={() => onAction("refresh")}
            disabled={busy}
            aria-label={refreshing ? "Refreshing comparison" : "Refresh comparison"}
          >
            <RefreshIcon className={cn("h-3.5 w-3.5", refreshing && "animate-spin")} />
            <span className="hidden sm:inline">{refreshing ? "Refreshing…" : "Refresh"}</span>
          </Button>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => onAction("swap")}
            disabled={busy}
            aria-label="Swap sides"
          >
            {swapping ? (
              "Swapping…"
            ) : (
              <>
                Swap<span className="hidden sm:inline"> sides</span>
              </>
            )}
          </Button>
          <ActionMenu label="Comparison actions" disabled={false} busy={busy} actions={actions} />
        </>
      }
    />
  );
}
