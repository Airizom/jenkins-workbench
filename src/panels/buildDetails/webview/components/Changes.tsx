import { useEffect, useRef, useState } from "react";
import { ActionMenu } from "../../../shared/webview/components/ActionMenu";
import { SectionHeading } from "../../../shared/webview/components/SectionHeading";
import { Button } from "../../../shared/webview/components/ui/button";
import { Input } from "../../../shared/webview/components/ui/input";
import {
  CHANGE_PAGE_SIZE,
  CHANGE_SEARCH_LIMIT,
  type ChangeRow,
  type ChangesModel,
  type ChangesRequest,
  type RevisionAction,
  SOURCE_PAGE_SIZE
} from "../../shared/Changes";
import type { SectionProps } from "../../shared/InspectionSection";

type Props = SectionProps<ChangesModel, ChangesRequest>;

const actionNames: Record<RevisionAction, string> = {
  copy: "Copy SHA",
  web: "Open commit in browser",
  history: "Local history",
  files: "Local changed files",
  diff: "Commit diff",
  compare: "Compare with HEAD"
};

function Pager({
  name,
  page,
  pages,
  go
}: {
  name: string;
  page: number;
  pages: number;
  go: (index: number) => void;
}) {
  if (pages < 2) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <Button
        variant="secondary"
        size="xs"
        aria-label={`Previous ${name} page`}
        disabled={page === 0}
        onClick={() => go(page - 1)}
      >
        Previous
      </Button>
      <span aria-live="polite">
        {page + 1} of {pages}
      </span>
      <Button
        variant="secondary"
        size="xs"
        aria-label={`Next ${name} page`}
        disabled={page + 1 >= pages}
        onClick={() => go(page + 1)}
      >
        Next
      </Button>
    </div>
  );
}

function CommitDetails({
  detail,
  show
}: {
  detail: NonNullable<ChangesModel["expanded"]>;
  show: (chunk: number) => void;
}) {
  return (
    <div className="space-y-2 py-1">
      {detail.message && <p className="whitespace-pre-wrap wrap-anywhere">{detail.message}</p>}
      {detail.files.length > 0 && (
        <ul aria-label="Affected files" className="list-none p-0 font-mono">
          {detail.files.map((file) => (
            <li key={file} className="wrap-anywhere whitespace-pre-wrap">
              {file}
            </li>
          ))}
        </ul>
      )}
      <Pager name="commit details" page={detail.chunk} pages={detail.chunks} go={show} />
    </div>
  );
}

function detailLabel(fileCount: number) {
  if (!fileCount) return "Show full message";
  return `Details · ${fileCount} ${fileCount === 1 ? "file" : "files"}`;
}

function Commit({
  entry,
  request,
  expanded
}: {
  entry: ChangeRow;
  request: Props["request"];
  expanded?: ChangesModel["expanded"];
}) {
  const { targetId, revision, author, fileCount, actions } = entry;
  const [collapsed, setCollapsed] = useState(false);
  const detail = !collapsed && expanded?.targetId === targetId ? expanded : undefined;
  const show = (chunk: number) => {
    setCollapsed(false);
    request({ kind: "expand", targetId, chunk });
  };
  const commands = actions.filter((action) => action !== "copy");
  return (
    <div className="space-y-1 text-xs">
      {entry.message && !detail && (
        <p className="whitespace-pre-wrap wrap-anywhere">{entry.message}</p>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground">
        {author && <span className="wrap-anywhere">{author}</span>}
        {revision && <code className="wrap-anywhere select-all text-foreground">{revision}</code>}
        {actions.includes("copy") && (
          <Button
            variant="link"
            onClick={() => request({ kind: "action", action: "copy", targetId })}
          >
            {revision && revision.length >= 40 ? `Copy SHA (${revision.slice(0, 8)})` : "Copy ID"}
          </Button>
        )}
        {commands.length > 0 && (
          <ActionMenu
            label="Open commit"
            disabled={false}
            actions={commands.map((action) => ({
              id: action,
              label: actionNames[action],
              run: () => request({ kind: "action", action, targetId })
            }))}
          />
        )}
        {entry.expandable && (
          <Button
            variant="link"
            aria-expanded={Boolean(detail)}
            onClick={() => (detail ? setCollapsed(true) : show(0))}
          >
            {detail ? "Show less" : detailLabel(fileCount)}
          </Button>
        )}
      </div>
      {detail && <CommitDetails detail={detail} show={show} />}
    </div>
  );
}

function SourceRow({
  source,
  request,
  expanded
}: {
  source: ChangesModel["sources"][number];
  request: Props["request"];
  expanded: ChangesModel["expanded"];
}) {
  return (
    <li className="space-y-1 py-2">
      <div className="flex flex-wrap items-baseline gap-2 wrap-anywhere">
        <strong>{source.label}</strong>
        <span>{source.repository ?? "Repository unverified"}</span>
        {source.ref && <code>{source.ref}</code>}
      </div>
      {source.remote && (
        <code className="block text-muted-foreground wrap-anywhere">{source.remote}</code>
      )}
      {!source.revision && <p className="text-muted-foreground">Revision unavailable</p>}
      <Commit entry={source} request={request} expanded={expanded} />
    </li>
  );
}

function SourceControl({
  model,
  query,
  request,
  loading
}: {
  model: ChangesModel;
  query: string;
  request: Props["request"];
  loading: boolean;
}) {
  const { sources, sourceCount, expanded, page, sourcePage } = model;
  return (
    <section aria-label="Source control">
      <SectionHeading
        title="Source control"
        count={sourceCount || undefined}
        className="flex-wrap"
        actions={
          <>
            <Button
              variant="link"
              disabled={loading}
              onClick={() => request({ kind: "load", query, page, sourcePage, refresh: true })}
            >
              Refresh changes
            </Button>
            <Pager
              name="source"
              page={model.sourcePage}
              pages={Math.ceil(sourceCount / SOURCE_PAGE_SIZE)}
              go={(index) => request({ kind: "load", sourcePage: index, query, page })}
            />
          </>
        }
      />
      {!sources.length && (
        <p className="text-muted-foreground">
          Jenkins did not report a supported checkout revision.
        </p>
      )}
      <ul className="list-none p-0 divide-y divide-border">
        {sources.map((source) => (
          <SourceRow key={source.targetId} source={source} request={request} expanded={expanded} />
        ))}
      </ul>
    </section>
  );
}

function useChangeSearch(model: Props["model"], request: Props["request"], active: boolean) {
  const [query, setQuery] = useState(model?.query ?? "");
  const send = useRef(request);
  useEffect(() => {
    send.current = request;
  }, [request]);
  const applied = model?.query;
  const sourcePage = model?.sourcePage;
  useEffect(() => {
    if (!active || applied === undefined || query === applied) return;
    const timer = setTimeout(() => send.current({ kind: "load", query, sourcePage }), 200);
    return () => clearTimeout(timer);
  }, [active, query, applied, sourcePage]);
  return { query, setQuery, sourcePage };
}

export function Changes({ model, request, loading, active, error }: Props) {
  const { query, setQuery, sourcePage } = useChangeSearch(model, request, active);
  const retry = (
    <Button variant="link" onClick={() => request({ kind: "load", query, refresh: true })}>
      Retry changes
    </Button>
  );
  if (!model)
    return (
      <p role="status">
        {error ? (
          <>
            {error} {retry}
          </>
        ) : (
          "Loading source and changes…"
        )}
      </p>
    );
  const { rows, matched, total, page, expanded } = model;
  return (
    <div className="space-y-5 text-xs" aria-busy={loading}>
      <SourceControl model={model} query={query} request={request} loading={loading} />
      <section aria-label="Changelog" className="space-y-2">
        <SectionHeading
          title="Changelog"
          count={model.status === "unavailable" ? undefined : total}
          className="flex-wrap"
          actions={
            <Pager
              name="changelog"
              page={page}
              pages={Math.ceil(matched / CHANGE_PAGE_SIZE)}
              go={(index) => request({ kind: "load", query, page: index, sourcePage })}
            />
          }
        />
        {(model.warning || error || model.status === "unavailable") && (
          <p role="status">{error ?? model.warning ?? "Changelog unavailable."}</p>
        )}
        {total > 0 && (
          <>
            <Input
              type="search"
              placeholder="Search by author, message or SHA"
              aria-label="Search changelog"
              maxLength={CHANGE_SEARCH_LIMIT}
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
            />
            <p className="text-muted-foreground" role="status">
              {matched
                ? `Showing ${page * CHANGE_PAGE_SIZE + 1}–${page * CHANGE_PAGE_SIZE + rows.length} of ${matched}`
                : "No matching changes"}
            </p>
          </>
        )}
        {model.status === "empty" && <p className="text-muted-foreground">No changes recorded.</p>}
        <ul className="list-none p-0 divide-y divide-border">
          {rows.map((entry, index) => (
            <li key={entry.targetId} className="space-y-2 py-2">
              {((index === 0 && entry.repository) ||
                (index > 0 && entry.repository !== rows[index - 1].repository)) && (
                <h4 className="font-medium wrap-anywhere">
                  {entry.repository ?? "Unattributed changes"}
                </h4>
              )}
              <Commit entry={entry} request={request} expanded={expanded} />
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
