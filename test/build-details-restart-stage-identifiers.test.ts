import assert from "node:assert/strict";
import { describe, it } from "vitest";
import type { PipelineRun } from "../src/jenkins/pipeline/PipelineTypes";
import { BuildDetailsPanelState } from "../src/panels/buildDetails/BuildDetailsPanelState";
import { buildPipelineStagesViewModel } from "../src/panels/buildDetails/BuildDetailsPipelineViewModel";

describe("build details restart stage identifiers", () => {
  it("preserves distinct nonblank identifiers in panel state", () => {
    const state = new BuildDetailsPanelState();

    state.setPipelineRestartInfo(true, ["Build", " Build ", "Build", "   "], "supported");

    assert.deepEqual(state.pipelineRestartableStages, ["Build", " Build "]);
  });

  it("never restarts a placeholder with the name of a real stage", async () => {
    const { toPipelineRun } = await import("../src/jenkins/pipeline/JenkinsPipelineAdapter");
    const stages = buildPipelineStagesViewModel(
      toPipelineRun({
        stages: [
          { id: "1", name: "   " },
          { id: "2", name: "Stage" }
        ]
      }),
      {
        details: {
          number: 1,
          url: "https://jenkins.example/job/example/1/",
          building: false,
          result: "FAILURE"
        },
        restartEnabled: true,
        restartableStages: ["Stage"]
      }
    );
    assert.deepEqual(
      stages.map((s) => s.canRestartFromStage),
      [false, true]
    );
    assert.equal(stages[0].logTarget?.nodeId, "1");
  });

  it("matches restartable pipeline stages by their exact identifier", () => {
    const pipelineRun: PipelineRun = {
      stages: [createStage("Build", "build"), createStage(" Build ", "spaced-build")]
    };

    const stages = buildPipelineStagesViewModel(pipelineRun, {
      details: {
        number: 15,
        url: "https://jenkins.example.com/job/demo/15/",
        building: false,
        result: "FAILURE"
      },
      restartEnabled: true,
      restartableStages: [" Build "]
    });

    assert.equal(stages[0]?.canRestartFromStage, false);
    assert.equal(stages[1]?.canRestartFromStage, true);
    assert.equal(stages[1]?.name, " Build ");
  });

  it("marks only stages from the state's normalized list as restartable", () => {
    const state = new BuildDetailsPanelState();
    state.setPipelineRestartInfo(true, ["Deploy", "", "   ", "Deploy"], "supported");
    const pipelineRun: PipelineRun = {
      stages: [
        createStage("Deploy", "deploy"),
        createStage("   ", "blank"),
        createStage("", "empty")
      ]
    };

    const stages = buildPipelineStagesViewModel(pipelineRun, {
      details: {
        number: 16,
        url: "https://jenkins.example.com/job/demo/16/",
        building: false,
        result: "FAILURE"
      },
      restartEnabled: state.pipelineRestartEnabled,
      restartableStages: state.pipelineRestartableStages
    });

    assert.deepEqual(state.pipelineRestartableStages, ["Deploy"]);
    assert.deepEqual(
      stages.map((stage) => stage.canRestartFromStage),
      [true, false, false]
    );
  });
});

function createStage(name: string, key: string): PipelineRun["stages"][number] {
  return {
    key,
    name,
    steps: [],
    parallelBranches: []
  };
}
