import { useState } from "react";
import { Button } from "../../../../../shared/webview/components/ui/button";
import { Input } from "../../../../../shared/webview/components/ui/input";
import {
  ToggleGroup,
  ToggleGroupItem
} from "../../../../../shared/webview/components/ui/toggle-group";
import { ChevronRightIcon, CopyIcon } from "../../../../../shared/webview/icons";
import type { SourceFile, SourceLayout } from "../../../../shared/SourceChanges";
import {
  readBuildCompareUiState,
  writeBuildCompareUiState
} from "../../../lib/buildComparePanelState";
import { CompareChangeBadge } from "../shared/CompareChangeBadge";
import { LineStats, type SourceActions, SourceList } from "./SourceList";
import { type Folder, fileTree, filterFiles } from "./sourceModel";

const labels = {
  added: "Added",
  deleted: "Deleted",
  modified: "Modified",
  renamed: "Renamed",
  typeChanged: "Type changed"
} as const;

function FileRow({
  file,
  tree,
  busy,
  request,
  repositoryId
}: SourceActions & { file: SourceFile; tree?: boolean }) {
  const { path, oldPath, status, id: targetId } = file;
  const changeType = status === "deleted" ? "removed" : status === "added" ? "added" : "changed";
  return (
    <li className="flex flex-wrap items-center gap-2 py-1.5">
      <CompareChangeBadge changeType={changeType} label={labels[status]} />
      <Button
        variant="link"
        className="min-w-0 flex-1 basis-40 justify-start text-left font-mono whitespace-pre-wrap wrap-anywhere"
        disabled={busy}
        aria-label={`Open diff for ${path}`}
        title={path}
        onClick={() => request({ kind: "diff", targetId, repositoryId })}
      >
        <span>
          {oldPath ? (
            <>
              <bdi>{oldPath}</bdi> →{" "}
            </>
          ) : null}
          <bdi>{tree && !oldPath ? path.split("/").at(-1) : path}</bdi>
        </span>
      </Button>
      {file.modeChange && <code>{file.modeChange}</code>}
      {file.empty && <span>Empty file</span>}
      {file.binary ? (
        <span>Binary</span>
      ) : (
        <LineStats additions={file.additions} deletions={file.deletions} />
      )}
      <Button
        variant="ghost"
        size="icon-sm"
        title="Copy relative path"
        aria-label={`Copy path for ${path}`}
        disabled={busy}
        onClick={() => request({ kind: "copyPath", targetId, repositoryId })}
      >
        <CopyIcon />
      </Button>
      {file.unavailable && (
        <span role="status" className="basis-full wrap-anywhere text-muted-foreground">
          Content unavailable. {file.unavailable} Select the path to retry.
        </span>
      )}
    </li>
  );
}

function FolderRows({
  folder,
  depth,
  actions
}: {
  folder: Folder;
  depth: number;
  actions: SourceActions;
}) {
  const [open, setOpen] = useState(true);
  // Collapse long chains to keep deep paths readable in small editor groups.
  const prefix = folder.path.lastIndexOf("/") + 1;
  let node = folder;
  while (node.folders.size === 1 && !node.files.length) node = Array.from(node.folders.values())[0];
  return (
    <li>
      <Button
        variant="ghost"
        size="xs"
        className="h-auto max-w-full py-1 font-mono text-left whitespace-pre-wrap wrap-anywhere"
        aria-expanded={open}
        aria-label={`Toggle folder ${node.path}`}
        onClick={() => setOpen(!open)}
      >
        <ChevronRightIcon className={open ? "shrink-0 rotate-90" : "shrink-0"} />
        <span>{node.path.slice(prefix)}/</span>
      </Button>
      {open && (
        <ul className={depth < 5 ? "border-l border-border pl-3" : undefined}>
          {[...node.folders.values()].map((child) => (
            <FolderRows key={child.path} folder={child} depth={depth + 1} actions={actions} />
          ))}
          {node.files.map((file) => (
            <FileRow key={file.id} file={file} tree {...actions} />
          ))}
        </ul>
      )}
    </li>
  );
}

function Page({
  files,
  tree,
  actions
}: {
  files: SourceFile[];
  tree: boolean;
  actions: SourceActions;
}) {
  const folders = tree ? fileTree(files) : undefined;
  return (
    <ul className="divide-y divide-border">
      {folders &&
        [...folders.folders.values()].map((child) => (
          <FolderRows key={child.path} folder={child} depth={0} actions={actions} />
        ))}
      {(folders?.files ?? files).map((file) => (
        <FileRow key={file.id} file={file} {...actions} />
      ))}
    </ul>
  );
}

export function SourceFiles({
  files,
  total,
  ...actions
}: SourceActions & { files: SourceFile[]; total?: number }) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [layout, setLayout] = useState<SourceLayout>(
    () => readBuildCompareUiState().sourceLayout ?? "flat"
  );
  if (!files.length)
    return (
      <p role="status">
        {total === 0 ? "The snapshots contain the same files." : "Changed files unavailable."}
      </p>
    );
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Input
          type="search"
          className="min-w-0 flex-1 basis-48"
          maxLength={256}
          aria-label="Search changed files"
          value={query}
          onChange={(e) => setQuery(e.currentTarget.value)}
          placeholder="Search paths"
        />
        <select
          className="focus-ring h-7 rounded-md border border-dropdown-border bg-dropdown px-2 text-dropdown-foreground"
          aria-label="File status"
          value={status}
          onChange={(event) => setStatus(event.currentTarget.value)}
        >
          <option value="all">All statuses</option>
          {Object.entries(labels).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <ToggleGroup
          type="single"
          aria-label="File layout"
          value={layout}
          onValueChange={(value) => {
            if (value !== "flat" && value !== "tree") return;
            setLayout(value);
            writeBuildCompareUiState({ ...readBuildCompareUiState(), sourceLayout: value });
          }}
        >
          <ToggleGroupItem value="flat">Flat</ToggleGroupItem>
          <ToggleGroupItem value="tree">Tree</ToggleGroupItem>
        </ToggleGroup>
      </div>
      <SourceList key={`${status}:${query}`} items={filterFiles(files, query, status)} name="files">
        {(page) => <Page files={page} tree={layout === "tree"} actions={actions} />}
      </SourceList>
    </div>
  );
}
