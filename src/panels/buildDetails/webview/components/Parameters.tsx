import * as React from "react";
import { Button } from "../../../shared/webview/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger
} from "../../../shared/webview/components/ui/collapsible";
import { Input } from "../../../shared/webview/components/ui/input";
import type { SectionProps } from "../../shared/InspectionSection";
import {
  PARAMETER_CHUNK_SIZE,
  PARAMETER_QUERY_LIMIT,
  PARAMETERS_PAGE_SIZE,
  type ParameterItem,
  type ParametersModel,
  type ParametersRequest
} from "../../shared/Parameters";

type Props = SectionProps<ParametersModel, ParametersRequest>;

function ParameterValue({
  item,
  expand
}: {
  item: ParameterItem;
  expand: (id: string, chunk?: number) => void;
}) {
  if (item.status === "unavailable")
    return <span className="text-muted-foreground">Unavailable</span>;
  if (item.status === "masked")
    return (
      <span className="text-muted-foreground break-all">
        <span className="sr-only">Masked value </span>
        {item.replacement}
      </span>
    );
  if (item.length === 0) return <span className="text-muted-foreground">Empty value</span>;
  const expanded = item.chunk !== undefined;
  return (
    <>
      <div className="font-mono whitespace-pre-wrap [overflow-wrap:anywhere]">{item.value}</div>
      {expanded || item.value.length < item.length ? (
        <Button
          size="xs"
          variant="link"
          aria-expanded={expanded}
          onClick={() => expand(item.id, expanded ? undefined : 0)}
        >
          {expanded ? "Show less" : "Show more"}
        </Button>
      ) : null}
      {item.chunk !== undefined && item.length > PARAMETER_CHUNK_SIZE ? (
        <div className="flex flex-wrap gap-2 items-center">
          <Button
            size="xs"
            variant="outline"
            disabled={!item.chunk}
            onClick={() => expand(item.id, (item.chunk ?? 0) - 1)}
          >
            Previous part
          </Button>
          <span aria-live="polite">
            Part {item.chunk + 1} of {Math.ceil(item.length / PARAMETER_CHUNK_SIZE)}
          </span>
          <Button
            size="xs"
            variant="outline"
            disabled={(item.chunk + 1) * PARAMETER_CHUNK_SIZE >= item.length}
            onClick={() => expand(item.id, (item.chunk ?? 0) + 1)}
          >
            Next part
          </Button>
        </div>
      ) : null}
    </>
  );
}

export function ParameterResults({
  model,
  query,
  request
}: {
  model: ParametersModel;
  query: string;
  request: Props["request"];
}) {
  const { offset, items, matched, status } = model;
  if (status === "empty") return <p>This build had no parameters.</p>;
  if (status === "filtered") return <p>No parameters are visible with your current settings.</p>;
  if (status === "unavailable")
    return <p>Parameter information is unavailable. Select Retry to reload it.</p>;

  const showPage = (offset: number) => request({ kind: "page", query, offset });
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <span role="status">
          {matched
            ? `${offset + 1}–${offset + items.length} of ${matched}`
            : "No matching parameters"}
        </span>
        {matched > PARAMETERS_PAGE_SIZE ? (
          <>
            <Button
              size="xs"
              variant="outline"
              disabled={!offset}
              onClick={() => showPage(offset - PARAMETERS_PAGE_SIZE)}
            >
              Previous
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={offset + items.length >= matched}
              onClick={() => showPage(offset + PARAMETERS_PAGE_SIZE)}
            >
              Next
            </Button>
          </>
        ) : null}
      </div>
      <dl className="space-y-3">
        {items.map((item) => (
          <div key={item.name}>
            <dt className="font-semibold break-all">
              {item.name}
              {item.status === "visible" && (
                <span className="text-muted-foreground font-normal"> · {item.kind}</span>
              )}
            </dt>
            <dd className="flex gap-2 items-start justify-between">
              <div className="min-w-0">
                <ParameterValue
                  item={item}
                  expand={(id, chunk) =>
                    request({
                      kind: "page",
                      offset,
                      query,
                      expanded: chunk === undefined ? undefined : { id, chunk }
                    })
                  }
                />
              </div>
              {item.status === "visible" ? (
                <Button
                  variant="ghost"
                  size="xs"
                  className="shrink-0"
                  aria-label={`Copy value of ${item.name}`}
                  onClick={() => request({ kind: "copy", id: item.id })}
                >
                  Copy
                </Button>
              ) : null}
            </dd>
          </div>
        ))}
      </dl>
    </>
  );
}

export function Parameters({ actions, runAction, request, model, error, active, loading }: Props) {
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const lastQuery = React.useRef("");
  const canLoad = active && open && !loading && !error;
  React.useEffect(() => {
    if (!canLoad) return;
    if (!model) {
      lastQuery.current = "";
      request({ kind: "load" });
      return;
    }
    if (lastQuery.current === query) return;
    const timer = setTimeout(() => {
      lastQuery.current = query;
      request({ kind: "page", query, offset: 0 });
    }, 200);
    return () => clearTimeout(timer);
  }, [canLoad, model, request, query]);

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="text-xs">
      <CollapsibleTrigger className="font-semibold text-sm">
        Build Parameters{model?.total ? ` (${model.total})` : ""}
      </CollapsibleTrigger>
      <CollapsibleContent className="pt-2 space-y-3" aria-busy={loading}>
        <div className="flex flex-wrap gap-2">
          {model?.total ? (
            <Input
              type="search"
              className="min-w-0 flex-1 basis-44"
              placeholder="Filter by name or visible value"
              aria-label="Filter build parameters"
              maxLength={PARAMETER_QUERY_LIMIT}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          ) : null}
          {actions.includes("rebuildWithChanges") ? (
            <Button variant="outline" size="sm" onClick={() => runAction("rebuildWithChanges")}>
              Rebuild with Changes
            </Button>
          ) : null}
        </div>
        {loading && !model ? <p role="status">Loading parameters…</p> : null}
        {error ? <p role="alert">{error}</p> : null}
        {model?.status === "partial" ? (
          <p role="status">Some parameter records are incomplete.</p>
        ) : null}
        {model ? <ParameterResults model={model} query={query} request={request} /> : null}
        {error || model?.status === "unavailable" || model?.status === "partial" ? (
          <Button
            variant="outline"
            size="sm"
            disabled={loading}
            onClick={() => {
              lastQuery.current = "";
              request({ kind: "load" });
            }}
          >
            Retry
          </Button>
        ) : null}
      </CollapsibleContent>
    </Collapsible>
  );
}
