import { formatDurationMs } from "./DurationFormatters";
import { formatRelativeTimestampMs, LOCALE_TIMESTAMP_OPTIONS } from "./RelativeTimeFormatters";

export function formatNumber(value: number): string {
  return value.toLocaleString();
}

let timestampFormatter: Intl.DateTimeFormat | undefined;

export function formatOptionalLocaleTimestamp(timestamp?: number): string {
  if (typeof timestamp !== "number" || !Number.isFinite(timestamp)) {
    return "";
  }
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return date.toString();
  timestampFormatter ??= new Intl.DateTimeFormat(undefined, LOCALE_TIMESTAMP_OPTIONS);
  return timestampFormatter.format(date);
}

export function formatLocaleTimestampWithRelative(
  timestampMs: number,
  includeRelative: boolean
): string {
  const absolute = formatOptionalLocaleTimestamp(timestampMs);
  if (!includeRelative) {
    return absolute;
  }
  const relative = formatRelativeTimestampMs(timestampMs);
  return relative ? `${absolute} (${relative})` : absolute;
}

export function formatOptionalDurationMs(duration?: number): string {
  if (typeof duration !== "number" || !Number.isFinite(duration) || duration < 0) {
    return "";
  }
  return formatDurationMs(duration);
}
