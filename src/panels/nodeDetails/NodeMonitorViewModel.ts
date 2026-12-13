import { isFiniteNumber } from "../../shared/numbers";
import { isPlainRecord } from "../../shared/runtimeGuards";
import { trimToUndefined } from "../../shared/stringValues";
import {
  type NodeMonitorViewModel,
  NODE_DETAIL_NOT_AVAILABLE_LABEL as UNKNOWN_LABEL
} from "./shared/NodeDetailsContracts";

const MONITOR_STRING_KEYS = ["message", "status", "state", "description", "name"] as const;
const MONITOR_NUMBER_KEYS = ["size", "count", "total"] as const;

const UNITS = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];

function freeSpace(bytes: number): string {
  if (bytes < 0) return UNKNOWN_LABEL;
  let index = 0;
  let value = bytes;
  while (value >= 1024 && index < UNITS.length - 1) {
    value /= 1024;
    index++;
  }
  return `${Number(value.toFixed(1))} ${UNITS[index]} free`;
}

function describeDiskSpace(
  key: string,
  raw: Record<string, unknown>,
  size: number
): NodeMonitorViewModel {
  // Jenkins sets its own thresholds per node. A missing threshold is not a warning.
  const low =
    size >= 0 &&
    [raw.warningThreshold, raw.threshold].some(
      (threshold) => isFiniteNumber(threshold) && size < threshold
    );
  const summary = freeSpace(size);
  return low
    ? { key, raw, summary: `Low space · ${summary}`, warning: true }
    : { key, raw, summary };
}

function describeMonitor(key: string, raw: unknown): NodeMonitorViewModel {
  if (!isPlainRecord(raw)) return { key, raw, summary: summarizeMonitorValue(raw) };
  return describeMonitorRecord(key, raw);
}

function describeMonitorRecord(key: string, raw: Record<string, unknown>): NodeMonitorViewModel {
  switch (key) {
    case "hudson.node_monitors.DiskSpaceMonitor":
    case "hudson.node_monitors.TemporarySpaceMonitor":
      if (isFiniteNumber(raw.size)) return describeDiskSpace(key, raw, raw.size);
      break;
    case "hudson.node_monitors.SwapSpaceMonitor":
      if (isFiniteNumber(raw.availableSwapSpace)) {
        return {
          key,
          raw,
          summary:
            raw.totalSwapSpace === 0 ? "No swap configured" : freeSpace(raw.availableSwapSpace)
        };
      }
      break;
    case "hudson.node_monitors.ClockMonitor":
      if (isFiniteNumber(raw.diff)) return { key, raw, summary: `${raw.diff} ms offset` };
      break;
    case "hudson.node_monitors.ResponseTimeMonitor":
      if (isFiniteNumber(raw.average))
        return { key, raw, summary: raw.average < 0 ? UNKNOWN_LABEL : `${raw.average} ms` };
      break;
  }
  return { key, raw, summary: summarizeMonitorRecord(raw) };
}

export function buildMonitorEntries(data?: Record<string, unknown>): NodeMonitorViewModel[] {
  return Object.entries(isPlainRecord(data) ? data : {})
    .filter(([key]) => key !== "_class")
    .map(([key, raw]) => describeMonitor(key, raw))
    .sort(
      (left, right) =>
        Number(Boolean(right.warning)) - Number(Boolean(left.warning)) ||
        left.key.localeCompare(right.key)
    );
}

function summarizeMonitorValue(value: unknown): string {
  if (value === null || value === undefined) {
    return UNKNOWN_LABEL;
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) {
    return value.length === 1
      ? "1 item"
      : value.length > 0
        ? `${value.length} items`
        : "Empty list";
  }
  return UNKNOWN_LABEL;
}

function summarizeMonitorRecord(value: Record<string, unknown>): string {
  const candidate = pickMonitorSummary(value);
  if (candidate !== undefined) return candidate;
  const keys = Object.keys(value).filter((key) => key !== "_class");
  if (keys.length === 1) return "1 field";
  return keys.length > 0 ? `${keys.length} fields` : "Empty object";
}

function pickMonitorSummary(record: Record<string, unknown>): string | undefined {
  for (const key of MONITOR_STRING_KEYS) {
    const value = trimToUndefined(record[key]);
    if (value !== undefined) {
      return value;
    }
  }

  for (const key of MONITOR_NUMBER_KEYS) {
    const value = record[key];
    if (isFiniteNumber(value)) {
      return String(value);
    }
  }
  return undefined;
}
