import type { JenkinsNodeInfo } from "../../../jenkins/JenkinsDataService";
import { isBuiltInNode } from "../../../jenkins/nodeActionCapabilities";
import type { PipelineStage } from "../../../jenkins/pipeline/PipelineTypes";
import { isPipelineRun, type JenkinsNodeExecutable } from "../../../jenkins/types";
import {
  ensureTrailingSlash,
  normalizeJenkinsUrlForComparison,
  parseSavedComparisonUrl
} from "../../../jenkins/urls";
import type { Allocation } from "../shared/Execution";
import type { InspectionContext } from "./InspectionContext";

export function labels(values?: { name?: string }[]) {
  return Array.isArray(values)
    ? [
        ...new Set(
          values.flatMap((entry) =>
            typeof entry?.name === "string" && entry.name.trim() ? [entry.name.slice(0, 128)] : []
          )
        )
      ]
    : [];
}

export function matchesExecutable(ctx: InspectionContext, work?: JenkinsNodeExecutable | null) {
  if (!work || work.number !== ctx.details.number || typeof work.url !== "string") return false;
  const timestamp = ctx.selectedTimestamp ?? ctx.details.timestamp;
  if (timestamp !== undefined && work.timestamp !== undefined && work.timestamp !== timestamp)
    return false;
  if (
    work.queueId !== undefined &&
    ((ctx.details.queueId !== undefined && work.queueId !== ctx.details.queueId) ||
      (ctx.selectedQueueId !== undefined && work.queueId !== ctx.selectedQueueId))
  )
    return false;
  return (
    normalizeJenkinsUrlForComparison(work.url, ctx.environment.url) ===
    normalizeJenkinsUrlForComparison(ctx.buildUrl)
  );
}

function liveExecutors(
  ctx: InspectionContext,
  node: JenkinsNodeInfo,
  kind: "executors" | "oneOffExecutors"
) {
  const list = node[kind];
  if (!ctx.details.building || node.offline || !Array.isArray(list)) return [];
  return list.flatMap((executor) => {
    const number = executor?.number;
    if (
      !executor ||
      executor.idle === true ||
      !matchesExecutable(ctx, executor.currentExecutable ?? executor.currentWorkUnit)
    )
      return [];
    return [
      typeof number === "number" && Number.isSafeInteger(number) && number >= 0 ? number : null
    ];
  });
}

// Validate the inventory URL as a single child of this installation's computer list.
function verifiedNodeUrl(base: string, node: JenkinsNodeInfo, name: string) {
  if (!node.nodeUrl) return;
  const url = parseSavedComparisonUrl(node.nodeUrl);
  const prefix = new URL("computer/", ensureTrailingSlash(base)).href;
  if (!url?.href.startsWith(prefix)) return;
  try {
    const segment = decodeURIComponent(url.href.slice(prefix.length).replace(/\/$/, ""));
    if (!segment || /[/\\%]/.test(segment)) return;
    if (name === "" ? !["(built-in)", "(master)"].includes(segment) : segment !== name) return;
    return url.href;
  } catch {
    return;
  }
}

function indexNodes(
  ctx: InspectionContext,
  inventory: JenkinsNodeInfo[],
  record: (name: string) => void
) {
  const byName = new Map<
    string,
    {
      node: JenkinsNodeInfo;
      executors: (number | null)[];
      oneOffExecutors: (number | null)[];
    } | null
  >();
  for (const node of inventory) {
    if (!node || typeof node.displayName !== "string") continue;
    const name = isBuiltInNode(node) ? "" : (node.name ?? node.displayName);
    if (typeof name !== "string") continue;
    const executors = liveExecutors(ctx, node, "executors");
    const oneOffExecutors = liveExecutors(ctx, node, "oneOffExecutors");
    if (executors.length || oneOffExecutors.length) record(name);
    byName.set(name, byName.has(name) ? null : { node, executors, oneOffExecutors });
  }
  return byName;
}

function recordStages(
  ctx: InspectionContext,
  record: (name: string | undefined, stage: string) => void
) {
  const visit = (stage: PipelineStage, parent?: string) => {
    if (stage.status === "NOT_EXECUTED" || stage.status === "SKIPPED") return;
    const path = parent ? `${parent} › ${stage.name}` : stage.name;
    record(stage.execNode, path);
    for (const step of stage.steps)
      if (step.status !== "NOT_EXECUTED" && step.status !== "SKIPPED") record(step.execNode, path);
    for (const branch of stage.parallelBranches) visit(branch, path);
  };
  for (const stage of ctx.pipeline?.stages ?? []) visit(stage);
}

function collectAssignments(ctx: InspectionContext) {
  const seen = new Map<string, Set<string>>();
  let partial = false;
  const record = (name: string | undefined, stage?: string) => {
    if (typeof name !== "string" || name.length > 256 || (name !== "" && !name.trim())) return;
    const stages = seen.get(name) ?? new Set<string>();
    if (stage) {
      if (stage.length > 200) partial = true;
      stages.add(stage.slice(0, 200));
    }
    seen.set(name, stages);
  };
  if (
    ctx.details.result !== "NOT_BUILT" &&
    ctx.details.result !== "SKIPPED" &&
    !isPipelineRun(ctx.details._class) &&
    !ctx.pipeline
  ) {
    // AbstractBuild exports an empty builtOn for controller execution.
    record(ctx.details.builtOn);
  }
  recordStages(ctx, record);
  return { seen, partial, record };
}

export function buildAllocations(
  ctx: InspectionContext,
  inventory: JenkinsNodeInfo[],
  register: (node: JenkinsNodeInfo) => string,
  requestedPage = 0
) {
  const { seen, partial, record } = collectAssignments(ctx);
  const byName = indexNodes(ctx, inventory, record);
  const allocations: Allocation[] = [];
  const rows = Array.from(seen, ([name, stageNames]) => {
    const match = byName.get(name);
    const stages = [...stageNames];
    const currentLabels = labels(match?.node.assignedLabels);
    const chunks = Math.max(
      1,
      Math.ceil(stages.length / 30),
      Math.ceil(currentLabels.length / 100)
    );
    return { name, match, stages, currentLabels, chunks };
  });
  function allocation({ name, match, stages, currentLabels }: (typeof rows)[number], part: number) {
    const assignment: Allocation = {
      name: name || "Controller",
      controller: name === "",
      stages: stages.slice(part * 30, (part + 1) * 30)
    };
    if (match) {
      const { node, executors } = match;
      const nodeUrl = verifiedNodeUrl(ctx.environment.url, node, name);
      if (nodeUrl) assignment.targetId = register({ ...node, nodeUrl });
      assignment.labels = currentLabels.slice(part * 100, (part + 1) * 100);
      if (typeof node.offline === "boolean") assignment.offline = node.offline;
      assignment.executors = executors;
      if (match.oneOffExecutors.length) assignment.oneOffExecutors = match.oneOffExecutors;
    }
    return assignment;
  }

  const pages = Math.max(1, Math.ceil(rows.reduce((total, row) => total + row.chunks, 0) / 100));
  const page = Math.min(requestedPage, pages - 1);
  let offset = 0;
  for (const row of rows) {
    for (let part = 0; part < row.chunks; part++) {
      if (Math.floor(offset++ / 100) !== page) continue;
      allocations.push(allocation(row, part));
    }
  }
  return { allocations, partial, page, pages };
}
