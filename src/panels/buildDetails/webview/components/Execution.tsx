import * as React from "react";
import { formatDurationMs } from "../../../../formatters/DurationFormatters";
import { formatRelativeTimestampMs } from "../../../../formatters/RelativeTimeFormatters";
import { Button } from "../../../shared/webview/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger
} from "../../../shared/webview/components/ui/collapsible";
import {
  type BuildTiming,
  type ExecutionModel,
  type ExecutionRequest,
  elapsedTimes
} from "../../shared/Execution";
import type { SectionProps } from "../../shared/InspectionSection";

type ExecutionProps = SectionProps<ExecutionModel, ExecutionRequest>;

function estimateComparison(running: boolean, difference: number): [string, string] {
  const text = formatDurationMs(Math.abs(difference));
  if (running && difference < 0) return ["Estimated remaining", text];
  const comparison =
    difference === 0 ? "On estimate" : `${text} ${difference > 0 ? "over" : "under"}`;
  return ["Compared to estimate", comparison];
}

function Timing({ timing, active }: { timing: BuildTiming; active: boolean }) {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    if (!active) return;
    let timer: number | undefined;
    function tick() {
      setNow(Date.now());
    }
    function visibilityChanged() {
      window.clearInterval(timer);
      if (!document.hidden) {
        tick();
        timer = window.setInterval(tick, timing.running ? 1000 : 30_000);
      }
    }
    visibilityChanged();
    document.addEventListener("visibilitychange", visibilityChanged);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", visibilityChanged);
    };
  }, [active, timing.running]);
  const { duration, total, difference } = elapsedTimes(timing, now);
  const fields: [string, string][] = [];
  const timestamp = (label: string, value?: number) => {
    if (value === undefined) return;
    const relative = value <= now ? formatRelativeTimestampMs(value, true) : undefined;
    fields.push([label, new Date(value).toLocaleString() + (relative ? ` (${relative})` : "")]);
  };
  timestamp("Scheduled", timing.scheduled);
  timestamp("Entered queue", timing.queued);
  if (timing.queueDuration !== undefined)
    fields.push(["Queue duration", formatDurationMs(timing.queueDuration)]);
  timestamp("Started", timing.started);
  timestamp("Completed", timing.completed);
  if (duration !== undefined) fields.push(["Execution", formatDurationMs(duration)]);
  if (total !== undefined) fields.push(["Total since scheduling", formatDurationMs(total)]);
  if (timing.estimate !== undefined)
    fields.push(["Estimated duration", formatDurationMs(timing.estimate)]);
  if (difference !== undefined) {
    fields.push(estimateComparison(timing.running, difference));
  }
  return fields.length ? (
    <dl className="grid grid-cols-[minmax(0,30%)_minmax(0,1fr)] gap-x-4 gap-y-1.5 tabular-nums">
      {fields.map(([label, value]) => (
        <div className="contents" key={label}>
          <dt className="text-muted-foreground">{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  ) : (
    <p className="text-muted-foreground">Timing is unavailable.</p>
  );
}

function Agents({
  model,
  request,
  loading
}: Pick<ExecutionProps, "request" | "loading"> & { model: ExecutionModel }) {
  const { page = 0, pages = 1 } = model;
  return (
    <Collapsible
      onOpenChange={(open) => {
        if (open && model.inventory === "idle") request({ kind: "inventory" });
      }}
    >
      <CollapsibleTrigger className="text-sm font-semibold">
        Agents and executors
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-3 pt-2">
        <div className="flex flex-wrap gap-3">
          <Button size="sm" variant="link" onClick={() => request({ kind: "capacity" })}>
            Node Capacity
          </Button>
          {model.canBrowseWorkspace && (
            <Button size="sm" variant="link" onClick={() => request({ kind: "workspace" })}>
              Current job workspace in Jenkins
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            disabled={loading}
            onClick={() => request({ kind: "inventory" })}
          >
            Refresh nodes
          </Button>
        </div>
        {model.workspace && (
          <p>
            Build workspace <code>{model.workspace}</code>
          </p>
        )}
        {model.executor !== undefined && <p>Build executor #{model.executor}</p>}
        {model.assignedLabels.length > 0 && (
          <p>Assigned labels · {model.assignedLabels.join(", ")}</p>
        )}
        {loading && <p role="status">Loading execution information…</p>}
        {model.inventory === "unavailable" && (
          <p role="status">Current node information is unavailable.</p>
        )}
        {model.allocations.length === 0 && !loading && (
          <p className="text-muted-foreground">No agent allocations reported.</p>
        )}
        {model.partial && <p role="status">Only some allocations are shown.</p>}
        {pages > 1 && (
          <nav className="flex flex-wrap items-center gap-2" aria-label="Agent allocations">
            <Button
              variant="outline"
              size="sm"
              disabled={loading || page === 0}
              onClick={() => request({ kind: "page", page: page - 1 })}
            >
              Previous
            </Button>
            <span role="status">
              Page {page + 1} of {pages}
            </span>
            <Button
              variant="outline"
              size="sm"
              disabled={loading || page + 1 >= pages}
              onClick={() => request({ kind: "page", page: page + 1 })}
            >
              Next
            </Button>
          </nav>
        )}
        <ul className="space-y-3">
          {model.allocations.map((node) => {
            const id = node.targetId;
            return (
              <li
                className="space-y-1"
                key={JSON.stringify([node.controller, node.name, node.stages[0], node.labels?.[0]])}
              >
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <strong>{node.name}</strong>
                  {id && (
                    <>
                      <Button
                        size="sm"
                        variant="link"
                        onClick={() => request({ kind: "node", targetId: id })}
                        aria-label={`Node Details for ${node.name}`}
                      >
                        Node Details
                      </Button>
                      <Button
                        size="sm"
                        variant="link"
                        onClick={() => request({ kind: "jenkins", targetId: id })}
                        aria-label={`Open ${node.name} in Jenkins`}
                      >
                        Open in Jenkins
                      </Button>
                    </>
                  )}
                </div>
                {node.stages.length > 0 && <p>Allocated during {node.stages.join(", ")}</p>}
                {node.offline && <p>Currently offline</p>}
                {!!node.labels?.length && <p>Current labels · {node.labels.join(", ")}</p>}
                {!!node.oneOffExecutors?.length && (
                  <p>
                    Active one-off executors at last refresh ·{" "}
                    {node.oneOffExecutors
                      .map((n) => (n === null ? "number unavailable" : `#${n}`))
                      .join(", ")}
                  </p>
                )}
                {!!node.executors?.length && (
                  <p>
                    Active executors at last refresh ·{" "}
                    {node.executors
                      .map((n) => (n === null ? "number unavailable" : `#${n}`))
                      .join(", ")}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}

export function Execution({ model, active, request, loading, error }: ExecutionProps) {
  return (
    <section
      className="space-y-3 text-xs [overflow-wrap:anywhere]"
      aria-label="Execution"
      aria-busy={loading}
    >
      <h3 className="text-sm font-semibold">Timing</h3>
      {error && (
        <p role="alert">
          {error}{" "}
          <Button size="sm" variant="link" onClick={() => request({ kind: "load" })}>
            Retry
          </Button>
        </p>
      )}
      {!model && loading && <p role="status">Loading execution information…</p>}
      {model && (
        <>
          <Timing timing={model.timing} active={active} />
          {model.queue === "idle" && (
            <Button
              size="sm"
              variant="link"
              disabled={loading}
              onClick={() => request({ kind: "queue" })}
            >
              Look up queue entry
            </Button>
          )}
          {model.queue === "unavailable" && (
            <p className="text-muted-foreground">Queue entry time unavailable.</p>
          )}
          <Agents model={model} request={request} loading={loading} />
        </>
      )}
    </section>
  );
}
