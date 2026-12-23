import * as React from "react";
import { Button } from "../../../shared/webview/components/ui/button";
import { Checkbox } from "../../../shared/webview/components/ui/checkbox";
import { Input } from "../../../shared/webview/components/ui/input";
import { ToggleGroup, ToggleGroupItem } from "../../../shared/webview/components/ui/toggle-group";
import { CopyIcon, DownloadIcon, EyeIcon, LinkIcon } from "../../../shared/webview/icons";
import {
  ARTIFACTS_BATCH_LIMIT,
  ARTIFACTS_PAGE_SIZE,
  ARTIFACTS_QUERY_LIMIT,
  type ArtifactFile,
  type ArtifactsModel,
  type ArtifactsRequest
} from "../../shared/Artifacts";
import type { SectionProps } from "../../shared/InspectionSection";
import {
  getBuildDetailsPanelUiState,
  setBuildDetailsPanelUiState
} from "../lib/buildDetailsPanelState";

type Props = SectionProps<ArtifactsModel, ArtifactsRequest>;

const operations = [
  ["preview", "Preview", EyeIcon],
  ["download", "Download", DownloadIcon],
  ["copyPath", "Copy path", CopyIcon],
  ["copyUrl", "Copy Jenkins URL", LinkIcon]
] as const;

function FileRow({
  file,
  request,
  selected,
  toggle
}: {
  file: ArtifactFile;
  request: Props["request"];
  selected: ReadonlySet<string>;
  toggle: (id: string) => void;
}) {
  const { name, targetId, relativePath, size } = file;
  const checked = selected.has(targetId);
  return (
    <li className="flex flex-wrap items-center gap-2 py-2">
      <div className="flex min-w-0 flex-1 basis-48 items-center gap-2">
        <Checkbox
          checked={checked}
          disabled={!checked && selected.size >= ARTIFACTS_BATCH_LIMIT}
          aria-label={`Select ${relativePath}`}
          onCheckedChange={() => toggle(targetId)}
        />
        <div className="min-w-0 break-all">
          <div>{name}</div>
          {relativePath !== name ? (
            <div className="text-caption text-muted-foreground">{relativePath}</div>
          ) : null}
        </div>
      </div>
      {size !== undefined ? (
        <span className="text-muted-foreground text-caption">
          {size.toLocaleString()} {size === 1 ? "byte" : "bytes"}
        </span>
      ) : null}
      <div className="flex gap-1">
        {operations.map(([kind, label, Icon]) => (
          <Button
            key={kind}
            variant="ghost"
            size="icon-sm"
            title={label}
            aria-label={`${label}: ${relativePath}`}
            onClick={() => request({ kind, targetId })}
          >
            <Icon className="h-3.5 w-3.5" />
          </Button>
        ))}
      </div>
    </li>
  );
}

function ArtifactNavigation({
  model,
  request
}: {
  model: ArtifactsModel;
  request: Props["request"];
}) {
  const { query, flat, breadcrumbs, offset, matches, items } = model;
  const showPage = (offset: number) =>
    request({ kind: "load", flat, query, folderId: breadcrumbs.at(-1)?.folderId, offset });
  return (
    <div className="flex items-center flex-wrap gap-2">
      {!flat && !query.trim() ? (
        <nav aria-label="Artifact folders" className="flex flex-wrap items-center gap-1">
          <Button
            variant="link"
            disabled={!breadcrumbs.length}
            onClick={() => request({ kind: "load" })}
          >
            Root
          </Button>
          {breadcrumbs.map(({ folderId, name }, i) => (
            <React.Fragment key={folderId}>
              <span aria-hidden="true">/</span>
              {i === breadcrumbs.length - 1 ? (
                <span aria-current="page" className="break-all">
                  {name}
                </span>
              ) : (
                <Button
                  variant="link"
                  className="whitespace-normal break-all"
                  onClick={() => request({ kind: "load", folderId })}
                >
                  {name}
                </Button>
              )}
            </React.Fragment>
          ))}
        </nav>
      ) : null}
      <span role="status" className="text-muted-foreground">
        {matches ? `${offset + 1}–${offset + items.length} of ${matches}` : "No matching artifacts"}
      </span>
      {matches > ARTIFACTS_PAGE_SIZE ? (
        <>
          <Button
            variant="outline"
            size="xs"
            disabled={!offset}
            onClick={() => showPage(offset - ARTIFACTS_PAGE_SIZE)}
          >
            Previous
          </Button>
          <Button
            variant="outline"
            size="xs"
            disabled={offset + items.length >= matches}
            onClick={() => showPage(offset + ARTIFACTS_PAGE_SIZE)}
          >
            Next
          </Button>
        </>
      ) : null}
    </div>
  );
}

function ArtifactHeader({
  model,
  error,
  request,
  loading,
  refresh
}: Pick<Props, "model" | "error" | "request" | "loading"> & { refresh: () => void }) {
  return (
    <>
      {" "}
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold mr-auto">
          Artifacts{model && model.status !== "unavailable" ? ` (${model.total})` : ""}
        </h2>
        <Button size="xs" variant="outline" disabled={loading} onClick={refresh}>
          {error || model?.status === "unavailable" ? "Retry" : "Refresh"}
        </Button>
        {model && (model.total > 0 || model.status === "partial") ? (
          <Button
            size="sm"
            variant="outline"
            className="whitespace-normal h-auto min-h-7"
            onClick={() => request({ kind: "downloadAll" })}
          >
            Download All Artifacts as ZIP
          </Button>
        ) : null}
      </div>
      {loading ? <p role="status">Loading artifacts…</p> : null}
      {error ? <p role="alert">{error}</p> : null}
      {model?.status === "unavailable" ? <p>Jenkins did not provide an artifact list.</p> : null}
      {model?.status === "empty" ? <p>No artifacts were archived for this build.</p> : null}
      {model?.status === "partial" ? (
        <p>Only available artifacts are listed. The list is incomplete. Refresh to retry.</p>
      ) : null}
    </>
  );
}

export function Artifacts({ model, active, loading, error, request }: Props) {
  const [query, setQuery] = React.useState(model?.query ?? "");
  const [selected, setSelected] = React.useState(new Set<string>());
  const folderId = model?.breadcrumbs.at(-1)?.folderId;
  const flat = model?.flat;
  const canSearch = active && !loading && !error;
  const applied = model?.query;
  React.useEffect(() => {
    if (!canSearch || applied === undefined || query === applied) return;
    const timer = setTimeout(() => request({ kind: "load", query, folderId, flat }), 200);
    return () => clearTimeout(timer);
  }, [canSearch, applied, query, folderId, flat, request]);

  const refresh = () => {
    setSelected(new Set());
    setQuery("");
    request({ kind: "refresh", flat: flat ?? getBuildDetailsPanelUiState().artifactFlat });
  };
  const toggle = (id: string) =>
    setSelected((previous) => {
      const next = new Set(previous);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  return (
    <section aria-label="Artifact browser" aria-busy={loading} className="space-y-3 text-xs">
      <ArtifactHeader
        model={model}
        error={error}
        request={request}
        loading={loading}
        refresh={refresh}
      />
      {model && model.total > 0 ? (
        <>
          <div className="flex flex-wrap gap-2 items-center">
            <Input
              type="search"
              aria-label="Search artifacts"
              placeholder="Search all filenames and paths"
              className="min-w-0 flex-1 basis-56"
              maxLength={ARTIFACTS_QUERY_LIMIT}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <ToggleGroup
              type="single"
              aria-label="Artifact view"
              value={flat ? "flat" : "folders"}
              disabled={Boolean(query.trim())}
              onValueChange={(value) => {
                if (value) {
                  setBuildDetailsPanelUiState({ artifactFlat: value === "flat" });
                  request({ kind: "load", flat: value === "flat", folderId });
                }
              }}
            >
              <ToggleGroupItem value="folders">Folders</ToggleGroupItem>
              <ToggleGroupItem value="flat">Flat list</ToggleGroupItem>
            </ToggleGroup>
          </div>
          {selected.size ? (
            <div className="flex flex-wrap gap-2 items-center">
              <Button
                size="sm"
                onClick={() => request({ kind: "downloadSelected", targetIds: [...selected] })}
              >
                Download selected ({selected.size})
              </Button>
              <Button size="xs" variant="ghost" onClick={() => setSelected(new Set())}>
                Clear selection
              </Button>
              {selected.size >= ARTIFACTS_BATCH_LIMIT ? (
                <span role="status">Select up to {ARTIFACTS_BATCH_LIMIT} files at once.</span>
              ) : null}
            </div>
          ) : null}
          <ArtifactNavigation model={model} request={request} />
          <ul className="m-0 p-0 list-none divide-y divide-border">
            {model.items.map((item) =>
              "folderId" in item ? (
                <li className="py-2" key={item.folderId}>
                  <Button
                    variant="link"
                    aria-label={`Open folder ${item.name}`}
                    className="whitespace-normal break-all"
                    onClick={() => request({ kind: "load", folderId: item.folderId })}
                  >
                    {item.name}/
                  </Button>
                </li>
              ) : (
                <FileRow
                  key={item.targetId}
                  file={item}
                  request={request}
                  selected={selected}
                  toggle={toggle}
                />
              )
            )}
          </ul>
        </>
      ) : null}
    </section>
  );
}
