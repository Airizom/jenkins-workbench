import { isNonNegativeSafeInteger, isPlainRecord } from "../../../shared/runtimeGuards";

export const CHANGE_PAGE_SIZE = 25;
export const SOURCE_PAGE_SIZE = 10;
export const CHANGE_SEARCH_LIMIT = 256;

const ACTIONS = ["copy", "web", "history", "files", "diff", "compare"] as const;
export type RevisionAction = (typeof ACTIONS)[number];
export type ChangesRequest =
  | { kind: "load"; query?: string; page?: number; sourcePage?: number; refresh?: boolean }
  | { kind: "expand"; targetId: string; chunk: number }
  | { kind: "action"; targetId: string; action: RevisionAction };

export interface ChangeRow {
  targetId: string;
  repository?: string;
  revision?: string;
  author?: string;
  message?: string;
  fileCount: number;
  expandable: boolean;
  actions: RevisionAction[];
}

export interface SourceRow extends ChangeRow {
  label: string;
  ref?: string;
  remote?: string;
}

export interface ChangesModel {
  sources: SourceRow[];
  sourceCount: number;
  sourcePage: number;
  rows: ChangeRow[];
  total: number;
  matched: number;
  page: number;
  query: string;
  status: "available" | "unavailable" | "partial" | "empty";
  warning?: string;
  expanded?: { targetId: string; message: string; files: string[]; chunk: number; chunks: number };
}

function target(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value);
}

function action(value: unknown): value is RevisionAction {
  return ACTIONS.some((option) => option === value);
}

export function isChangesRequest(value: unknown): value is ChangesRequest {
  if (!isPlainRecord(value)) return false;
  const keys = Object.keys(value);
  if (value.kind === "load") {
    if (!keys.every((key) => ["kind", "query", "page", "sourcePage", "refresh"].includes(key)))
      return false;
    return (
      (value.query === undefined ||
        (typeof value.query === "string" && value.query.length <= CHANGE_SEARCH_LIMIT)) &&
      (value.page === undefined || isNonNegativeSafeInteger(value.page)) &&
      (value.sourcePage === undefined || isNonNegativeSafeInteger(value.sourcePage)) &&
      (value.refresh === undefined || typeof value.refresh === "boolean")
    );
  }
  return (
    keys.length === 3 &&
    target(value.targetId) &&
    ((value.kind === "action" && action(value.action)) ||
      (value.kind === "expand" && isNonNegativeSafeInteger(value.chunk)))
  );
}

function optionalText(...values: unknown[]) {
  return values.every((value) => value === undefined || typeof value === "string");
}

function row(value: unknown): boolean {
  return (
    isPlainRecord(value) &&
    target(value.targetId) &&
    optionalText(value.revision, value.repository, value.author, value.message) &&
    isNonNegativeSafeInteger(value.fileCount) &&
    typeof value.expandable === "boolean" &&
    Array.isArray(value.actions) &&
    value.actions.every(action)
  );
}

export function isChangesModel(value: unknown): value is ChangesModel {
  if (!isPlainRecord(value)) return false;
  const detail = value.expanded;
  return (
    Array.isArray(value.sources) &&
    value.sources.length <= SOURCE_PAGE_SIZE &&
    value.sources.every(
      (item) =>
        isPlainRecord(item) &&
        row(item) &&
        typeof item.label === "string" &&
        optionalText(item.ref, item.remote)
    ) &&
    Array.isArray(value.rows) &&
    value.rows.length <= CHANGE_PAGE_SIZE &&
    value.rows.every(row) &&
    [value.total, value.matched, value.page, value.sourceCount, value.sourcePage].every(
      isNonNegativeSafeInteger
    ) &&
    typeof value.query === "string" &&
    value.query.length <= CHANGE_SEARCH_LIMIT &&
    optionalText(value.warning) &&
    ["available", "partial", "unavailable", "empty"].some((entry) => entry === value.status) &&
    (detail === undefined ||
      (isPlainRecord(detail) &&
        target(detail.targetId) &&
        typeof detail.message === "string" &&
        Array.isArray(detail.files) &&
        detail.files.every((file) => typeof file === "string") &&
        isNonNegativeSafeInteger(detail.chunk) &&
        isNonNegativeSafeInteger(detail.chunks)))
  );
}
