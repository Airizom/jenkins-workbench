import { pickFiniteNumber } from "../../shared/numbers";
import type { JenkinsWorkflowRun, JenkinsWorkflowStage, JenkinsWorkflowStep } from "../types";
import type { PipelineRun, PipelineStage, PipelineStep } from "./PipelineTypes";

/** Some controllers omit the ID or supply a legacy non-numeric run ID. */
export function matchesWorkflowNumber(
  run: JenkinsWorkflowRun | undefined,
  number: number
): boolean {
  return !run?.id || !/^\d+$/.test(run.id) || Number(run.id) === number;
}

function timing(node: JenkinsWorkflowRun | JenkinsWorkflowStage | JenkinsWorkflowStep) {
  return {
    startTimeMillis: pickFiniteNumber(node.startTimeMillis),
    endTimeMillis: pickFiniteNumber(node.endTimeMillis),
    pauseDurationMillis: pickFiniteNumber(node.pauseDurationMillis),
    execDurationMillis: pickFiniteNumber(node.execDurationMillis),
    queueDurationMillis: pickFiniteNumber(node.queueDurationMillis)
  };
}
export function toPipelineRun(workflowRun?: JenkinsWorkflowRun): PipelineRun | undefined {
  if (!workflowRun) return;
  let incomplete = false;
  const markIncomplete = () => {
    incomplete = true;
  };
  const stages = pickFirstNonEmptyArray(markIncomplete, workflowRun.stages);
  const times = {
    ...timing(workflowRun),
    durationMillis: pickFiniteNumber(workflowRun.durationMillis)
  };
  if (!stages.length && !Object.values(times).some((value) => value !== undefined && value > 0)) {
    return undefined;
  }
  return {
    status: normalizeText(workflowRun.status),
    ...times,
    stages: stages.map((stage, index) => mapStage(stage, index, markIncomplete)),
    ...(incomplete ? { incomplete: true } : {})
  };
}

function mapStage(
  stage: JenkinsWorkflowStage,
  index: number,
  markIncomplete: () => void,
  parentKey?: string
): PipelineStage {
  const key = buildStageKey(stage.id ?? stage.name ?? "stage", index, parentKey);
  const steps = getStageSteps(stage);
  const branches = getStageBranches(stage, markIncomplete);
  return {
    key,
    nodeId: normalizeText(stage.id),
    ...timing(stage),
    execNode: normalizeText(stage.execNode),
    ...(!normalizeText(stage.name) && { missingName: true }),
    name: normalizeText(stage.name) ? (stage.name as string) : "Stage",
    status: normalizeText(stage.status),
    durationMillis: pickFiniteNumber(stage.durationMillis, stage.execDurationMillis),
    steps: steps.map((step, stepIndex) => mapStep(step, stepIndex, key)),
    parallelBranches: branches.map((branch, branchIndex) =>
      mapStage(branch, branchIndex, markIncomplete, key)
    )
  };
}

function mapStep(step: JenkinsWorkflowStep, index: number, parentKey: string): PipelineStep {
  const key = buildStageKey(step.id ?? step.name ?? "step", index, parentKey);
  const descendantNodeIds = workflowChildNodeIds(step);
  return {
    key,
    ...(descendantNodeIds.length && { descendantNodeIds }),
    nodeId: normalizeText(step.id),
    ...timing(step),
    execNode: normalizeText(step.execNode),
    name: normalizeText(step.name) ? (step.name as string) : "Step",
    status: normalizeText(step.status),
    durationMillis: pickFiniteNumber(step.durationMillis, step.execDurationMillis)
  };
}

function normalizeText(value?: string): string | undefined {
  const trimmed = typeof value === "string" ? value.trim() : undefined;
  return trimmed ? trimmed : undefined;
}

function getStageSteps(stage: JenkinsWorkflowStage): JenkinsWorkflowStep[] {
  return pickFirstNonEmptyArray(undefined, stage.stageFlowNodes, stage.steps);
}

function getStageBranches(
  stage: JenkinsWorkflowStage,
  onMalformed?: () => void
): JenkinsWorkflowStage[] {
  return pickFirstNonEmptyArray(onMalformed, stage.parallelStages, stage.branches, stage.children);
}

function pickFirstNonEmptyArray<T>(
  onMalformed: (() => void) | undefined,
  ...candidates: Array<T[] | undefined>
): T[] {
  for (const candidate of candidates) {
    if (candidate == null) continue;
    if (!Array.isArray(candidate)) {
      onMalformed?.();
      continue;
    }
    if (candidate.length > 0) {
      const entries = candidate.filter(
        (node) => node && typeof node === "object" && !Array.isArray(node)
      );
      if (entries.length !== candidate.length) onMalformed?.();
      return entries;
    }
  }
  return [];
}

function buildStageKey(base: string, index: number, parentKey?: string): string {
  const sanitized = normalizeText(base) ?? "stage";
  const suffix = `${sanitized}-${index}`;
  return parentKey ? `${parentKey}::${suffix}` : `stage::${suffix}`;
}

/** Match stage-log discovery, retaining duplicate claims until ownership is checked. */
export function workflowChildNodeIds(node: JenkinsWorkflowStage): string[] {
  const ids: string[] = [];
  function visit(parent: JenkinsWorkflowStage) {
    const branches = getStageBranches(parent);
    for (const child of [...getStageSteps(parent), ...branches]) {
      const id = normalizeText(child.id);
      if (id) ids.push(id);
      visit(child);
    }
  }
  visit(node);
  return ids;
}
