import { type ReactNode, useState } from "react";
import { Button } from "../../../../../shared/webview/components/ui/button";
import type { SourceRequest } from "../../../../shared/SourceChanges";

export interface SourceActions {
  repositoryId: string;
  busy: boolean;
  request: (request: SourceRequest) => void;
}

export function LineStats({ additions, deletions }: { additions?: number; deletions?: number }) {
  if (additions === undefined || deletions === undefined) return null;
  return (
    <span className="inline-flex gap-2 tabular-nums text-xs font-mono">
      <span className="text-[var(--bc-diff-added)]">
        +{additions.toLocaleString()}
        <span className="sr-only"> additions</span>
      </span>
      <span className="text-[var(--bc-diff-removed)]">
        −{deletions.toLocaleString()}
        <span className="sr-only"> deletions</span>
      </span>
    </span>
  );
}

const PAGE_SIZE = 25;

export function SourceList<T>({
  items,
  name,
  children
}: {
  items: T[];
  name: string;
  children: (page: T[]) => ReactNode;
}) {
  const [offset, setOffset] = useState(0);
  const end = Math.min(offset + PAGE_SIZE, items.length);
  if (!items.length) return <p role="status">No matching {name}.</p>;
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <p role="status" className="text-muted-foreground tabular-nums">
          Showing {offset + 1}–{end} of {items.length} {name}
        </p>
        {items.length > PAGE_SIZE && (
          <>
            <Button
              size="xs"
              variant="outline"
              aria-label={`Previous ${name} page`}
              disabled={!offset}
              onClick={() => setOffset(offset - PAGE_SIZE)}
            >
              Previous
            </Button>
            <Button
              size="xs"
              variant="outline"
              aria-label={`Next ${name} page`}
              disabled={end === items.length}
              onClick={() => setOffset(end)}
            >
              Next
            </Button>
          </>
        )}
      </div>
      {children(items.slice(offset, end))}
    </>
  );
}
