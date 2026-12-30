import assert from "node:assert/strict";
import { describe, it, vi } from "vitest";
import type { PipelineStageViewModel } from "../src/panels/buildDetails/shared/BuildDetailsContracts";
import {
  buildPipelineGraphModel,
  updateLayoutForModel
} from "../src/panels/buildDetails/webview/components/buildDetails/pipelineGraph/pipelineGraphModel";

function makeStage(
  key: string,
  parallelBranches: PipelineStageViewModel[] = []
): PipelineStageViewModel {
  return {
    key,
    name: key,
    statusLabel: "Success",
    statusClass: "success",
    durationLabel: "1s",
    durationMs: 1000,
    canRestartFromStage: false,
    hasSteps: false,
    stepsFailedOnly: [],
    stepsAll: [],
    parallelBranches,
    canOpenLog: false
  };
}

describe("pipelineGraphModel", () => {
  it("assigns fallback IDs in depth-first order across nested parallel branches", () => {
    const model = buildPipelineGraphModel([
      makeStage("test", [
        makeStage("linux", [{ ...makeStage("unit"), key: "" }]),
        makeStage("mac")
      ]),
      makeStage("")
    ]);

    const ids = ["test", "linux", "stage:unit:2", "mac", "stage:4"];
    assert.deepEqual(model.orderedStageIds, ids);
    assert.deepEqual(
      model.nodes.map((node) => node.id),
      ids
    );
  });

  it("calculates duration normalization bounds once for all nodes", () => {
    const stages = Array.from({ length: 8 }, (_, index) => ({
      ...makeStage(`stage-${index}`),
      durationMs: (index + 1) * 1000
    }));
    const logSpy = vi.spyOn(Math, "log");

    try {
      buildPipelineGraphModel(stages);

      assert.ok(logSpy.mock.calls.length <= stages.length * 2);
    } finally {
      logSpy.mockRestore();
    }
  });

  it("keeps topology distinct when graph geometry is unchanged", () => {
    const sequentialAfterSingleBranch = buildPipelineGraphModel([
      makeStage("a", [makeStage("b")]),
      makeStage("c")
    ]);
    const twoParallelBranches = buildPipelineGraphModel([
      makeStage("a", [makeStage("b"), makeStage("c")])
    ]);

    assert.equal(sequentialAfterSingleBranch.geometryKey, twoParallelBranches.geometryKey);
    assert.notEqual(sequentialAfterSingleBranch.topologyKey, twoParallelBranches.topologyKey);
  });
});

it("reuses unchanged layout nodes and edges on a stage status update", () => {
  const build = makeStage("build");
  const test = makeStage("test");
  const model = buildPipelineGraphModel([build, test]);
  const previous = {
    model,
    width: 500,
    height: 140,
    nodes: model.nodes.map((node, index) => ({ ...node, x: 28 + index * 246, y: 28 })),
    edges: model.edges.map((edge) => ({ ...edge, path: "M 218 70 L 274 70" }))
  };
  const updated = { ...test, statusLabel: "Failed" };
  const next = updateLayoutForModel(previous, buildPipelineGraphModel([build, updated]));

  assert.equal(next.nodes[0], previous.nodes[0]);
  assert.deepEqual(next.nodes[1], { ...previous.nodes[1], stage: updated });
  assert.equal(next.edges, previous.edges);
  assert.equal(next.width, previous.width);
  assert.equal(next.height, previous.height);
});
