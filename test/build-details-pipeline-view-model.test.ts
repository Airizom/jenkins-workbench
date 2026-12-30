import { expect, test } from "vitest";
import { buildPipelineStagesViewModel } from "../src/panels/buildDetails/BuildDetailsPipelineViewModel";

test("stage logs preserve nested branch order without rereading nested steps", () => {
  let reads = 0;
  const nested = {
    key: "nested",
    name: "Nested",
    nodeId: "3",
    get steps() {
      reads++;
      return [{ key: "run", name: "Run", nodeId: "4", descendantNodeIds: ["6", "5", "6"] }];
    },
    parallelBranches: []
  };
  const [stage] = buildPipelineStagesViewModel({
    stages: [
      {
        key: "root",
        name: "Root",
        steps: [{ key: "setup", name: "Setup", nodeId: "1" }],
        parallelBranches: [
          { key: "group", name: "Group", steps: [], parallelBranches: [nested] },
          { key: "last", name: "Last", nodeId: "7", steps: [], parallelBranches: [] }
        ]
      }
    ]
  });

  expect(stage.logTarget?.childNodeIds).toEqual(["1", "3", "4", "6", "5", "6", "7"]);
  expect(reads).toBe(1);
});
