export interface GitCommit {
  sha: string;
  author: string;
  timestamp: number; // milliseconds since epoch
  message: string;
  truncated?: boolean;
}

export interface GitFile {
  status: "added" | "deleted" | "modified" | "renamed" | "typeChanged";
  path: string; // destination path, or original for deletions
  oldPath?: string; // renames
  before?: { oid: string; mode: string };
  after?: { oid: string; mode: string };
  additions?: number;
  deletions?: number;
  binary?: boolean;
  empty?: boolean;
}

export interface GitComparison {
  commits: GitCommit[];
  files: GitFile[];
  commitCount?: number;
  fileCount?: number;
  additions?: number;
  deletions?: number;
  ancestor?: boolean;
  notices: string[];
}
