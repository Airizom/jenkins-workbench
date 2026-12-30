import assert from "node:assert/strict";
import { describe, it } from "vitest";
import {
  toPipelineRun,
  workflowChildNodeIds
} from "../src/jenkins/pipeline/JenkinsPipelineAdapter";
import type { JenkinsWorkflowRun } from "../src/jenkins/types";

function buildWorkflowRun(stepDuration: {
  durationMillis?: number;
  execDurationMillis?: number;
}): JenkinsWorkflowRun {
  return {
    stages: [
      {
        id: "1",
        name: "Build",
        stageFlowNodes: [
          {
            id: "2",
            name: "Shell",
            ...stepDuration
          }
        ]
      }
    ]
  };
}

describe("JenkinsPipelineAdapter", () => {
  it("uses the same branch precedence for mapped stages and descendant IDs", () => {
    const stage = {
      parallelStages: [null as never, { id: "1" }],
      branches: [{ id: "2" }],
      children: [{ id: "3" }]
    };
    const run = toPipelineRun({ stages: [stage] });
    assert.equal(run?.incomplete, true);
    assert.deepEqual(
      run?.stages[0].parallelBranches.map((branch) => branch.nodeId),
      ["1"]
    );
    assert.deepEqual(workflowChildNodeIds(stage), ["1"]);
  });

  it("preserves timing-only runs and distinct parallel branch and step timings", () => {
    const times = {
      startTimeMillis: 10,
      pauseDurationMillis: 3,
      execDurationMillis: 8,
      durationMillis: 11
    };
    const run = toPipelineRun({ endTimeMillis: 50, durationMillis: 40, pauseDurationMillis: 10 });
    assert.equal(run?.endTimeMillis, 50);
    assert.equal(run?.pauseDurationMillis, 10);
    const branch = toPipelineRun({ stages: [{ branches: [{ ...times, steps: [times] }] }] })
      ?.stages[0].parallelBranches[0];
    for (const node of [branch, branch?.steps[0]]) {
      assert.equal(node?.pauseDurationMillis, 3);
      assert.equal(node?.execDurationMillis, 8);
      assert.equal(node?.durationMillis, 11);
      assert.equal(node?.startTimeMillis, 10);
    }
  });
  it("omits invalid step durations", () => {
    const run = toPipelineRun(buildWorkflowRun({ durationMillis: Number.NaN }));

    assert.equal(run?.stages[0]?.steps[0]?.durationMillis, undefined);
  });

  it("falls back to step execDurationMillis when durationMillis is invalid", () => {
    const run = toPipelineRun(
      buildWorkflowRun({ durationMillis: Number.POSITIVE_INFINITY, execDurationMillis: 1250 })
    );

    assert.equal(run?.stages[0]?.steps[0]?.durationMillis, 1250);
  });

  it("uses populated fallback steps when stageFlowNodes is empty", () => {
    const run = toPipelineRun({
      stages: [
        {
          id: "1",
          name: "Build",
          stageFlowNodes: [],
          steps: [{ id: "2", name: "Shell" }]
        }
      ]
    });

    const stepNames = run?.stages[0]?.steps.map((step) => step.name);
    assert.deepEqual(stepNames, ["Shell"]);
  });

  it("uses populated fallback branches when earlier aliases are empty", () => {
    const run = toPipelineRun({
      stages: [
        {
          id: "1",
          name: "Parallel",
          parallelStages: [],
          branches: [],
          children: [{ id: "3", name: "Linux" }]
        }
      ]
    });

    const branchNames = run?.stages[0]?.parallelBranches.map((branch) => branch.name);
    assert.deepEqual(branchNames, ["Linux"]);
  });
});
