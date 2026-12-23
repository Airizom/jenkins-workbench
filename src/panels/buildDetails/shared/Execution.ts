import { isPlainRecord } from "../../../shared/runtimeGuards";

export interface BuildTiming {
  running: boolean;
  scheduled?: number;
  queued?: number;
  queueDuration?: number;
  started?: number;
  completed?: number;
  duration?: number;
  estimate?: number;
}

export interface Allocation {
  name: string;
  stages: string[];
  controller: boolean;
  targetId?: string;
  offline?: boolean;
  labels?: string[];
  executors?: (number | null)[];
  oneOffExecutors?: (number | null)[];
}

export interface ExecutionModel {
  timing: BuildTiming;
  queue: "available" | "unavailable" | "idle";
  inventory: "loaded" | "unavailable" | "idle";
  workspace?: string;
  canBrowseWorkspace: boolean;
  assignedLabels: string[];
  executor?: number;
  allocations: Allocation[];
  partial: boolean;
  page?: number;
  pages?: number;
}

export type ExecutionRequest =
  | { kind: "load" | "inventory" | "queue" | "capacity" | "workspace" }
  | { kind: "page"; page: number }
  | { kind: "node" | "jenkins"; targetId: string };

function validPage(value: Record<string, unknown>) {
  return (
    Object.keys(value).length === 2 &&
    typeof value.page === "number" &&
    Number.isSafeInteger(value.page) &&
    value.page >= 0 &&
    value.page <= 1_000_000
  );
}

export function isExecutionRequest(value: unknown): value is ExecutionRequest {
  if (!isPlainRecord(value)) return false;
  switch (value.kind) {
    case "page":
      return validPage(value);
    case "load":
    case "inventory":
    case "queue":
    case "capacity":
    case "workspace":
      return Object.keys(value).length === 1;
    case "node":
    case "jenkins":
      return (
        Object.keys(value).length === 2 &&
        typeof value.targetId === "string" &&
        /^[a-f0-9-]{36}$/.test(value.targetId)
      );
    default:
      return false;
  }
}

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((s) => typeof s === "string");
}

function executorNumber(value: unknown) {
  return value === null || (typeof value === "number" && value >= 0 && Number.isSafeInteger(value));
}

function isAllocation(value: unknown): value is Allocation {
  return (
    isPlainRecord(value) &&
    typeof value.name === "string" &&
    strings(value.stages) &&
    typeof value.controller === "boolean" &&
    (value.targetId === undefined || typeof value.targetId === "string") &&
    (value.offline === undefined || typeof value.offline === "boolean") &&
    (value.labels === undefined || strings(value.labels)) &&
    (value.oneOffExecutors === undefined ||
      (Array.isArray(value.oneOffExecutors) && value.oneOffExecutors.every(executorNumber))) &&
    (value.executors === undefined ||
      (Array.isArray(value.executors) && value.executors.every(executorNumber)))
  );
}

function validSources(value: Record<string, unknown>) {
  return (
    (value.queue === "idle" || value.queue === "available" || value.queue === "unavailable") &&
    (value.inventory === "idle" ||
      value.inventory === "loaded" ||
      value.inventory === "unavailable")
  );
}

export function isExecutionModel(value: unknown): value is ExecutionModel {
  if (!isPlainRecord(value) || !isPlainRecord(value.timing)) return false;
  const timing = value.timing;
  return (
    typeof timing.running === "boolean" &&
    ["scheduled", "queued", "queueDuration", "started", "completed", "duration", "estimate"].every(
      (key) => timing[key] === undefined || Number.isSafeInteger(timing[key])
    ) &&
    validSources(value) &&
    typeof value.canBrowseWorkspace === "boolean" &&
    (value.page === undefined ||
      (Number.isSafeInteger(value.page) && Number.isSafeInteger(value.pages))) &&
    typeof value.partial === "boolean" &&
    (value.executor === undefined || Number.isSafeInteger(value.executor)) &&
    (value.workspace === undefined || typeof value.workspace === "string") &&
    strings(value.assignedLabels) &&
    Array.isArray(value.allocations) &&
    value.allocations.every(isAllocation)
  );
}

export function elapsedTimes(timing: BuildTiming, now: number) {
  const { running, scheduled, started, completed, estimate } = timing;
  const end = running ? now : completed;
  const duration = running && started && now >= started ? now - started : timing.duration;
  const total = scheduled && end && end >= scheduled ? end - scheduled : undefined;
  const difference = duration !== undefined && estimate ? duration - estimate : undefined;
  return { duration, total, difference };
}
