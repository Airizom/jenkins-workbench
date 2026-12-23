import { pickFiniteNumber } from "../../shared/numbers";
import type { JenkinsWorkflowRun, JenkinsWorkflowStage, JenkinsWorkflowStep } from "../types";
import type { PipelineRun, PipelineStage, PipelineStep } from "./PipelineTypes";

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
  const stages = pickFirstNonEmptyArray(workflowRun.stages);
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
    stages: stages.map((stage, index) => mapStage(stage, index))
  };
}

function mapStage(stage: JenkinsWorkflowStage, index: number, parentKey?: string): PipelineStage {
  const key = buildStageKey(stage.id ?? stage.name ?? "stage", index, parentKey);
  const steps = getStageSteps(stage);
  const branches = getStageBranches(stage);
  return {
    key,
    nodeId: normalizeText(stage.id),
    ...timing(stage),
    execNode: normalizeText(stage.execNode),
    name: typeof stage.name === "string" ? stage.name : "Stage",
    status: normalizeText(stage.status),
    durationMillis: pickFiniteNumber(stage.durationMillis, stage.execDurationMillis),
    steps: steps.map((step, stepIndex) => mapStep(step, stepIndex, key)),
    parallelBranches: branches.map((branch, branchIndex) => mapStage(branch, branchIndex, key))
  };
}

function mapStep(step: JenkinsWorkflowStep, index: number, parentKey: string): PipelineStep {
  const key = buildStageKey(step.id ?? step.name ?? "step", index, parentKey);
  return {
    key,
    nodeId: normalizeText(step.id),
    ...timing(step),
    execNode: normalizeText(step.execNode),
    name: typeof step.name === "string" ? step.name : "Step",
    status: normalizeText(step.status),
    durationMillis: pickFiniteNumber(step.durationMillis, step.execDurationMillis)
  };
}

function normalizeText(value?: string): string | undefined {
  const trimmed = typeof value === "string" ? value.trim() : undefined;
  return trimmed ? trimmed : undefined;
}

function getStageSteps(stage: JenkinsWorkflowStage): JenkinsWorkflowStep[] {
  return pickFirstNonEmptyArray(stage.stageFlowNodes, stage.steps);
}

function getStageBranches(stage: JenkinsWorkflowStage): JenkinsWorkflowStage[] {
  return pickFirstNonEmptyArray(stage.parallelStages, stage.branches, stage.children);
}

function pickFirstNonEmptyArray<T>(...candidates: Array<T[] | undefined>): T[] {
  for (const candidate of candidates) {
    if (Array.isArray(candidate) && candidate.length > 0) {
      return candidate.filter((node) => node && typeof node === "object");
    }
  }
  return [];
}

function buildStageKey(base: string, index: number, parentKey?: string): string {
  const sanitized = normalizeText(base) ?? "stage";
  const suffix = `${sanitized}-${index}`;
  return parentKey ? `${parentKey}::${suffix}` : `stage::${suffix}`;
}
