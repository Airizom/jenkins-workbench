import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { BuildDetailsPanelState } from "../src/panels/buildDetails/BuildDetailsPanelState";
import { buildUpdateMessageFromState } from "../src/panels/buildDetails/BuildDetailsUpdateBuilder";
import { parseBuildDetailsOutgoingMessage } from "../src/panels/buildDetails/shared/BuildDetailsPanelMessages";

const validUpdate = {
  type: "updateDetails",
  displayName: "demo #7",
  description: "Release candidate",
  keptForever: true,
  canDelete: true,
  canManage: true,
  resultLabel: "Success",
  resultClass: "success",
  durationLabel: "1m",
  timestampLabel: "today",
  culpritsLabel: "none",
  pipelineStagesLoading: false,
  testState: {
    summary: {
      totalCount: 0,
      failedCount: 0,
      skippedCount: 0,
      passedCount: 0,
      summaryLabel: "No tests",
      hasAnyResults: false,
      hasDetailedResults: false,
      detailsUnavailable: false,
      logsIncluded: false,
      canLoadLogs: false
    },
    results: { items: [], loading: false }
  },
  coverageState: {
    status: "disabled",
    showTab: false,
    qualityGates: [],
    modifiedFiles: [],
    summaryOnly: false
  },
  insights: {
    changelogItems: [],
    changelogOverflow: 0,
    testSummaryLabel: "No tests",
    hasFailedTests: false,
    artifacts: [],
    artifactsOverflow: 0
  },
  pipelineStages: [
    {
      key: "build",
      name: "Build",
      stepsFailedOnly: [],
      stepsAll: [],
      parallelBranches: []
    }
  ],
  pipelineNodeLog: {
    target: undefined,
    html: undefined,
    text: "",
    truncated: false,
    loading: false,
    polling: undefined,
    error: undefined,
    consoleUrl: undefined
  },
  pendingInputs: []
};

describe("Build Details outgoing messages", () => {
  it("accepts a complete updateDetails message", () => {
    assert.deepEqual(parseBuildDetailsOutgoingMessage(validUpdate), validUpdate);
  });

  it("rejects updateDetails messages missing required fields", () => {
    assert.equal(parseBuildDetailsOutgoingMessage({ type: "updateDetails" }), undefined);
    assert.equal(
      parseBuildDetailsOutgoingMessage({ ...validUpdate, pipelineStages: undefined }),
      undefined
    );
    assert.equal(parseBuildDetailsOutgoingMessage({ ...validUpdate, resultLabel: 1 }), undefined);
  });

  it("validates the build management fields of updateDetails", () => {
    for (const patch of [
      { displayName: undefined },
      { description: 5 },
      { keptForever: "yes" },
      { canDelete: undefined },
      { canManage: 1 }
    ]) {
      assert.equal(parseBuildDetailsOutgoingMessage({ ...validUpdate, ...patch }), undefined);
    }
    const { description: _description, ...withoutDescription } = validUpdate;
    assert.deepEqual(parseBuildDetailsOutgoingMessage(withoutDescription), withoutDescription);
  });

  it("requires a correlated build action completion and a valid menu", () => {
    const msg = { type: "buildActionComplete", loadToken: 1, targetToken: 8, requestId: "id" };
    assert.deepEqual(parseBuildDetailsOutgoingMessage({ ...msg, extra: 1 }), msg);
    assert.equal(parseBuildDetailsOutgoingMessage({ ...msg, requestId: undefined }), undefined);
    assert.equal(
      parseBuildDetailsOutgoingMessage({
        ...validUpdate,
        actionMenu: { targetToken: 1, actions: ["bad"] }
      }),
      undefined
    );
  });

  it("rejects updateDetails messages with malformed nested state", () => {
    for (const patch of [
      { testState: {} },
      { testState: { ...validUpdate.testState, results: { loading: false } } },
      { coverageState: {} },
      { insights: {} },
      { pipelineStages: [{ key: "build", name: "Build" }] },
      {
        pipelineStages: [
          { ...validUpdate.pipelineStages[0], parallelBranches: [{ key: "a", name: "A" }] }
        ]
      }
    ]) {
      assert.equal(parseBuildDetailsOutgoingMessage({ ...validUpdate, ...patch }), undefined);
    }
  });

  it.each([undefined, null, "log", 5])(
    "rejects updateDetails with a non-object pipeline node log (%j)",
    (pipelineNodeLog) => {
      assert.equal(
        parseBuildDetailsOutgoingMessage({ ...validUpdate, pipelineNodeLog }),
        undefined
      );
    }
  );

  it("normalizes the updateDetails pipeline node log", () => {
    const parsed = parseBuildDetailsOutgoingMessage({
      ...validUpdate,
      pipelineNodeLog: { text: 5, loading: "yes" }
    });
    assert.ok(parsed && parsed.type === "updateDetails");
    assert.deepEqual(parsed.pipelineNodeLog, { ...validUpdate.pipelineNodeLog, loading: true });
  });

  it.each(["updateDetails", "setPipelineNodeLog"] as const)(
    "rejects %s messages with a present but invalid target",
    (type) => {
      for (const target of [
        { key: "", kind: "stage", name: "x", nodeId: "1" },
        { key: "build", kind: "stage", name: "Build" },
        "build"
      ]) {
        const log = { target, text: "abc" };
        const message =
          type === "updateDetails" ? { ...validUpdate, pipelineNodeLog: log } : { type, log };
        assert.equal(parseBuildDetailsOutgoingMessage(message), undefined);
      }
    }
  );

  it.each(["updateDetails", "setPipelineNodeLog"] as const)(
    "accepts %s messages with a valid or omitted target",
    (type) => {
      const target = { key: "build", kind: "stage", name: "Build", nodeId: "1" };
      const log = { target, text: "abc" };
      const withTarget = parseBuildDetailsOutgoingMessage(
        type === "updateDetails" ? { ...validUpdate, pipelineNodeLog: log } : { type, log }
      );
      assert.ok(withTarget && withTarget.type === type);
      const parsedLog =
        withTarget.type === "updateDetails" ? withTarget.pipelineNodeLog : withTarget.log;
      assert.deepEqual(parsedLog.target, { ...target, childNodeIds: undefined });
      assert.equal(parsedLog.text, "abc");

      const withoutTarget = parseBuildDetailsOutgoingMessage(
        type === "updateDetails"
          ? { ...validUpdate, pipelineNodeLog: { text: "abc" } }
          : { type, log: { text: "abc" } }
      );
      assert.ok(withoutTarget && withoutTarget.type === type);
      const untargetedLog =
        withoutTarget.type === "updateDetails" ? withoutTarget.pipelineNodeLog : withoutTarget.log;
      assert.equal(untargetedLog.target, undefined);
      assert.equal(untargetedLog.text, "abc");
    }
  );

  it("accepts setErrors with string errors", () => {
    assert.deepEqual(parseBuildDetailsOutgoingMessage({ type: "setErrors", errors: ["boom"] }), {
      type: "setErrors",
      errors: ["boom"]
    });
  });

  it("rejects setErrors with non-string errors", () => {
    assert.equal(parseBuildDetailsOutgoingMessage({ type: "setErrors", errors: [42] }), undefined);
    assert.equal(
      parseBuildDetailsOutgoingMessage({ type: "setErrors", errors: "boom" }),
      undefined
    );
  });

  it("parses pendingInputActionComplete and rejects it without an input id", () => {
    assert.deepEqual(
      parseBuildDetailsOutgoingMessage({ type: "pendingInputActionComplete", inputId: "deploy" }),
      { type: "pendingInputActionComplete", inputId: "deploy" }
    );
    assert.equal(
      parseBuildDetailsOutgoingMessage({ type: "pendingInputActionComplete", inputId: "" }),
      undefined
    );
    assert.equal(
      parseBuildDetailsOutgoingMessage({ type: "pendingInputActionComplete" }),
      undefined
    );
  });

  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])(
    "updates status, stages and tests without a follow action for build %s",
    (number) => {
      const state = new BuildDetailsPanelState();
      const environment = {
        scope: "workspace" as const,
        environmentId: "env",
        url: "https://jenkins.example/"
      };
      const url = `${environment.url}job/demo/${number}/`;
      state.resetForLoad(environment, url, "current");
      state.updateDetails({ number, url, queueId: 12, building: true });
      state.setPipelineRun({
        stages: [{ key: "unit", name: "Unit", steps: [], parallelBranches: [] }]
      });
      state.setTestReport({ totalCount: 5, passCount: 5 });

      const serialized = JSON.stringify(buildUpdateMessageFromState(state));
      const message = JSON.parse(serialized);
      const update = parseBuildDetailsOutgoingMessage(message);
      assert.ok(update?.type === "updateDetails");
      assert.equal(update.resultClass, "running");
      assert.equal(update.pipelineStages[0]?.name, "Unit");
      assert.equal(update.testState.summary.totalCount, 5);
      assert.equal(update.canManage, true);
      assert.equal(update.buildNumber, number === 0 ? 0 : undefined);
      assert.equal(update.queueId, number === 0 ? 12 : undefined);
      assert.equal(state.getRunningFollowTarget(), undefined);
    }
  );

  it("accepts updateDetails messages produced by the host update builder", () => {
    const empty = new BuildDetailsPanelState();
    const populated = new BuildDetailsPanelState();
    populated.updateDetails({
      number: 7,
      url: "https://jenkins.example/job/demo/7/",
      building: false,
      result: "FAILURE"
    } as never);
    populated.setPipelineRun({
      stages: [
        {
          key: "build",
          name: "Build",
          steps: [],
          parallelBranches: [{ key: "unit", name: "Unit", steps: [], parallelBranches: [] }]
        }
      ]
    });

    for (const state of [empty, populated]) {
      // Webview messages are serialized, which drops undefined-valued fields.
      const serialized = JSON.stringify(buildUpdateMessageFromState(state));
      const message = JSON.parse(serialized);
      const parsed = parseBuildDetailsOutgoingMessage(message);
      assert.equal(parsed?.type, "updateDetails");
    }
  });
});

it("admits only valid linked run observations for persistence", () => {
  const message = {
    type: "retainPipelineRun",
    loadToken: 1,
    buildNumber: 2,
    timestamp: 1000,
    queueId: 17
  };
  assert.deepEqual(parseBuildDetailsOutgoingMessage(message), message);
  for (const invalid of [
    { loadToken: -1 },
    { buildNumber: 1.2 },
    { timestamp: 0 },
    { queueId: "17" },
    { queueId: undefined, timestamp: undefined }
  ])
    assert.equal(parseBuildDetailsOutgoingMessage({ ...message, ...invalid }), undefined);
});
