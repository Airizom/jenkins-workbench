import type { PipelineStageViewModel } from "../../../../shared/BuildDetailsContracts";

// Declarative pipelines can propagate an earlier exception to an unexecuted
// stage in wfapi/describe. Require the complete, empty stage block, not just
// a message that might appear in a step's output or a truncated console tail.
function skippedStageNames(consoleText: string): Set<string> {
  const skipped = new Set<string>();
  const seen = new Set<string>();
  const lines = consoleText.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (lines[i] !== "[Pipeline] stage") continue;
    const name = /^\[Pipeline\] \{ \((.+)\)$/.exec(lines[i + 1] ?? "")?.[1];
    if (!name) continue;
    if (seen.has(name)) {
      skipped.delete(name);
      continue;
    }
    seen.add(name);
    if (lines[i + 2] !== `Stage "${name}" skipped due to earlier failure(s)`) continue;
    const end = lines[i + 3] === "[Pipeline] getContext" ? i + 4 : i + 3;
    if (lines[end] === "[Pipeline] }" && lines[end + 1] === "[Pipeline] // stage") {
      skipped.add(name);
    }
  }
  return skipped;
}

export function reconcileSkippedStages(
  stages: PipelineStageViewModel[],
  consoleText: string
): PipelineStageViewModel[] {
  if (!stages.length || !consoleText.includes("skipped due to earlier failure(s)")) return stages;
  const skipped = skippedStageNames(consoleText);
  if (!skipped.size) return stages;

  // Console names cannot disambiguate duplicate stages or parallel branches.
  const seen = new Set<string>();
  function visit(stage: PipelineStageViewModel) {
    if (seen.has(stage.name)) skipped.delete(stage.name);
    seen.add(stage.name);
    stage.parallelBranches.forEach(visit);
  }
  stages.forEach(visit);
  return stages.map((stage) => {
    if (
      stage.statusClass !== "failure" ||
      !skipped.has(stage.name) ||
      stage.hasSteps ||
      stage.parallelBranches.length
    ) {
      return stage;
    }
    return {
      ...stage,
      statusClass: "neutral",
      statusLabel: "Skipped",
      durationLabel: "—",
      durationMs: 0
    };
  });
}
