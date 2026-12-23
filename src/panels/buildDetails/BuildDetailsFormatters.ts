import { formatDurationMs } from "../../formatters/DurationFormatters";
import type { PipelineRun } from "../../jenkins/pipeline/PipelineTypes";
import type { JenkinsBuildDetails } from "../../jenkins/types";
import { formatBuildHeaderLabels } from "../../shared/build/BuildHeaderLabels";
import { textTailStart } from "../../shared/stringValues";
import { buildTiming } from "./inspection/BuildTiming";
import { elapsedTimes } from "./shared/Execution";

export function formatBuildDetailsHeaderLabels(
  details?: JenkinsBuildDetails,
  pipeline?: PipelineRun
): {
  resultLabel: string;
  resultClass: string;
  durationLabel: string;
  timestampLabel: string;
  culpritsLabel: string;
} {
  const timing = details && buildTiming(details, pipeline);
  const labels = formatBuildHeaderLabels(details && { ...details, timestamp: timing?.scheduled });
  const elapsed = timing && elapsedTimes(timing, Date.now());
  return {
    ...labels,
    durationLabel:
      elapsed?.duration !== undefined
        ? formatDurationMs(elapsed.duration)
        : timing?.running && elapsed?.total !== undefined
          ? `${formatDurationMs(elapsed.total)} since scheduling`
          : "Unknown",
    culpritsLabel: details ? formatCulprits(details.culprits) : "Unknown"
  };
}

function formatCulprits(culprits: JenkinsBuildDetails["culprits"] | undefined): string {
  if (!Array.isArray(culprits) || culprits.length === 0) {
    return "None";
  }
  return (
    culprits
      .flatMap((culprit) => (typeof culprit?.fullName === "string" ? [culprit.fullName] : []))
      .join(", ") || "Unknown"
  );
}

export function truncateConsoleText(
  text: string,
  maxChars: number
): { text: string; truncated: boolean } {
  if (text.length <= maxChars) {
    return { text, truncated: false };
  }
  const start = textTailStart(text, maxChars);
  return {
    text: text.slice(start),
    truncated: true
  };
}

export { formatError } from "../../formatters/ErrorFormatters";
