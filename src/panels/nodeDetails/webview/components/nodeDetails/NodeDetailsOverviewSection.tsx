import type * as React from "react";
import { Button } from "../../../../shared/webview/components/ui/button";
import { CpuIcon, GaugeIcon, TagIcon, TerminalIcon } from "../../../../shared/webview/icons";
import { NODE_DETAIL_NOT_AVAILABLE_LABEL } from "../../../shared/NodeDetailsContracts";
import { NODE_DETAILS_TABS, type NodeDetailsTab } from "../../nodeDetailsTabValues";
import type { NodeDetailsState } from "../../state/nodeDetailsState";
import { ExecutorSlotGrid } from "./ExecutorSlotGrid";
import { formatExecutorName } from "./executorUtilization";
import { LabelChips } from "./LabelChips";
import { formatMonitorLabel } from "./monitorLabels";
import { buildConnectionRows } from "./nodeDetailsUtils";
import { OverviewCard } from "./OverviewCard";
import { QueuePreviewCard } from "./QueuePreviewCard";

const BUILD_LIST_LIMIT = 8;

type NodeDetailsOverviewSectionProps = {
  state: NodeDetailsState;
  onOpenExternal: (url: string) => void;
  onShowTab: (tab: NodeDetailsTab) => void;
};
/**
 * The hero stays visible across tabs and already states the status, offline
 * reason and time, and executor counts, so the Overview does not repeat them:
 * it shows per-slot executors, queued work, labels, and connection facts.
 */
export function NodeDetailsOverviewSection({
  state,
  onOpenExternal,
  onShowTab
}: NodeDetailsOverviewSectionProps): React.JSX.Element {
  const connectionRows = buildConnectionRows(state);
  const total = state.executors.length + state.oneOffExecutors.length;
  const running =
    total > BUILD_LIST_LIMIT
      ? []
      : [
          ...state.executors.map((entry) => ({ entry, slot: formatExecutorName(entry.id) })),
          ...state.oneOffExecutors.map((entry) => ({
            entry,
            slot: entry.id.startsWith("One-off ") ? entry.id : `One-off ${entry.id}`
          }))
        ].filter(({ entry }) => !entry.isIdle);
  const showBuilds = running.length > 0;
  const showExecutors = () => onShowTab(NODE_DETAILS_TABS.EXECUTORS);

  return (
    <div className="grid grid-cols-1 gap-3 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)] md:items-start">
      <div className="space-y-3">
        <OverviewCard
          icon={<CpuIcon className="h-4 w-4" />}
          title={showBuilds ? "Running builds" : "Executors"}
          meta={
            total > 0 ? (
              <Button
                variant="link"
                size="sm"
                className="text-xs"
                onClick={showExecutors}
                aria-label="Open the Executors tab"
              >
                View executors
              </Button>
            ) : undefined
          }
        >
          {showBuilds ? (
            <ul className="m-0 list-none divide-y divide-border p-0">
              {running.map(({ entry, slot }) => (
                <li
                  key={slot}
                  className="flex flex-col gap-x-3 gap-y-1 py-2 text-xs first:pt-0 last:pb-0 min-[480px]:flex-row min-[480px]:flex-wrap min-[480px]:items-baseline min-[480px]:justify-between"
                >
                  {entry.workUrl ? (
                    <button
                      type="button"
                      className="focus-ring min-w-0 max-w-full self-start text-left text-link wrap-anywhere hover:underline"
                      aria-label={`Open ${entry.workLabel ?? slot} in Jenkins`}
                      onClick={() => entry.workUrl && onOpenExternal(entry.workUrl)}
                    >
                      {entry.workLabel ?? slot}
                    </button>
                  ) : (
                    <span className="wrap-anywhere">{entry.workLabel ?? "Busy"}</span>
                  )}
                  <span className="text-caption tabular-nums text-muted-foreground">
                    {[slot, entry.workDurationLabel, entry.progressLabel]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </li>
              ))}
            </ul>
          ) : total > 0 ? (
            <ExecutorSlotGrid
              executors={state.executors}
              oneOffExecutors={state.oneOffExecutors}
              isOffline={state.isOffline}
              onOpenExternal={onOpenExternal}
              onViewAll={showExecutors}
            />
          ) : (
            <div className="rounded border border-border bg-muted-soft px-3 py-2 text-xs text-muted-foreground">
              {state.executorsLabel === NODE_DETAIL_NOT_AVAILABLE_LABEL
                ? "Executor data is not available for this node."
                : "This node has no executors."}
            </div>
          )}
        </OverviewCard>

        <QueuePreviewCard
          queuedWork={state.queuedWork}
          onOpenExternal={onOpenExternal}
          onShowQueue={() => onShowTab(NODE_DETAILS_TABS.QUEUE)}
        />
      </div>

      <div className="space-y-3">
        <MonitorsTeaser
          state={state}
          onShowDiagnostics={() => onShowTab(NODE_DETAILS_TABS.DIAGNOSTICS)}
        />
        <OverviewCard
          icon={<TagIcon className="h-4 w-4" />}
          title="Labels"
          meta={state.labels.length > 0 ? `${state.labels.length}` : undefined}
        >
          <LabelChips labels={state.labels} />
        </OverviewCard>

        {connectionRows.length > 0 ? (
          <OverviewCard icon={<TerminalIcon className="h-4 w-4" />} title="Connection">
            <dl className="m-0 grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-1.5 text-xs">
              {connectionRows.map((row) => (
                <div key={row.label} className="contents">
                  <dt className="flex items-center gap-1.5 text-muted-foreground">
                    <span aria-hidden="true">{row.icon}</span>
                    {row.label}
                  </dt>
                  <dd className="m-0 font-medium">{row.value}</dd>
                </div>
              ))}
            </dl>
          </OverviewCard>
        ) : null}
      </div>
    </div>
  );
}

function MonitorsTeaser({
  state,
  onShowDiagnostics
}: {
  state: NodeDetailsState;
  onShowDiagnostics: () => void;
}): React.JSX.Element {
  if (state.advancedLoaded && state.monitorData.length > 0) {
    return (
      <OverviewCard
        icon={<GaugeIcon className="h-4 w-4" />}
        title="Monitors"
        meta={
          <Button
            variant="link"
            size="sm"
            className="text-xs"
            onClick={onShowDiagnostics}
            aria-label="Open the Diagnostics tab"
          >
            Open diagnostics
          </Button>
        }
      >
        <div className="space-y-1.5">
          {state.monitorData.slice(0, 3).map((monitor) => (
            <div
              key={monitor.key}
              className={
                monitor.warning
                  ? "flex flex-wrap justify-between gap-x-2 rounded bg-warning-soft px-2 py-1 text-warning-foreground"
                  : "flex flex-wrap items-baseline justify-between gap-x-2"
              }
            >
              <div className="truncate text-caption text-muted-foreground" title={monitor.key}>
                {formatMonitorLabel(monitor.key)}
              </div>
              <div className="wrap-anywhere text-xs font-medium" title={monitor.summary}>
                {monitor.summary}
              </div>
            </div>
          ))}
        </div>
      </OverviewCard>
    );
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-mutedBorder bg-muted-soft px-3 py-2.5">
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <GaugeIcon className="h-3.5 w-3.5" />
        {state.advancedLoaded
          ? "No monitor data was reported for this node."
          : "Disk space, swap, clock, and response-time monitors, plus load statistics."}
      </div>
      <Button
        variant="secondary"
        size="sm"
        className="h-6 px-2 text-caption"
        onClick={onShowDiagnostics}
      >
        Open diagnostics
      </Button>
    </div>
  );
}
