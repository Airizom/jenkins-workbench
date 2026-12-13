import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "../../../../shared/webview/components/ui/button";
import type { NodeAgentLogState } from "../../../shared/NodeAgentLogContracts";

function logStatus(state: NodeAgentLogState, atEnd: boolean): string {
  if (!state.following) return "Paused";
  if (state.catchingUp) return "Catching up with agent output…";
  if (state.loading && !state.text) return "Loading…";
  return atEnd ? "Following recent output" : "Following";
}

export function NodeAgentLogSection({
  state,
  onFollow,
  onRefresh,
  onCopy
}: {
  state: NodeAgentLogState;
  onFollow?: () => void;
  onRefresh?: () => void;
  onCopy?: () => void;
}): React.JSX.Element {
  const log = useRef<HTMLTextAreaElement>(null);
  // Following controls polling. Readers can inspect older lines without stopping it.
  const [atEnd, setAtEnd] = useState(true);
  const readingPosition = useRef(0);
  const textToScroll = !atEnd || state.following ? state.text : "";
  useLayoutEffect(() => {
    const element = log.current;
    if (!element || !textToScroll) return;
    element.scrollTop = atEnd ? element.scrollHeight : readingPosition.current;
  }, [textToScroll, atEnd]);

  return (
    <section aria-label="Agent log" className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" onClick={onFollow}>
          {state.following ? "Pause" : "Follow"}
        </Button>
        <Button variant="outline" size="sm" onClick={onRefresh} disabled={state.loading}>
          Refresh log
        </Button>
        <Button variant="outline" size="sm" onClick={onCopy} disabled={!state.text}>
          Copy log
        </Button>
      </div>
      <div className="flex min-h-7 items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground" role="status">
          {logStatus(state, atEnd)}
        </span>
        {!atEnd && (
          <Button
            variant="link"
            size="sm"
            className="shrink-0 text-xs"
            onClick={() => {
              if (!log.current) return;
              log.current.scrollTop = log.current.scrollHeight;
              log.current.focus({ preventScroll: true });
              setAtEnd(true);
            }}
          >
            Jump to latest
          </Button>
        )}
      </div>
      {state.error ? (
        <div role="alert" className="text-xs text-failure-foreground">
          Unable to load agent log: {state.error}{" "}
          <Button variant="outline" size="sm" onClick={onRefresh}>
            Retry
          </Button>
        </div>
      ) : null}
      {state.omitted ? (
        <p className="text-xs text-muted-foreground">
          Older log output omitted. Copy includes the displayed output.
        </p>
      ) : null}
      <textarea
        readOnly
        ref={log}
        aria-label="Agent log output"
        onScroll={({ currentTarget }) => {
          readingPosition.current = currentTarget.scrollTop;
          setAtEnd(
            currentTarget.scrollHeight - currentTarget.clientHeight - currentTarget.scrollTop <= 2
          );
        }}
        aria-busy={state.loading && !state.text}
        className="h-[55vh] min-h-48 w-full resize-y overflow-auto rounded-md border border-border bg-muted/30 p-3 font-mono text-xs whitespace-pre-wrap"
        value={state.text}
        placeholder={state.loading ? "Loading agent log…" : "No agent log output available."}
        spellCheck={false}
      />
    </section>
  );
}
