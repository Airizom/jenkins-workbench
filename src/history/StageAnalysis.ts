import { resolveBuildResultClass } from "../formatters/BuildStatusFormatters";
import { normalizeStatusToken } from "../formatters/StatusTokenUtils";
import { toPipelineRun } from "../jenkins/pipeline/JenkinsPipelineAdapter";
import {
  isSignificantStageDelta,
  pipelineStageEntries
} from "../jenkins/pipeline/PipelineStageComparison";
import type { PipelineStage } from "../jenkins/pipeline/PipelineTypes";
import type { JenkinsWorkflowRun } from "../jenkins/types";

export const STAGE_OUTCOMES = [
  "success",
  "failure",
  "unstable",
  "aborted",
  "skipped",
  "unknown",
  "unavailable",
  "absent",
  "error",
  "loading"
] as const;
export type StageOutcome = (typeof STAGE_OUTCOMES)[number];

interface StageSample {
  status: StageOutcome;
  durationMs?: number;
  startTimeMs?: number;
  pauseMs?: number;
  ambiguous?: boolean;
  incomplete?: boolean;
}

/** Host only. Node IDs are valid exclusively within the originating build. */
export interface StageObservation extends StageSample {
  key: string;
  path: string;
  name: string;
  nodeId?: string;
}

export interface StageWorkflow {
  status: "available" | "partial" | "unavailable" | "error" | "loading";
  stages: StageObservation[];
  message?: string;
}

export interface StageCell extends StageSample {
  canOpen: boolean;
  baselineCount?: number;
  baselineMs?: number;
  deltaMs?: number;
  regression?: boolean;
}

export interface StageColumn {
  key: string;
  path: string;
  cells: StageCell[];
  available: number;
  failed: number;
  unstable: number;
  failureRate?: number;
  durationCount: number;
  medianMs?: number;
  intermittent: boolean;
  regressions: number;
}

function outcome(status?: string): StageOutcome {
  const token = normalizeStatusToken(status);
  if (["SKIPPED", "NOT_BUILT", "NOT_EXECUTED"].includes(token)) return "skipped";
  const result = resolveBuildResultClass(token);
  return result === "neutral" || result === "running" ? "unknown" : result;
}

function timing(value?: number): number | undefined {
  return value !== undefined && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function disableConflictingLogs(
  entries: ReturnType<typeof pipelineStageEntries>,
  stages: StageObservation[],
  duplicateNodes: Set<string>
): void {
  // A stage log also aggregates its descendants. Walk children before
  // parents so a conflicting endpoint disables every affected link.
  if (duplicateNodes.size) {
    const unsafe = new Set<PipelineStage>();
    for (let index = entries.length - 1; index >= 0; index--) {
      const { stage } = entries[index];
      if (
        (stage.nodeId && duplicateNodes.has(stage.nodeId)) ||
        stage.steps.some(
          (step) =>
            (step.nodeId && duplicateNodes.has(step.nodeId)) ||
            step.descendantNodeIds?.some((id) => duplicateNodes.has(id))
        ) ||
        stage.parallelBranches.some((child) => unsafe.has(child))
      ) {
        unsafe.add(stage);
        stages[index].nodeId = undefined;
      }
    }
  }
}

export function normalizeStageWorkflow(run: JenkinsWorkflowRun | undefined): StageWorkflow {
  // A completed workflow can legitimately create no stages. Do not
  // conflate that explicit collection with a missing or malformed one.
  if (
    Array.isArray(run?.stages) &&
    run.stages.length === 0 &&
    typeof run.status === "string" &&
    outcome(run.status) !== "unknown"
  ) {
    return { status: "available", stages: [] };
  }
  const pipeline = toPipelineRun(run);
  if (!pipeline?.stages.length) {
    return {
      status: "unavailable",
      stages: [],
      message: run
        ? "No pipeline stages reported."
        : "Pipeline data unavailable. Check the job type, Pipeline REST API plugin and permissions."
    };
  }
  const incomplete = !!pipeline.status && outcome(pipeline.status) === "unknown";
  let partial = incomplete || !!pipeline.incomplete;
  const nodes = new Set<string>();
  const duplicateNodes = new Set<string>();
  // Stages and steps share Jenkins' execution/node/{id} endpoint.
  function recordNode(id?: string) {
    if (!id) return;
    if (nodes.has(id)) duplicateNodes.add(id);
    nodes.add(id);
  }
  const entries = pipelineStageEntries(pipeline);
  const stages = entries.map(({ key, displayPath, ambiguous, stage }): StageObservation => {
    const status = outcome(stage.status);
    if (stage.missingName || status === "unknown") partial = true;
    recordNode(stage.nodeId);
    for (const step of stage.steps) {
      recordNode(step.nodeId);
      step.descendantNodeIds?.forEach(recordNode);
    }
    return {
      key,
      path: displayPath,
      name: stage.name,
      nodeId: stage.nodeId,
      status,
      durationMs: timing(stage.durationMillis),
      startTimeMs: timing(stage.startTimeMillis),
      pauseMs: timing(stage.pauseDurationMillis),
      ...(ambiguous && { ambiguous }),
      ...(incomplete && { incomplete })
    };
  });
  disableConflictingLogs(entries, stages, duplicateNodes);
  return partial
    ? {
        status: "partial",
        stages,
        message: "Incomplete pipeline data. Missing stages are unavailable."
      }
    : { status: "available", stages };
}

// Preserve the newest order. Place historical-only groups immediately before
// their next known neighbor or after their last known predecessor.
function stageOrder(workflows: StageWorkflow[]): StageObservation[] {
  let order: StageObservation[] = [];
  const known = new Set<string>();
  for (const { stages } of workflows) {
    const before = new Map<string, StageObservation[]>();
    let pending: StageObservation[] = [];
    let previous: string | undefined;
    for (const stage of stages) {
      if (!known.has(stage.key)) {
        pending.push(stage);
        known.add(stage.key);
        continue;
      }
      if (pending.length) {
        before.set(stage.key, pending);
        pending = [];
      }
      previous = stage.key;
    }
    if (!previous) order.push(...pending);
    else if (before.size || pending.length) {
      order = order.flatMap((stage) => [
        ...(before.get(stage.key) ?? []),
        stage,
        ...(stage.key === previous ? pending : [])
      ]);
    }
  }
  return order;
}

function median(sorted: number[]): number | undefined {
  if (!sorted.length) return undefined;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : sorted[middle - 1] / 2 + sorted[middle] / 2;
}

function recordTiming(cell: StageCell, durations: number[]): void {
  const duration = timing(cell.durationMs);
  if (duration === undefined) return;
  cell.baselineCount = durations.length;
  const baseline = durations.length >= 3 ? median(durations) : undefined;
  if (baseline !== undefined) {
    cell.baselineMs = baseline;
    cell.deltaMs = duration - baseline;
    if (cell.deltaMs > 0 && isSignificantStageDelta(baseline, cell.deltaMs)) {
      cell.regression = true;
    }
  }
  durations.push(duration);
  durations.sort((a, b) => a - b);
}

function hasIntermittentFailure(cells: StageCell[]): boolean {
  let previous: StageOutcome | undefined;
  let transitions = 0;
  for (const cell of cells) {
    const status = eligibleStatus(cell);
    if (status !== "success" && status !== "failure") {
      previous = undefined;
      transitions = 0;
      continue;
    }
    if (previous && previous !== status) transitions++;
    if (transitions >= 2) return true;
    previous = status;
  }
  return false;
}

function eligibleStatus(cell: StageCell) {
  return cell.incomplete || cell.ambiguous ? undefined : cell.status;
}

function summarize(key: string, path: string, cells: StageCell[]): StageColumn {
  const durations: number[] = [];
  let available = 0;
  let failed = 0;
  let unstable = 0;
  let regressions = 0;

  // Traverse oldest first so each timing uses only earlier eligible runs.
  for (let i = cells.length - 1; i >= 0; i--) {
    const cell = cells[i];
    const status = eligibleStatus(cell);
    if (status !== "success" && status !== "failure" && status !== "unstable") continue;
    available++;
    if (status === "failure") failed++;
    if (status === "unstable") unstable++;
    recordTiming(cell, durations);
    if (cell.regression) regressions++;
  }
  return {
    key,
    path,
    cells,
    available,
    failed,
    unstable,
    failureRate: available ? failed / available : undefined,
    intermittent: hasIntermittentFailure(cells),
    regressions,
    durationCount: durations.length,
    medianMs: median(durations)
  };
}

/** Inputs and cells share the completed build window's newest-first order. */
export function analyzeStages(workflows: StageWorkflow[]): StageColumn[] {
  const rows = workflows.map(
    ({ stages, status }) =>
      ({
        entries: new Map(stages.map((stage) => [stage.key, stage])),
        missing: status === "available" ? "absent" : status === "partial" ? "unavailable" : status
      }) as const
  );
  return stageOrder(workflows).map(({ key, path }) => {
    const cells = rows.map(({ entries, missing }): StageCell => {
      const observation = entries.get(key);
      if (!observation) return { status: missing, canOpen: false };
      const { key: _key, path: _path, name: _name, nodeId, ...sample } = observation;
      return { ...sample, canOpen: !!nodeId };
    });
    return summarize(key, path, cells);
  });
}
