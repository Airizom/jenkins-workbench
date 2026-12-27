import * as vscode from "vscode";
import { formatLocaleTimestampWithRelative } from "../formatters/DisplayFormatters";
import { formatDurationMs } from "../formatters/DurationFormatters";
import { resolveLastBuildChangeset } from "../jenkins/changesets/collectBuildChangesets";
import type { JenkinsBuild, JenkinsBuildCause } from "../jenkins/JenkinsClient";
import { resolveCustomBuildDisplayName } from "../shared/build/BuildDisplayName";
import { shouldMaskBuildParameter } from "../shared/build/BuildParameterFilters";
import { formatBuildParameterValueForTooltip } from "../shared/build/BuildParameterFormatting";
import type { ParameterVetoes } from "../shared/build/BuildParameterHistory";
import {
  type InspectionDefinitions,
  type ProtectedBuildParameter,
  protectBuildParameters
} from "../shared/build/BuildParameterProtection";
import { toPlainTextDescription } from "../shared/html";
import { normalizeWhitespace } from "../shared/stringValues";
import { resolveBuildElapsedMs } from "./BuildTiming";

const DEFAULT_MAX_COMMIT_MESSAGE_LENGTH = 120;
const DEFAULT_MAX_PARAMETER_COUNT = 5;
const DEFAULT_MAX_PARAMETER_VALUE_LENGTH = 80;
const DEFAULT_PARAMETER_MASK_VALUE = "[redacted]";
const EMPTY_STRING_LIST: readonly string[] = [];

type BuildAction = NonNullable<NonNullable<JenkinsBuild["actions"]>[number]>;

export interface BuildTooltipOptions {
  includeParameters?: boolean;
  maxCommitMessageLength?: number;
  maxParameterCount?: number;
  maxParameterValueLength?: number;
  parameterAllowList?: readonly string[];
  parameterDenyList?: readonly string[];
  parameterMaskPatterns?: readonly string[];
  parameterMaskValue?: string;
}

function parameterPolicy(options: BuildTooltipOptions) {
  return {
    allowList: options.parameterAllowList ?? EMPTY_STRING_LIST,
    denyList: options.parameterDenyList ?? EMPTY_STRING_LIST,
    maskPatterns: options.parameterMaskPatterns ?? EMPTY_STRING_LIST,
    maskValue: options.parameterMaskValue ?? DEFAULT_PARAMETER_MASK_VALUE
  };
}

function parameterLimit(options: BuildTooltipOptions) {
  const count = options.maxParameterCount ?? DEFAULT_MAX_PARAMETER_COUNT;
  return Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
}

export function needsTooltipDefinitions(
  build: JenkinsBuild,
  options: BuildTooltipOptions,
  protectedNames: ParameterVetoes
) {
  const policy = parameterPolicy(options);
  // Inspect the entire run for duplicate names and type vetoes, even beyond the visible limit.
  const { rows } = protectBuildParameters(build.actions, undefined, policy, protectedNames);
  return rows
    .slice(0, parameterLimit(options))
    .some(
      ({ name }) =>
        !protectedNames.has(name) && !shouldMaskBuildParameter(name, policy.maskPatterns)
    );
}

export function buildBuildTooltip(
  build: JenkinsBuild,
  options: BuildTooltipOptions = {},
  definitions?: InspectionDefinitions,
  protectedNames?: ParameterVetoes
): vscode.MarkdownString {
  const tooltip = new vscode.MarkdownString();
  const maxCommitMessageLength =
    options.maxCommitMessageLength ?? DEFAULT_MAX_COMMIT_MESSAGE_LENGTH;
  let hasSection = false;
  const appendHeader = (label: string): void => {
    if (hasSection) {
      tooltip.appendMarkdown("\n\n");
    }
    tooltip.appendMarkdown(`**${label}:** `);
    hasSection = true;
  };

  // Display names and descriptions are user-controlled (descriptions are often HTML), so
  // they only ever go through appendText, which escapes Markdown, HTML, and links.
  const displayName = resolveCustomBuildDisplayName(build);
  if (displayName) {
    appendHeader("Display name");
    tooltip.appendText(displayName);
  }

  const description = toPlainTextDescription(build.description);
  if (description) {
    appendHeader("Description");
    tooltip.appendText(description);
  }

  if (build.keepLog === true) {
    appendHeader("Retention");
    tooltip.appendText("Kept forever");
  }

  const commit = resolveLastCommit(build, maxCommitMessageLength);
  if (commit) {
    appendHeader("Last commit");
    tooltip.appendText(commit.message);
    if (commit.author) {
      tooltip.appendText(" (");
      tooltip.appendText(commit.author);
      tooltip.appendText(")");
    }
  }

  const cause = resolveCauseSummary(build);
  if (cause) {
    appendHeader("Cause");
    tooltip.appendText(cause);
  }

  if (options.includeParameters) {
    const { rows } = protectBuildParameters(
      build.actions,
      definitions,
      parameterPolicy(options),
      protectedNames
    );
    const parameters = resolveParameterSummary(rows, options);
    if (parameters) {
      appendHeader("Parameters");
      tooltip.appendText(parameters);
    }
  }

  const timing = resolveTimingSummary(build);
  if (timing) {
    appendHeader(timing.label);
    tooltip.appendText(timing.value);
  }

  const estimatedDuration = resolveEstimatedDurationLabel(build);
  if (estimatedDuration) {
    appendHeader("Estimated duration");
    tooltip.appendText(estimatedDuration);
  }

  if (!hasSection) {
    tooltip.appendText(build.url);
  }

  return tooltip;
}

function resolveLastCommit(
  build: JenkinsBuild,
  maxMessageLength: number
): { message: string; author?: string } | undefined {
  const last = resolveLastBuildChangeset(build);
  if (!last) {
    return undefined;
  }

  const message = truncateText(last.message, maxMessageLength);
  return { message, author: last.author };
}

function resolveCauseSummary(build: JenkinsBuild): string | undefined {
  const actions = build.actions;
  if (!actions) {
    return undefined;
  }

  let summaries: string[] | undefined;
  for (const action of actions) {
    if (!isActionWithCauses(action)) {
      continue;
    }
    for (const cause of action.causes) {
      const summary = formatCauseSummary(cause);
      if (summary) {
        summaries ??= [];
        summaries.push(summary);
      }
    }
  }

  return summaries ? summaries.join(" | ") : undefined;
}

function formatCauseSummary(cause: JenkinsBuildCause): string | undefined {
  const description = normalizeWhitespace(cause.shortDescription ?? "");
  const user = normalizeWhitespace(cause.userName ?? cause.userId ?? "");
  if (description) {
    return user && !includesCaseInsensitive(description, user)
      ? `${description} (${user})`
      : description;
  }
  return user ? `Triggered by ${user}` : undefined;
}

function resolveParameterSummary(rows: ProtectedBuildParameter[], options: BuildTooltipOptions) {
  const maxLength = options.maxParameterValueLength ?? DEFAULT_MAX_PARAMETER_VALUE_LENGTH;
  const visible = rows.slice(0, parameterLimit(options)).map((row) => {
    const value =
      row.status === "visible"
        ? formatBuildParameterValueForTooltip(row.value)
        : row.status === "masked"
          ? row.replacement
          : "Unavailable";
    return `${row.name}=${truncateText(value, maxLength)}`;
  });
  const remaining = rows.length - visible.length;
  const base = visible.join(", ");
  if (!remaining) return base;
  return base ? `${base} +${remaining} more` : `+${remaining} more`;
}

function resolveEstimatedDurationLabel(build: JenkinsBuild): string | undefined {
  if (!Number.isFinite(build.estimatedDuration)) {
    return undefined;
  }

  const estimatedLabel = formatDurationMs(build.estimatedDuration as number);
  if (!build.building) {
    return estimatedLabel;
  }
  const elapsed = resolveBuildElapsedMs(build);
  if (elapsed === undefined) {
    return estimatedLabel;
  }

  const elapsedLabel = formatDurationMs(elapsed);
  return `Elapsed ${elapsedLabel} | Estimated ${estimatedLabel}`;
}

function resolveTimingSummary(build: JenkinsBuild): { label: string; value: string } | undefined {
  if (!Number.isFinite(build.timestamp)) {
    return undefined;
  }
  const timestamp = build.timestamp as number;

  if (build.building) {
    const startLabel = formatLocaleTimestampWithRelative(timestamp, true);
    return { label: "Started", value: startLabel };
  }

  const completedAt = Number.isFinite(build.duration)
    ? timestamp + (build.duration as number)
    : timestamp;
  const completedLabel = formatLocaleTimestampWithRelative(completedAt, true);
  return { label: "Completed", value: completedLabel };
}

function isActionWithCauses(action: BuildAction | null): action is { causes: JenkinsBuildCause[] } {
  if (!action) {
    return false;
  }
  const record = action as { causes?: unknown };
  return Array.isArray(record.causes);
}

function includesCaseInsensitive(source: string, needle: string): boolean {
  return source.includes(needle) || source.toLowerCase().includes(needle.toLowerCase());
}

function truncateText(value: string, maxChars: number): string {
  if (maxChars <= 0 || value.length <= maxChars) {
    return value;
  }
  const clipped = value.slice(0, Math.max(0, maxChars - 3));
  return `${clipped}...`;
}
