import { isPlainRecord } from "../../../shared/runtimeGuards";

export const ARTIFACTS_PAGE_SIZE = 50;
export const ARTIFACTS_BATCH_LIMIT = 500;
export const ARTIFACTS_QUERY_LIMIT = 256;

export type ArtifactsRequest =
  | { kind: "load"; query?: string; flat?: boolean; folderId?: string; offset?: number }
  | { kind: "refresh"; flat?: boolean }
  | { kind: "downloadAll" }
  | { kind: "preview" | "download" | "copyUrl" | "copyPath"; targetId: string }
  | { kind: "downloadSelected"; targetIds: string[] };

export interface ArtifactFolder {
  folderId: string;
  name: string;
}

export interface ArtifactFile {
  targetId: string;
  name: string;
  relativePath: string;
  size?: number;
}

export interface ArtifactsModel {
  status: "available" | "partial" | "unavailable" | "empty";
  total: number;
  matches: number;
  offset: number;
  query: string;
  flat: boolean;
  breadcrumbs: ArtifactFolder[];
  items: (ArtifactFolder | ArtifactFile)[];
}

function validId(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9-]{36}$/.test(value);
}

function count(value: unknown): value is number {
  return typeof value === "number" && value >= 0 && Number.isSafeInteger(value);
}

function query(value: unknown): value is string {
  return typeof value === "string" && value.length <= ARTIFACTS_QUERY_LIMIT;
}

function validLoad(value: Record<string, unknown>, keys: string[]) {
  return (
    keys.every((key) => ["kind", "query", "flat", "folderId", "offset"].includes(key)) &&
    (value.query === undefined || query(value.query)) &&
    (value.flat === undefined || typeof value.flat === "boolean") &&
    (value.folderId === undefined || validId(value.folderId)) &&
    (value.offset === undefined ||
      (count(value.offset) && value.offset % ARTIFACTS_PAGE_SIZE === 0))
  );
}

function validBatch(value: Record<string, unknown>, keys: string[]) {
  return (
    keys.length === 2 &&
    Array.isArray(value.targetIds) &&
    value.targetIds.length > 0 &&
    value.targetIds.length <= ARTIFACTS_BATCH_LIMIT &&
    value.targetIds.every(validId) &&
    new Set(value.targetIds).size === value.targetIds.length
  );
}

export function isArtifactsRequest(value: unknown): value is ArtifactsRequest {
  if (!isPlainRecord(value)) return false;
  const keys = Object.keys(value);
  switch (value.kind) {
    case "load":
      return validLoad(value, keys);
    case "refresh":
      return keys.length === 1 || (keys.length === 2 && typeof value.flat === "boolean");
    case "downloadAll":
      return keys.length === 1;
    case "downloadSelected":
      return validBatch(value, keys);
    case "copyPath":
    case "copyUrl":
    case "preview":
    case "download":
      return keys.length === 2 && validId(value.targetId);
    default:
      return false;
  }
}

function isFolder(value: unknown): value is ArtifactFolder {
  return isPlainRecord(value) && typeof value.name === "string" && validId(value.folderId);
}

function isFile(value: unknown): value is ArtifactFile {
  return (
    isPlainRecord(value) &&
    typeof value.name === "string" &&
    validId(value.targetId) &&
    typeof value.relativePath === "string" &&
    (value.size === undefined || count(value.size))
  );
}

export function isArtifactsModel(value: unknown): value is ArtifactsModel {
  return (
    isPlainRecord(value) &&
    (value.status === "available" ||
      value.status === "partial" ||
      value.status === "unavailable" ||
      value.status === "empty") &&
    count(value.total) &&
    count(value.matches) &&
    count(value.offset) &&
    query(value.query) &&
    typeof value.flat === "boolean" &&
    Array.isArray(value.breadcrumbs) &&
    value.breadcrumbs.every(isFolder) &&
    Array.isArray(value.items) &&
    value.items.length <= ARTIFACTS_PAGE_SIZE &&
    value.items.every((item) => isFolder(item) || isFile(item))
  );
}
