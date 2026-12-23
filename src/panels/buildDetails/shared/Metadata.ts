import { isPlainRecord } from "../../../shared/runtimeGuards";

export const CAUSES_PER_PAGE = 25;

export interface BuildLink {
  label: string;
  targetId: string;
}

export interface BuildCause {
  label: string;
  user?: string;
  description?: string;
  source?: BuildLink;
}

export interface MetadataModel {
  fields: Array<{ label: string; value: string }>;
  navigation: BuildLink[];
  causes: BuildCause[];
  causeCount?: number;
  causeOffset: number;
  notice?: string;
}

export type MetadataRequest =
  | { kind: "load"; offset?: number }
  | { kind: "navigate"; targetId: string };

function isTargetId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isOffset(value: unknown): value is number {
  return isCount(value) && value % CAUSES_PER_PAGE === 0;
}

export function isMetadataRequest(value: unknown): value is MetadataRequest {
  if (!isPlainRecord(value)) return false;
  const keys = Object.keys(value);
  if (value.kind === "load") {
    return (
      keys.every((key) => key === "kind" || key === "offset") &&
      (value.offset === undefined || isOffset(value.offset))
    );
  }
  return value.kind === "navigate" && keys.length === 2 && isTargetId(value.targetId);
}

function isOptionalText(value: unknown) {
  return value === undefined || typeof value === "string";
}

function isLink(value: unknown): value is BuildLink {
  return isPlainRecord(value) && typeof value.label === "string" && isTargetId(value.targetId);
}

export function isMetadataModel(value: unknown): value is MetadataModel {
  return (
    isPlainRecord(value) &&
    Array.isArray(value.fields) &&
    value.fields.every(
      (field) =>
        isPlainRecord(field) && typeof field.label === "string" && typeof field.value === "string"
    ) &&
    Array.isArray(value.navigation) &&
    value.navigation.every(isLink) &&
    Array.isArray(value.causes) &&
    value.causes.length <= CAUSES_PER_PAGE &&
    value.causes.every(
      (cause) =>
        isPlainRecord(cause) &&
        typeof cause.label === "string" &&
        isOptionalText(cause.user) &&
        isOptionalText(cause.description) &&
        (cause.source === undefined || isLink(cause.source))
    ) &&
    isOffset(value.causeOffset) &&
    (value.causeCount === undefined || isCount(value.causeCount)) &&
    isOptionalText(value.notice)
  );
}
