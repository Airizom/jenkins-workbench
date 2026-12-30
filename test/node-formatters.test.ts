import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { buildBaseNodeExecutorSummaries } from "../src/jenkins/NodeExecutorFormatters";
import { resolveBusyExecutors } from "../src/jenkins/NodeFormatters";

describe("resolveBusyExecutors", () => {
  it("matches busy summaries unless Jenkins reports a count", () => {
    const executors = [
      { currentExecutable: { number: 1 }, idle: true },
      { currentExecutable: null, currentWorkUnit: { number: 2 } },
      { idle: false },
      { idle: true },
      {}
    ];
    const summaries = buildBaseNodeExecutorSummaries(executors, "Executor");
    assert.deepEqual(
      summaries.map((summary) => summary.isIdle),
      [false, false, false, true, true]
    );
    const busy = summaries.filter((summary) => !summary.isIdle).length;
    assert.equal(resolveBusyExecutors({ executors }, executors.length), busy);
    assert.equal(resolveBusyExecutors({ executors, busyExecutors: 0 }, executors.length), 0);
  });

  it("preserves the reported busy count for offline nodes", () => {
    assert.equal(resolveBusyExecutors({ offline: true, busyExecutors: 1 }, 2), 1);
  });

  it("counts running executables on offline nodes without a reported busy count", () => {
    assert.equal(
      resolveBusyExecutors(
        {
          offline: true,
          executors: [{ currentExecutable: { number: 1 } }, { idle: true, currentExecutable: null }]
        },
        2
      ),
      1
    );
  });
});
