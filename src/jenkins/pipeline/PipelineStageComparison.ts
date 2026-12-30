import type { PipelineRun, PipelineStage } from "./PipelineTypes";

interface StageEntry {
  key: string;
  path: string;
  displayPath: string;
  namePathKey: string;
  ambiguous: boolean;
  stage: PipelineStage;
}

/** Node IDs and adapter keys are local to one run. Keep sibling occurrences
 * in the structural key, even for ancestors, and separators in labels only. */
export function pipelineStageEntries(run?: PipelineRun): StageEntry[] {
  const entries: StageEntry[] = [];
  function visit(
    stages: PipelineStage[],
    parent: [string, number][],
    labels: string[],
    ambiguousParent: boolean
  ): void {
    const counts = new Map<string, number>();
    const seen = new Map<string, number>();
    const names = stages.map((stage) => (stage.name.trim() ? stage.name : "Stage"));
    for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
    stages.forEach((stage, index) => {
      const name = names[index];
      const occurrence = (seen.get(name) ?? 0) + 1;
      seen.set(name, occurrence);
      const duplicate = counts.get(name) !== 1;
      // An occurrence disambiguates navigation within this build, but cannot
      // prove which same-name sibling ran first across separate executions.
      const ambiguous = ambiguousParent || duplicate || !!stage.missingName;
      const path: [string, number][] = [...parent, [name, occurrence]];
      const namePath = path.map(([segment]) => segment);
      const label =
        name !== name.trim() || / \/ | \[\d+\]$|^"/.test(name) ? JSON.stringify(name) : name;
      const next = [...labels, duplicate ? `${label} [${occurrence}]` : label];
      entries.push({
        key: JSON.stringify(path),
        namePathKey: JSON.stringify(namePath),
        path: namePath.join(" / "),
        displayPath: next.join(" / "),
        ambiguous,
        stage
      });
      if (stage.parallelBranches.length) visit(stage.parallelBranches, path, next, ambiguous);
    });
  }
  if (run) visit(run.stages, [], [], false);
  return entries;
}

const STAGE_DELTA_MIN_MS = 15_000;
const STAGE_DELTA_MIN_RATIO = 0.1;

/** Filter ordinary timing noise in both Build Compare and Job History. */
export function isSignificantStageDelta(baselineDuration: number, deltaMs: number): boolean {
  const magnitude = Math.abs(deltaMs);
  return (
    magnitude >= STAGE_DELTA_MIN_MS &&
    (baselineDuration <= 0 || magnitude / baselineDuration >= STAGE_DELTA_MIN_RATIO)
  );
}
