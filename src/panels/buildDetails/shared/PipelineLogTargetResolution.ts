import {
  type BuildRunExpectation,
  isBuildQueueId,
  isBuildTimestamp
} from "../../../shared/build/BuildCompletionEvidence";
import type { PipelineLogTargetViewModel, PipelineStageViewModel } from "./BuildDetailsContracts";

/** Numbered endpoints can be reused. Require positive evidence before using a local node ID. */
export function pipelineLogRun(
  run: BuildRunExpectation,
  retained?: BuildRunExpectation
): BuildRunExpectation | undefined {
  const { buildNumber, completion } = run;
  if (!isBuildQueueId(run.queueId) && !isBuildTimestamp(run.timestamp)) return undefined;
  // Retry can carry stronger evidence than the original serialized link.
  const same = retained?.buildNumber === buildNumber ? retained : undefined;
  const queueId = run.queueId ?? same?.queueId;
  const timestamp = run.timestamp ?? same?.timestamp;
  return {
    buildNumber,
    completion,
    ...(isBuildTimestamp(timestamp) && { timestamp }),
    ...(isBuildQueueId(queueId) && { queueId, requireQueueId: true }),
    ...(!isBuildQueueId(run.queueId) && { requireTimestamp: true })
  };
}

export function isLinkedPipelineTarget(target?: PipelineLogTargetViewModel): boolean {
  if (!target?.nodeId) return false;
  const suffix = `::${target.kind}::${target.nodeId}`;
  return target.key === `deeplink${suffix}` || target.key === `unnamed${suffix}`;
}

/** Resolve against one verified build. Only its current tree can supply log node IDs. */
export function resolvePipelineLogTarget(
  stages: PipelineStageViewModel[],
  requested: PipelineLogTargetViewModel,
  aggregateIds?: readonly string[]
): PipelineLogTargetViewModel | undefined {
  const linked = isLinkedPipelineTarget(requested);
  const matches: PipelineLogTargetViewModel[] = [];
  const known = new Set<string>();
  const duplicates = new Set<string>();
  function record(id: string) {
    if (known.has(id)) duplicates.add(id);
    known.add(id);
  }
  function consider(target?: PipelineLogTargetViewModel) {
    if (!target) return;
    if (target.nodeId) record(target.nodeId);
    if (target.nodeId !== requested.nodeId) return;
    // A local tree key cannot disambiguate duplicate IDs at the Jenkins
    // log endpoint. Only ID-less aggregate targets rely on their key alone.
    if (requested.nodeId || (target.kind === requested.kind && target.key === requested.key))
      matches.push(target);
  }
  function visit(stage: PipelineStageViewModel) {
    consider(stage.logTarget);
    for (const step of stage.stepsAll) {
      consider(step.logTarget);
      step.descendantNodeIds?.forEach(record);
    }
    stage.parallelBranches.forEach(visit);
  }
  stages.forEach(visit);
  const [match] = matches;
  if (
    matches.length !== 1 ||
    (match.nodeId && duplicates.has(match.nodeId)) ||
    match.kind !== requested.kind ||
    (!linked && match.key !== requested.key)
  )
    return undefined;
  // A shared link can omit the display name, in which case the launcher uses a placeholder.
  if (requested.name !== match.name && !(linked && requested.key.startsWith("unnamed::")))
    return undefined;
  // The stage log aggregates descendants. Fresh node details may add
  // steps, but cannot claim an endpoint already owned outside this stage.
  if (match.childNodeIds?.some((id) => duplicates.has(id))) return undefined;
  if (aggregateIds) {
    const children = new Set(match.childNodeIds);
    if (aggregateIds.some((id) => known.has(id) && !children.has(id))) return undefined;
  }
  return match;
}
