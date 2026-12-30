import { isNonNegativeSafeInteger, isPlainRecord } from "../../../shared/runtimeGuards";

export const PARAMETERS_PAGE_SIZE = 25;
export const PARAMETER_QUERY_LIMIT = 256;
export const PARAMETER_CHUNK_SIZE = 8192;

export type ParametersRequest =
  | { kind: "load" }
  | { kind: "page"; query: string; offset: number; expanded?: { id: string; chunk: number } }
  | { kind: "copy"; id: string };

export type ParameterItem = { name: string } & (
  | { status: "masked"; replacement: string }
  | { status: "unavailable" }
  | {
      status: "visible";
      kind: "String" | "Boolean" | "Number" | "List";
      id: string;
      value: string;
      length: number;
      chunk?: number;
    }
);

export interface ParametersModel {
  status: "available" | "empty" | "partial" | "unavailable" | "filtered";
  total: number;
  matched: number;
  offset: number;
  items: ParameterItem[];
}

function identifier(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9-]{36}$/.test(value);
}

export function isParametersRequest(value: unknown): value is ParametersRequest {
  if (!isPlainRecord(value)) return false;
  switch (value.kind) {
    case "load":
      return Object.keys(value).length === 1;
    case "copy":
      return identifier(value.id) && Object.keys(value).length === 2;
    case "page":
      return (
        Object.keys(value).every((key) => ["kind", "query", "offset", "expanded"].includes(key)) &&
        typeof value.query === "string" &&
        value.query.length <= PARAMETER_QUERY_LIMIT &&
        isNonNegativeSafeInteger(value.offset) &&
        value.offset % PARAMETERS_PAGE_SIZE === 0 &&
        (value.expanded === undefined ||
          (isPlainRecord(value.expanded) &&
            Object.keys(value.expanded).length === 2 &&
            identifier(value.expanded.id) &&
            isNonNegativeSafeInteger(value.expanded.chunk) &&
            value.expanded.chunk <= Number.MAX_SAFE_INTEGER / PARAMETER_CHUNK_SIZE))
      );
    default:
      return false;
  }
}

function isParameterItem(value: unknown): value is ParameterItem {
  if (!isPlainRecord(value) || typeof value.name !== "string" || !value.name) return false;
  if (value.status === "masked")
    return typeof value.replacement === "string" && !("id" in value) && !("value" in value);
  if (value.status === "unavailable") return !("id" in value) && !("value" in value);
  return (
    value.status === "visible" &&
    identifier(value.id) &&
    ["String", "Boolean", "Number", "List"].some((kind) => value.kind === kind) &&
    typeof value.value === "string" &&
    isNonNegativeSafeInteger(value.length) &&
    value.value.length <= value.length &&
    value.value.length <= PARAMETER_CHUNK_SIZE + 1 &&
    (value.chunk === undefined ||
      (isNonNegativeSafeInteger(value.chunk) && value.chunk * PARAMETER_CHUNK_SIZE < value.length))
  );
}

export function isParametersModel(value: unknown): value is ParametersModel {
  return (
    isPlainRecord(value) &&
    ["available", "empty", "partial", "unavailable", "filtered"].some(
      (status) => status === value.status
    ) &&
    isNonNegativeSafeInteger(value.total) &&
    isNonNegativeSafeInteger(value.matched) &&
    value.matched <= value.total &&
    isNonNegativeSafeInteger(value.offset) &&
    value.offset <= value.matched &&
    Array.isArray(value.items) &&
    value.items.length <= Math.min(PARAMETERS_PAGE_SIZE, value.matched - value.offset) &&
    value.items.every(isParameterItem)
  );
}
