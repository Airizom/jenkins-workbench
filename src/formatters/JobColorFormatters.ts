import type { WatchStatusKind } from "../storage/JenkinsWatchStore";
import { resolveBuildResultLabel } from "./BuildStatusFormatters";

export type JobColorStatus =
  | "success"
  | "failed"
  | "unstable"
  | "aborted"
  | "notBuilt"
  | "disabled"
  | "running"
  | "unknown";

// Job colors that describe a finished build reuse the build-result label and severity.
export const JOB_COLOR_RESULT_TOKEN: Readonly<Partial<Record<JobColorStatus, string>>> = {
  success: "SUCCESS",
  failed: "FAILURE",
  unstable: "UNSTABLE",
  aborted: "ABORTED",
  notBuilt: "NOT_BUILT"
};

const JOB_COLOR_ANIMATION_SUFFIX = "_anime";

function getBaseJobColor(color: string): string {
  const lowerColor = color.toLowerCase();
  return lowerColor.endsWith(JOB_COLOR_ANIMATION_SUFFIX)
    ? lowerColor.slice(0, -JOB_COLOR_ANIMATION_SUFFIX.length)
    : lowerColor;
}

export function isRunningJobColor(color?: string): boolean {
  return Boolean(color?.toLowerCase().endsWith(JOB_COLOR_ANIMATION_SUFFIX));
}

export function isJobColorDisabled(color?: string): boolean {
  if (!color) {
    return false;
  }
  return getBaseJobColor(color) === "disabled";
}

export function resolveJobColorStatus(color?: string): JobColorStatus | undefined {
  if (!color) {
    return undefined;
  }

  const lowerColor = color.toLowerCase();
  if (lowerColor.endsWith(JOB_COLOR_ANIMATION_SUFFIX)) {
    return "running";
  }

  switch (lowerColor) {
    case "blue":
    case "green":
      return "success";
    case "red":
      return "failed";
    case "yellow":
      return "unstable";
    case "aborted":
      return "aborted";
    case "notbuilt":
    case "grey":
    case "gray":
      return "notBuilt";
    case "disabled":
      return "disabled";
    default:
      return "unknown";
  }
}

export function isFailingJobColor(color?: string): boolean {
  if (!color) {
    return false;
  }
  return getBaseJobColor(color) === "red";
}

export function resolveWatchStatusFromJobColor(color?: string): WatchStatusKind {
  switch (resolveJobColorStatus(color)) {
    case "failed":
      return "failure";
    case "success":
      return "success";
    case "unstable":
      return "unstable";
    case "running":
    case "aborted":
    case "disabled":
    case "notBuilt":
      return "other";
    default:
      return "unknown";
  }
}

export function resolveJobColorIconId(status: JobColorStatus): string {
  switch (status) {
    case "success":
      return "check";
    case "failed":
      return "error";
    case "unstable":
      return "warning";
    case "aborted":
    case "disabled":
      return "circle-slash";
    case "notBuilt":
      return "circle-outline";
    default:
      return "symbol-misc";
  }
}

export function formatJobColorStatusLabel(status: JobColorStatus): string {
  const result = JOB_COLOR_RESULT_TOKEN[status];
  if (result) {
    return resolveBuildResultLabel(result);
  }

  switch (status) {
    case "disabled":
      return "Disabled";
    case "running":
      return "Running";
    default:
      return "Unknown";
  }
}
