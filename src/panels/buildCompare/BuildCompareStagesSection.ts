import { normalizePipelineStatus } from "../../formatters/BuildStatusFormatters";
import { formatNumber } from "../../formatters/DisplayFormatters";
import { formatDurationMs } from "../../formatters/DurationFormatters";
import { toPipelineRun } from "../../jenkins/pipeline/JenkinsPipelineAdapter";
import {
  isSignificantStageDelta,
  pipelineStageEntries
} from "../../jenkins/pipeline/PipelineStageComparison";
import type { PipelineRun } from "../../jenkins/pipeline/PipelineTypes";
import type { JenkinsWorkflowRun } from "../../jenkins/types";
import { forEachKeyedDiff } from "./BuildCompareDiff";
import type { BuildCompareOptionalResult } from "./BuildCompareLoadState";
import { evaluateStandardCompareSection } from "./BuildCompareSectionShared";
import type {
  BuildCompareStageDeltaDirection,
  BuildCompareStageDiffItem,
  BuildCompareStagesSectionViewModel
} from "./shared/BuildCompareContracts";

interface StageEntry {
  ambiguous: boolean;
  namePathKey: string;
  path: string;
  statusLabel: string;
  statusClass: string;
  durationLabel?: string;
  durationMs?: number;
}

export function buildStagesSection(
  baselineWorkflowRun: BuildCompareOptionalResult<JenkinsWorkflowRun>,
  targetWorkflowRun: BuildCompareOptionalResult<JenkinsWorkflowRun>
): BuildCompareStagesSectionViewModel {
  return evaluateStandardCompareSection(baselineWorkflowRun, targetWorkflowRun, {
    dataLabel: "Pipeline data",
    errorSummaryLabel: "Pipeline timing unavailable",
    unavailableSummaryLabel: "Pipeline timing unavailable",
    bothUnavailableDetail: "Neither build has pipeline stage data.",
    partialUnavailableDetail: "Both builds need pipeline stage data to compare stage timing.",
    emptyFields: { items: [] },
    onAvailable: (baselineValue, targetValue) =>
      buildAvailableStagesSection(baselineValue, targetValue)
  });
}

function buildAvailableStagesSection(
  baselineValue: JenkinsWorkflowRun,
  targetValue: JenkinsWorkflowRun
): BuildCompareStagesSectionViewModel {
  // A descendant may move from occurrence two to one when duplicate
  // ancestors disappear. Its name path remains ambiguous across this pair.
  const ambiguousPaths = new Set<string>();
  const baselineStages = buildStageMap(toPipelineRun(baselineValue), ambiguousPaths);
  const targetStages = buildStageMap(toPipelineRun(targetValue), ambiguousPaths);
  const items: BuildCompareStageDiffItem[] = [];

  forEachKeyedDiff(baselineStages, targetStages, {
    onAdded: (stageKey, target) => {
      items.push({
        key: stageKey,
        name: target.path,
        changeType: "added",
        ambiguous: ambiguousPaths.has(target.namePathKey),
        targetStatusLabel: target.statusLabel,
        targetStatusClass: target.statusClass,
        targetDurationLabel: target.durationLabel
      });
    },
    onRemoved: (stageKey, baseline) => {
      items.push({
        key: stageKey,
        name: baseline.path,
        changeType: "removed",
        ambiguous: ambiguousPaths.has(baseline.namePathKey),
        baselineStatusLabel: baseline.statusLabel,
        baselineStatusClass: baseline.statusClass,
        baselineDurationLabel: baseline.durationLabel
      });
    },
    onBoth: (stageKey, baseline, target) => {
      const delta = formatDurationDelta(baseline.durationMs, target.durationMs);
      items.push({
        key: stageKey,
        name: baseline.path,
        changeType: "matched",
        ambiguous: baseline.ambiguous || target.ambiguous,
        baselineStatusLabel: baseline.statusLabel,
        baselineStatusClass: baseline.statusClass,
        targetStatusLabel: target.statusLabel,
        targetStatusClass: target.statusClass,
        baselineDurationLabel: baseline.durationLabel,
        targetDurationLabel: target.durationLabel,
        deltaLabel: delta?.label,
        deltaDirection: delta?.direction,
        deltaSignificant: delta?.significant
      });
    }
  });

  return {
    status: items.length > 0 ? "available" : "empty",
    summaryLabel: items.length > 0 ? formatStagesSummary(items) : "No comparable pipeline stages",
    items
  };
}

function formatStagesSummary(items: BuildCompareStageDiffItem[]): string {
  const ambiguous = items.filter((item) => item.ambiguous).length;
  const compared = items.length - ambiguous;
  const parts = [`${formatNumber(compared)} stage path${compared === 1 ? "" : "s"} compared`];
  if (ambiguous) parts.push(`${formatNumber(ambiguous)} ambiguous`);
  const slowerCount = countSignificantDeltas(items, "slower");
  const fasterCount = countSignificantDeltas(items, "faster");
  if (slowerCount > 0) {
    parts.push(`${formatNumber(slowerCount)} slower`);
  }
  if (fasterCount > 0) {
    parts.push(`${formatNumber(fasterCount)} faster`);
  }
  return parts.join(" · ");
}

function countSignificantDeltas(
  items: BuildCompareStageDiffItem[],
  direction: BuildCompareStageDeltaDirection
): number {
  return items.filter((item) => item.deltaSignificant && item.deltaDirection === direction).length;
}

function buildStageMap(
  run: PipelineRun | undefined,
  ambiguousPaths: Set<string>
): Map<string, StageEntry> {
  const result = new Map<string, StageEntry>();
  for (const { key, path, stage, ambiguous, namePathKey } of pipelineStageEntries(run)) {
    if (ambiguous) ambiguousPaths.add(namePathKey);
    const status = normalizePipelineStatus(stage.status);
    result.set(key, {
      path,
      namePathKey,
      ambiguous,
      statusLabel: status.label,
      statusClass: status.className,
      durationLabel: formatDurationMs(stage.durationMillis),
      durationMs: ambiguous ? undefined : stage.durationMillis
    });
  }
  return result;
}

function formatDurationDelta(
  baselineDuration?: number,
  targetDuration?: number
):
  | { label: string; direction?: BuildCompareStageDeltaDirection; significant?: boolean }
  | undefined {
  if (
    typeof baselineDuration !== "number" ||
    !Number.isFinite(baselineDuration) ||
    typeof targetDuration !== "number" ||
    !Number.isFinite(targetDuration)
  ) {
    return undefined;
  }
  const delta = targetDuration - baselineDuration;
  if (delta === 0) {
    return { label: "No change" };
  }
  const prefix = delta > 0 ? "+" : "-";
  return {
    label: `${prefix}${formatDurationMs(Math.abs(delta))}`,
    direction: delta > 0 ? "slower" : "faster",
    significant: isSignificantStageDelta(baselineDuration, delta)
  };
}
