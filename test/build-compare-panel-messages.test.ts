import { initialSourceModel } from "../src/panels/buildCompare/shared/SourceChanges";
import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { compareSectionStatuses } from "../src/panels/buildCompare/shared/BuildCompareContracts";
import {
  createComparisonActionMessage,
  isComparisonActionMessage,
  isRefreshBuildCompareMessage,
  parseBuildCompareOutgoingMessage
} from "../src/panels/buildCompare/shared/BuildComparePanelMessages";

const PANEL_STATE = {
  environmentId: "env-1",
  scope: "global",
  baselineBuildUrl: "https://jenkins.example/job/a/1/",
  targetBuildUrl: "https://jenkins.example/job/a/2/",
  compareUi: { collapsedSections: ["console"] }
};

function createBuild(number: number): Record<string, unknown> {
  return {
    roleLabel: number === 1 ? "Baseline" : "Target",
    displayName: `a #${number}`,
    buildNumberLabel: `#${number}`,
    jobDisplayName: "a",
    buildUrl: `https://jenkins.example/job/a/${number}/`,
    resultLabel: "Success",
    resultClass: "success",
    durationLabel: "1m",
    timestampLabel: "now"
  };
}

function createModel() {
  return {
    title: "Build Compare",
    source: initialSourceModel(),
    baseline: createBuild(1),
    target: createBuild(2),
    tests: {
      status: "empty",
      summaryLabel: "No high-signal test differences",
      baselineSummaryLabel: "1 passed",
      targetSummaryLabel: "1 passed",
      newFailures: [],
      stillFailing: [],
      newPasses: [],
      addedTests: [],
      removedTests: [],
      otherChanges: [],
      ambiguousTests: [],
      unchangedCount: 1
    },
    parameters: { status: "empty", summaryLabel: "None", items: [], unchangedCount: 0 },
    changesets: { status: "empty", summaryLabel: "None", baselineItems: [], targetItems: [] },
    stages: { status: "unavailable", summaryLabel: "n/a", items: [] },
    console: createConsoleSection({ status: "loading" }),
    errors: []
  };
}

function createConsoleSection(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    status: "available",
    summaryLabel: "First difference at line 1",
    baselineLines: [{ lineNumber: 1, text: "baseline", highlight: true }],
    targetLines: [{ lineNumber: 1, text: "target", highlight: false }],
    ...overrides
  };
}

describe("BuildComparePanelMessages", () => {
  it("rejects invalid statuses and summary labels in source and console updates", () => {
    for (const invalid of [{ status: "unknown" }, { summaryLabel: 42 }]) {
      const source = { ...initialSourceModel(), ...invalid };
      const sourceUpdate = { type: "updateSourceChanges", revision: 1, source };
      const consoleUpdate = {
        type: "updateConsoleSection",
        console: createConsoleSection(invalid)
      };
      assert.equal(parseBuildCompareOutgoingMessage(sourceUpdate), undefined);
      assert.equal(parseBuildCompareOutgoingMessage(consoleUpdate), undefined);
    }
  });

  it("requires a revision for comparison actions and preserves explicit retries", () => {
    assert.equal(createComparisonActionMessage("previous", undefined, false), undefined);
    for (const retry of [false, true]) {
      const message = createComparisonActionMessage("previous", 3, retry);
      assert.ok(isComparisonActionMessage(message));
      assert.equal(message.revision, 3);
      assert.equal(message.action, "previous");
      assert.equal(message.retry, retry || undefined);
    }
  });

  it("keeps refresh and swap on their own message types", () => {
    assert.deepEqual(createComparisonActionMessage("refresh", undefined, true), {
      type: "refreshBuildCompare",
      revision: undefined
    });
    assert.deepEqual(createComparisonActionMessage("swap", 2, true), {
      type: "swapBuilds",
      revision: 2
    });
  });

  it("rejects malformed console update messages", () => {
    const invalidMessages: unknown[] = [
      { type: "updateConsoleSection" },
      { type: "updateConsoleSection", console: { baselineLines: null } },
      {
        type: "updateConsoleSection",
        console: {
          status: "available",
          summaryLabel: "Different",
          baselineLines: [{ lineNumber: 1, text: "a", highlight: true }],
          targetLines: [{ lineNumber: 1, text: "b" }]
        }
      }
    ];

    for (const message of invalidMessages) {
      assert.equal(parseBuildCompareOutgoingMessage(message), undefined);
    }
  });

  it("rejects non-record messages and unrelated message types", () => {
    for (const message of [undefined, null, "updateConsoleSection", 42, { type: "swapBuilds" }]) {
      assert.equal(parseBuildCompareOutgoingMessage(message), undefined);
    }
  });

  it("rejects console sections that are not plain records", () => {
    for (const console of [null, "available", 7, [createConsoleSection()]]) {
      assert.equal(
        parseBuildCompareOutgoingMessage({ type: "updateConsoleSection", console }),
        undefined
      );
    }
  });

  it("rejects each invalid console section field independently", () => {
    const invalidSections: Record<string, unknown>[] = [
      createConsoleSection({ status: "bogus" }),
      createConsoleSection({ status: undefined }),
      createConsoleSection({ summaryLabel: 7 }),
      createConsoleSection({ summaryLabel: undefined }),
      createConsoleSection({ detail: 7 }),
      createConsoleSection({ divergenceLineLabel: 7 }),
      createConsoleSection({ baselineLines: "not-lines" }),
      createConsoleSection({ baselineLines: [null] }),
      createConsoleSection({ baselineLines: [[{ lineNumber: 1, text: "a", highlight: true }]] }),
      createConsoleSection({ baselineLines: [{ lineNumber: "1", text: "a", highlight: true }] }),
      createConsoleSection({ baselineLines: [{ lineNumber: 1, text: 2, highlight: true }] }),
      createConsoleSection({ baselineLines: [{ lineNumber: 1, text: "a", highlight: "yes" }] }),
      createConsoleSection({ targetLines: undefined }),
      createConsoleSection({ targetLines: [{ lineNumber: 1, text: "b" }] })
    ];

    for (const console of invalidSections) {
      assert.equal(
        parseBuildCompareOutgoingMessage({ type: "updateConsoleSection", console }),
        undefined,
        `expected rejection for ${JSON.stringify(console)}`
      );
    }
  });

  it("accepts minimal console sections without optional fields for every status", () => {
    for (const status of compareSectionStatuses) {
      const message = { type: "updateConsoleSection", console: createConsoleSection({ status }) };
      assert.deepEqual(parseBuildCompareOutgoingMessage(message), message);
    }
  });

  it("accepts fully shaped console update messages", () => {
    const message = {
      type: "updateConsoleSection",
      console: {
        status: "available",
        summaryLabel: "First difference at line 1",
        detail: "Compared console output",
        divergenceLineLabel: "Line 1",
        baselineLines: [{ lineNumber: 1, text: "baseline", highlight: true }],
        targetLines: [{ lineNumber: 1, text: "target", highlight: true }]
      }
    };

    assert.deepEqual(parseBuildCompareOutgoingMessage(message), message);
  });

  it("checks parameter changes and source file statuses on section updates", () => {
    const parameters = (changeType: string) => ({
      type: "updateParameterSection",
      revision: 1,
      parameters: { ...createModel().parameters, items: [{ name: "MODE", changeType }] }
    });
    const source = (status: string) => ({
      type: "updateSourceChanges",
      revision: 1,
      source: {
        ...initialSourceModel(),
        files: [{ id: "12345678-1234-1234-1234-123456789abc", path: "file", status }]
      }
    });
    assert.ok(parseBuildCompareOutgoingMessage(parameters("changed")));
    assert.equal(parseBuildCompareOutgoingMessage(parameters("unknown")), undefined);
    assert.ok(parseBuildCompareOutgoingMessage(source("modified")));
    assert.equal(parseBuildCompareOutgoingMessage(source("unknown")), undefined);
  });

  it("accepts whole-comparison updates with a valid panel state", () => {
    const message = {
      type: "updateBuildCompare",
      model: { ...createModel(), access: "readOnly" },
      panelState: PANEL_STATE
    };

    assert.deepEqual(parseBuildCompareOutgoingMessage(message), message);
  });

  it("rejects whole-comparison updates with malformed models or panel state", () => {
    const invalid: unknown[] = [
      { type: "updateBuildCompare", model: createModel() },
      { type: "updateBuildCompare", model: createModel(), panelState: { environmentId: "" } },
      {
        type: "updateBuildCompare",
        model: { ...createModel(), errors: [1] },
        panelState: PANEL_STATE
      },
      {
        type: "updateBuildCompare",
        model: { ...createModel(), target: { displayName: "#2", buildUrl: "u" } },
        panelState: PANEL_STATE
      },
      {
        type: "updateBuildCompare",
        model: { ...createModel(), tests: { ...createModel().tests, ambiguousTests: undefined } },
        panelState: PANEL_STATE
      },
      {
        type: "updateBuildCompare",
        model: { ...createModel(), stages: { status: "bogus", summaryLabel: "x", items: [] } },
        panelState: PANEL_STATE
      },
      {
        type: "updateBuildCompare",
        model: { ...createModel(), console: { status: "loading" } },
        panelState: PANEL_STATE
      }
    ];

    for (const message of invalid) {
      assert.equal(parseBuildCompareOutgoingMessage(message), undefined);
    }
  });

  it("rejects the same invalid console sections on standalone and whole-comparison updates", () => {
    const invalidSections: unknown[] = [
      createConsoleSection({ status: "bogus" }),
      createConsoleSection({ summaryLabel: undefined }),
      [createConsoleSection()]
    ];

    for (const console of invalidSections) {
      assert.equal(
        parseBuildCompareOutgoingMessage({ type: "updateConsoleSection", console }),
        undefined
      );
      assert.equal(
        parseBuildCompareOutgoingMessage({
          type: "updateBuildCompare",
          model: { ...createModel(), console },
          panelState: PANEL_STATE
        }),
        undefined
      );
    }
  });

  it("parses refresh failures only with a string message", () => {
    assert.deepEqual(
      parseBuildCompareOutgoingMessage({ type: "buildCompareRefreshFailed", message: "HTTP 503" }),
      { type: "buildCompareRefreshFailed", message: "HTTP 503" }
    );
    assert.equal(
      parseBuildCompareOutgoingMessage({ type: "buildCompareRefreshFailed", message: 503 }),
      undefined
    );
  });

  it("recognizes refresh messages and rejects other shapes", () => {
    assert.equal(isRefreshBuildCompareMessage({ type: "refreshBuildCompare" }), true);
    for (const message of [undefined, null, "refreshBuildCompare", { type: "swapBuilds" }, {}]) {
      assert.equal(isRefreshBuildCompareMessage(message), false);
    }
  });
});

describe("comparison action contracts", () => {
  it("accepts only revision-bound allowlisted operations with no target arguments", () => {
    const valid = { type: "comparisonAction", action: "baseline", revision: 2 };
    assert.ok(isComparisonActionMessage(valid));
    assert.ok(isComparisonActionMessage({ ...valid, retry: true }));
    assert.equal(isComparisonActionMessage({ ...valid, retry: "false" }), false);
    for (const patch of [
      { action: "delete" },
      { command: "remove" },
      { url: "https://other/" },
      { revision: undefined },
      { revision: 0 },
      { revision: 1.5 },
      { revision: "2" }
    ])
      assert.equal(isComparisonActionMessage({ ...valid, ...patch }), false);
  });

  it("validates completion messages, host revisions and comparison capabilities", () => {
    const started = { type: "replacementStarted", revision: 3 };
    assert.deepEqual(parseBuildCompareOutgoingMessage(started), started);
    assert.equal(parseBuildCompareOutgoingMessage({ type: "replacementStarted" }), undefined);
    assert.equal(
      parseBuildCompareOutgoingMessage({
        type: "buildCompareRefreshFailed",
        external: "true",
        message: "missing"
      }),
      undefined
    );
    const ended = { type: "comparisonActionEnded", revision: 3 };
    assert.deepEqual(parseBuildCompareOutgoingMessage(ended), ended);
    assert.equal(parseBuildCompareOutgoingMessage({ ...ended, revision: -1 }), undefined);
    for (const patch of [{ revision: "2" }, { access: "arbitrary" }]) {
      assert.equal(
        parseBuildCompareOutgoingMessage({
          type: "updateBuildCompare",
          model: { ...createModel(), ...patch },
          panelState: PANEL_STATE
        }),
        undefined
      );
    }
  });
});
