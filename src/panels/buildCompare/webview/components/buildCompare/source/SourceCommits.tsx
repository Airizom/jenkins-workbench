import { useId, useState } from "react";
import { Button } from "../../../../../shared/webview/components/ui/button";
import { Input } from "../../../../../shared/webview/components/ui/input";
import { ChevronRightIcon, CopyIcon, ExternalLinkIcon } from "../../../../../shared/webview/icons";
import type { SourceCommit } from "../../../../shared/SourceChanges";
import { type SourceActions, SourceList } from "./SourceList";
import { filterCommits } from "./sourceModel";

function CommitRow({
  commit,
  request,
  busy,
  repositoryId
}: SourceActions & { commit: SourceCommit }) {
  const [expanded, setExpanded] = useState(false);
  const { sha, author, timestamp, message, id: targetId } = commit;
  const subjectId = useId();
  const short = sha.slice(0, 12);
  const date = new Date(timestamp);
  return (
    <li className="space-y-1 py-2">
      <Button
        variant="ghost"
        className="-mx-1 h-auto max-w-full items-start justify-start px-1 py-0.5 whitespace-normal text-left text-xs"
        aria-label={`Details for commit ${short}`}
        aria-expanded={expanded}
        aria-describedby={subjectId}
        onClick={() => setExpanded(!expanded)}
      >
        <ChevronRightIcon className={expanded ? "shrink-0 rotate-90" : "shrink-0"} />
        <span id={subjectId} className="line-clamp-2 wrap-anywhere">
          {message.split("\n", 1)[0] || "Untitled commit"}
        </span>
      </Button>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 pl-5 text-muted-foreground">
        <code className="break-all select-all text-foreground">{expanded ? sha : short}</code>
        <Button
          variant="ghost"
          size="icon-sm"
          title="Copy SHA"
          aria-label={`Copy SHA ${short}`}
          disabled={busy}
          onClick={() => request({ kind: "copySha", repositoryId, targetId })}
        >
          <CopyIcon />
        </Button>
        {commit.web && (
          <Button
            variant="ghost"
            size="icon-sm"
            title="Open commit in browser"
            aria-label={`Open commit ${short} in browser`}
            disabled={busy}
            onClick={() => request({ kind: "openCommit", repositoryId, targetId })}
          >
            <ExternalLinkIcon />
          </Button>
        )}
        <span className="wrap-anywhere">{author}</span>
        {Number.isFinite(date.getTime()) ? (
          <time dateTime={date.toISOString()}>{date.toLocaleString()}</time>
        ) : (
          <span>Time unavailable</span>
        )}
      </div>
      {expanded && <p className="pl-5 whitespace-pre-wrap wrap-anywhere">{message}</p>}
      {commit.truncated && <p className="pl-5 text-muted-foreground">Commit details truncated.</p>}
    </li>
  );
}

export function SourceCommits({
  commits,
  total,
  ...actions
}: SourceActions & { commits: SourceCommit[]; total?: number }) {
  const [query, setQuery] = useState("");
  if (!commits.length)
    return (
      <p role="status">{total === 0 ? "No target-only commits." : "Commit history unavailable."}</p>
    );
  return (
    <div className="space-y-2">
      <Input
        type="search"
        aria-label="Search commits"
        maxLength={256}
        value={query}
        onChange={(e) => setQuery(e.currentTarget.value)}
        placeholder="Search by message, author or SHA"
      />
      <SourceList key={query} items={filterCommits(commits, query)} name="commits">
        {(page) => (
          <ul className="divide-y divide-border">
            {page.map((commit) => (
              <CommitRow key={commit.id} commit={commit} {...actions} />
            ))}
          </ul>
        )}
      </SourceList>
    </div>
  );
}
