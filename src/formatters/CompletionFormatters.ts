import {
  type BuildResultCompletionSeverity,
  resolveKnownBuildResult
} from "./BuildStatusFormatters";
import {
  formatJobColorStatusLabel,
  JOB_COLOR_RESULT_TOKEN,
  resolveJobColorStatus
} from "./JobColorFormatters";

export function completionResultFromColor(color?: string) {
  const status = resolveJobColorStatus(color);
  return status && JOB_COLOR_RESULT_TOKEN[status];
}

export function formatCompletionStatus(
  result?: unknown,
  color?: unknown
): { label: string; severity: BuildResultCompletionSeverity } {
  if (typeof result === "string") {
    const knownResult = resolveKnownBuildResult(result);
    if (knownResult) {
      return knownResult;
    }
  }

  if (typeof color === "string" && color.trim()) {
    const status = resolveJobColorStatus(color);
    if (status) {
      return (
        resolveKnownBuildResult(JOB_COLOR_RESULT_TOKEN[status]) ?? {
          label: formatJobColorStatusLabel(status),
          severity: "info"
        }
      );
    }
  }

  return { label: "Unknown", severity: "info" };
}
