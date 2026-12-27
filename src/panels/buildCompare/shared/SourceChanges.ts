import { LIMITS } from "../../../git/GitLimits";
import { isPlainRecord } from "../../../shared/runtimeGuards";
import type { CompareSectionBaseViewModel } from "./BuildCompareContracts";
import { type CompareSectionStatus, compareSectionStatuses } from "./BuildCompareContracts";

export type SourceView = "commits" | "files";
export type SourceLayout = "flat" | "tree";

export interface SourceCommit {
  id: string;
  sha: string;
  author: string;
  timestamp: number;
  message: string;
  truncated?: boolean;
  web: boolean;
}

export interface SourceFile {
  id: string;
  status: "added" | "deleted" | "modified" | "renamed" | "typeChanged";
  path: string;
  oldPath?: string;
  additions?: number;
  deletions?: number;
  binary?: boolean;
  empty?: boolean;
  modeChange?: string;
  unavailable?: string;
}

export interface SourceRepository {
  id: string;
  repository: string;
  baseline: string;
  target: string;
  baselinePull?: string;
  targetPull?: string;
  local: boolean;
  multipleClones?: boolean;
}

export interface SourceChangesModel extends CompareSectionBaseViewModel {
  generation: number;
  repositories: SourceRepository[];
  selectedId?: string;
  notices: string[];
  commits: SourceCommit[];
  files: SourceFile[];
  commitCount?: number;
  fileCount?: number;
  additions?: number;
  deletions?: number;
  ancestor?: boolean;
}

export type SourceRequest =
  | { kind: "retry" }
  | { kind: "select"; repositoryId: string }
  | {
      kind: "copySha" | "openCommit" | "copyPath" | "diff";
      repositoryId: string;
      targetId: string;
    };

export interface SourceActionMessage {
  type: "sourceAction";
  revision: number;
  generation: number;
  request: SourceRequest;
}

export interface SourceUpdateMessage {
  type: "updateSourceChanges";
  revision: number;
  source: SourceChangesModel;
}

export function initialSourceModel(): SourceChangesModel {
  return {
    status: "loading",
    summaryLabel: "Checking the revisions Jenkins built…",
    generation: 0,
    repositories: [],
    commits: [],
    files: [],
    notices: []
  };
}

function id(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value);
}

function count(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function isSourceAction(message: unknown): message is SourceActionMessage {
  if (
    !isPlainRecord(message) ||
    Object.keys(message).length !== 4 ||
    message.type !== "sourceAction" ||
    !count(message.revision) ||
    !message.revision ||
    !count(message.generation) ||
    !message.generation ||
    !isPlainRecord(message.request)
  )
    return false;
  const request = message.request;
  const keys = Object.keys(request).length;
  if (request.kind === "retry") return keys === 1;
  if (!id(request.repositoryId)) return false;
  if (request.kind === "select") return keys === 2;
  return (
    keys === 3 &&
    id(request.targetId) &&
    ["copySha", "openCommit", "copyPath", "diff"].some((kind) => kind === request.kind)
  );
}

function optionalText(value: unknown) {
  return value === undefined || typeof value === "string";
}

export function isSourceModel(value: unknown): value is SourceChangesModel {
  return (
    isPlainRecord(value) &&
    count(value.generation) &&
    compareSectionStatuses.includes(value.status as CompareSectionStatus) &&
    typeof value.summaryLabel === "string" &&
    optionalText(value.detail) &&
    (value.selectedId === undefined || id(value.selectedId)) &&
    [value.fileCount, value.commitCount, value.additions, value.deletions].every(
      (n) => n === undefined || count(n)
    ) &&
    (value.ancestor === undefined || typeof value.ancestor === "boolean") &&
    Array.isArray(value.notices) &&
    value.notices.every((item) => typeof item === "string") &&
    Array.isArray(value.repositories) &&
    value.repositories.every(
      (item) =>
        isPlainRecord(item) &&
        id(item.id) &&
        typeof item.repository === "string" &&
        typeof item.local === "boolean" &&
        typeof item.baseline === "string" &&
        typeof item.target === "string" &&
        optionalText(item.baselinePull) &&
        optionalText(item.targetPull)
    ) &&
    Array.isArray(value.commits) &&
    value.commits.length <= LIMITS.commits &&
    value.commits.every(
      (item) =>
        isPlainRecord(item) &&
        id(item.id) &&
        typeof item.sha === "string" &&
        typeof item.message === "string" &&
        typeof item.author === "string" &&
        Number.isFinite(item.timestamp) &&
        typeof item.web === "boolean"
    ) &&
    Array.isArray(value.files) &&
    value.files.length <= LIMITS.files &&
    value.files.every(
      (item) =>
        isPlainRecord(item) &&
        id(item.id) &&
        typeof item.path === "string" &&
        optionalText(item.oldPath) &&
        optionalText(item.modeChange) &&
        optionalText(item.unavailable) &&
        [item.additions, item.deletions].every((n) => n === undefined || count(n)) &&
        ["added", "deleted", "modified", "renamed", "typeChanged"].some(
          (status) => status === item.status
        )
    )
  );
}
