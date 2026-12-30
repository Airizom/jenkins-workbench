import type { SourceCommit, SourceFile } from "../../../../shared/SourceChanges";

export function filterCommits(commits: SourceCommit[], query: string) {
  const needle = query.trim().toLowerCase();
  return needle
    ? commits.filter((commit) =>
        [commit.message, commit.author, commit.sha].some((value) =>
          value.toLowerCase().includes(needle)
        )
      )
    : commits;
}

export function filterFiles(files: SourceFile[], query: string, status: string) {
  const needle = query.trim().toLowerCase();
  if (status === "all" && !needle) return files;
  return files.filter(
    (file) =>
      (status === "all" || status === file.status) &&
      (!needle ||
        file.path.toLowerCase().includes(needle) ||
        file.oldPath?.toLowerCase().includes(needle))
  );
}

export interface Folder {
  path: string;
  folders: Map<string, Folder>;
  files: SourceFile[];
}

// Build just the current page. File and directory names can coincide across trees.
export function fileTree(files: SourceFile[]) {
  const root: Folder = { path: "", folders: new Map(), files: [] };
  for (const file of files) {
    let parent = root;
    for (const part of file.path.split("/").slice(0, -1)) {
      let child = parent.folders.get(part);
      if (!child) {
        child = {
          path: parent.path ? `${parent.path}/${part}` : part,
          folders: new Map(),
          files: []
        };
        parent.folders.set(part, child);
      }
      parent = child;
    }
    parent.files.push(file);
  }
  return root;
}
