import assert from "node:assert/strict";
import { describe, it } from "vitest";
import type {
  BuildCompareStageDiffItem,
  BuildCompareViewModel
} from "../src/panels/buildCompare/shared/BuildCompareContracts";
import {
  isBuildComparePanelState,
  normalizeBuildComparePanelUiState
} from "../src/panels/buildCompare/shared/BuildComparePanelWebviewState";
import { resolveCompareSectionNavChip } from "../src/panels/buildCompare/webview/components/buildCompare/compareSectionNavModel";
import {
  buildCompareReducer,
  createBuildCompareState
} from "../src/panels/buildCompare/webview/state/buildCompareState";

function createModel(overrides: Partial<BuildCompareViewModel> = {}): BuildCompareViewModel {
  const build = (number: number) => ({
    roleLabel: number === 1 ? "Baseline" : "Target",
    displayName: `demo #${number}`,
    buildNumberLabel: `#${number}`,
    jobDisplayName: "demo",
    buildUrl: `https://jenkins.example/job/demo/${number}/`,
    resultLabel: "Success",
    resultClass: "success",
    durationLabel: "1m",
    timestampLabel: "now"
  });
  return {
    title: "Build Compare",
    baseline: build(1),
    target: build(2),
    tests: {
      status: "empty",
      summaryLabel: "No high-signal test differences",
      baselineSummaryLabel: "",
      targetSummaryLabel: "",
      newFailures: [],
      stillFailing: [],
      newPasses: [],
      addedTests: [],
      removedTests: [],
      otherChanges: [],
      ambiguousTests: [],
      unchangedCount: 0
    },
    parameters: { status: "empty", summaryLabel: "", items: [], unchangedCount: 0 },
    source: {
      status: "unavailable",
      summaryLabel: "Cannot compare",
      generation: 0,
      notices: [],
      files: [],
      commits: [],
      repositories: []
    },
    changesets: { status: "empty", summaryLabel: "", baselineItems: [], targetItems: [] },
    stages: { status: "empty", summaryLabel: "", items: [] },
    console: { status: "loading", summaryLabel: "", baselineLines: [], targetLines: [] },
    errors: [],
    ...overrides
  };
}

describe("buildCompareReducer", () => {
  it("accepts source updates only for the current revision and a newer generation", () => {
    const model = createModel({ revision: 7 });
    const state = createBuildCompareState(model);
    const update = {
      type: "updateSourceChanges",
      revision: 7,
      source: { ...model.source, generation: 3 }
    } as const;
    const changed = buildCompareReducer(state, update);
    assert.equal(changed.model.source, update.source);
    assert.equal(changed.model.console, model.console);
    assert.equal(buildCompareReducer(changed, update), changed);
    assert.equal(
      buildCompareReducer(changed, { ...update, source: { ...update.source, generation: 2 } }),
      changed
    );
    assert.equal(buildCompareReducer(state, { ...update, revision: 6 }), state);
  });
  it("ignores overlapping actions and clears a cancelled operation without a toast or error", () => {
    const state = createBuildCompareState(createModel());
    const pending = buildCompareReducer(state, { type: "startAction", action: "target" });
    assert.equal(
      buildCompareReducer(pending, { type: "startAction", action: "baseline" }),
      pending
    );
    const cancelled = buildCompareReducer(pending, { type: "actionEnded" });
    assert.equal(cancelled.model, state.model);
    assert.equal(cancelled.busyAction, undefined);
    assert.equal(cancelled.actionError, undefined);
    assert.equal(cancelled.completedAction, undefined);
  });

  it("blocks actions during external launches without attributing success to a local action", () => {
    const current = createBuildCompareState(createModel());
    const copying = buildCompareReducer(current, { type: "startAction", action: "copy" });
    const loading = buildCompareReducer(copying, { type: "replacementStarted" });
    assert.equal(loading.replacing, true);
    assert.equal(buildCompareReducer(loading, { type: "startAction", action: "swap" }), loading);
    const success = buildCompareReducer(loading, {
      type: "replaceComparison",
      external: true,
      model: createModel()
    });
    assert.equal(success.completedAction, undefined);
    const failed = buildCompareReducer(loading, {
      type: "actionFailed",
      external: true,
      message: "missing"
    });
    assert.equal(failed.replacing, false);
    assert.equal(failed.actionError?.external, true);
    assert.equal(failed.model, current.model);
  });

  it("keeps the previous comparison when a refresh fails and remembers the action", () => {
    const model = createModel();
    let state = createBuildCompareState(model);
    state = buildCompareReducer(state, { type: "startAction", action: "swap" });
    assert.equal(state.busyAction, "swap");

    state = buildCompareReducer(state, { type: "actionFailed", message: "HTTP 503" });

    assert.equal(state.model, model);
    assert.equal(state.busyAction, undefined);
    assert.deepEqual(state.actionError, { action: "swap", message: "HTTP 503" });
  });

  it("replaces the comparison, clears errors, and records the completed action", () => {
    let state = createBuildCompareState(createModel());
    state = buildCompareReducer(state, { type: "startAction", action: "refresh" });
    const next = createModel({ title: "Next" });

    state = buildCompareReducer(state, { type: "replaceComparison", model: next });

    assert.equal(state.model, next);
    assert.equal(state.busyAction, undefined);
    assert.equal(state.actionError, undefined);
    assert.deepEqual(state.completedAction, { action: "refresh", sequence: 1 });
  });
});

describe("normalizeBuildComparePanelUiState", () => {
  it("persists source view and layout choices while discarding stale action data", () => {
    const ui = {
      sourceLayout: "tree",
      sourceView: "files",
      collapsedSections: ["source", "changesets"]
    };
    assert.deepEqual(
      normalizeBuildComparePanelUiState({ ...ui, selectedId: "secret", query: "old" }),
      ui
    );
    assert.deepEqual(
      normalizeBuildComparePanelUiState({ sourceLayout: "bogus", sourceView: "command" }),
      {}
    );
  });
  it("keeps only known, unique section ids", () => {
    assert.deepEqual(
      normalizeBuildComparePanelUiState({
        collapsedSections: ["tests", "bogus", "tests", 4, "console"]
      }),
      { collapsedSections: ["tests", "console"] }
    );
    assert.deepEqual(normalizeBuildComparePanelUiState(undefined), {});
    assert.deepEqual(normalizeBuildComparePanelUiState({ collapsedSections: "tests" }), {});
  });

  it("keeps explicit expansions, letting an explicit collapse win on conflict", () => {
    assert.deepEqual(
      normalizeBuildComparePanelUiState({
        collapsedSections: ["tests"],
        expandedSections: ["console", "tests", "bogus", "console"]
      }),
      { collapsedSections: ["tests"], expandedSections: ["console"] }
    );
  });

  it("accepts persisted state with or without UI state", () => {
    const base = {
      environmentId: "env-1",
      scope: "workspace",
      baselineBuildUrl: "https://jenkins.example/job/a/1/",
      targetBuildUrl: "https://jenkins.example/job/a/2/"
    };
    assert.equal(isBuildComparePanelState(base), true);
    assert.equal(isBuildComparePanelState({ ...base, compareUi: { collapsedSections: [] } }), true);
    assert.equal(isBuildComparePanelState({ ...base, compareUi: [] }), false);
  });
});

describe("resolveCompareSectionNavChip", () => {
  const stage = (overrides: Partial<BuildCompareStageDiffItem>): BuildCompareStageDiffItem => ({
    key: "s",
    name: "s",
    changeType: "matched",
    baselineStatusClass: "success",
    targetStatusClass: "success",
    ...overrides
  });

  it("distinguishes unavailable from empty sections", () => {
    const model = createModel({
      stages: { status: "unavailable", summaryLabel: "", items: [] }
    });
    assert.deepEqual(resolveCompareSectionNavChip("stages", model), {
      text: "no data",
      tone: "muted"
    });
    assert.deepEqual(resolveCompareSectionNavChip("parameters", model), {
      text: "no changes",
      tone: "neutral"
    });
  });

  it("uses the failure tone for regressions and neutral tone for improvements", () => {
    const failing = createModel({
      tests: {
        ...createModel().tests,
        status: "available",
        newFailures: [
          { key: "a", name: "a", baselineStatusLabel: "Passed", targetStatusLabel: "Failed" },
          { key: "b", name: "b", baselineStatusLabel: "Passed", targetStatusLabel: "Failed" }
        ]
      }
    });
    assert.deepEqual(resolveCompareSectionNavChip("tests", failing), {
      text: "2 new failures",
      tone: "failure"
    });

    const passing = createModel({
      tests: {
        ...createModel().tests,
        status: "available",
        newPasses: [
          { key: "a", name: "a", baselineStatusLabel: "Failed", targetStatusLabel: "Passed" }
        ]
      }
    });
    assert.deepEqual(resolveCompareSectionNavChip("tests", passing), {
      text: "1 newly passing",
      tone: "neutral"
    });
  });

  it("counts uncomparable parameter rows separately from confirmed differences", () => {
    const model = createModel({
      parameters: {
        status: "available",
        summaryLabel: "",
        items: [
          { name: "INPUT", changeType: "notCompared", baselineValue: "***", targetValue: "***" }
        ],
        unchangedCount: 0
      }
    });
    assert.equal(resolveCompareSectionNavChip("parameters", model).text, "1 not compared");
    model.parameters.items.push({ name: "MODE", changeType: "added", targetValue: "fast" });
    assert.equal(
      resolveCompareSectionNavChip("parameters", model).text,
      "1 changed, 1 not compared"
    );
  });

  it("states what parameter and commit counts mean", () => {
    const model = createModel({
      parameters: {
        status: "available",
        summaryLabel: "",
        items: [
          { name: "A", changeType: "changed", baselineValue: "1", targetValue: "2" },
          { name: "B", changeType: "added", targetValue: "x" }
        ],
        unchangedCount: 0
      },
      changesets: {
        status: "available",
        summaryLabel: "",
        baselineItems: [{ message: "m", author: "a" }],
        targetItems: [
          { message: "n", author: "b" },
          { message: "o", author: "c" }
        ]
      }
    });
    assert.deepEqual(resolveCompareSectionNavChip("parameters", model), {
      text: "2 changed",
      tone: "neutral"
    });
    // Per-build commit lists are reported per side, never summed.
    assert.deepEqual(resolveCompareSectionNavChip("changesets", model), {
      text: "1 in baseline, 2 in target",
      tone: "neutral"
    });
    const empty = createModel({
      changesets: { status: "empty", summaryLabel: "", baselineItems: [], targetItems: [] }
    });
    assert.deepEqual(resolveCompareSectionNavChip("changesets", empty), {
      text: "no commits",
      tone: "neutral"
    });
  });

  it.each<{ name: string; item: Partial<BuildCompareStageDiffItem>; text: string }>([
    {
      name: "a recovered stage",
      item: { baselineStatusClass: "failure", deltaSignificant: false },
      text: "1 change"
    },
    {
      name: "a significant speedup",
      item: { deltaDirection: "faster", deltaSignificant: true },
      text: "1 change"
    },
    {
      name: "a recovered and faster stage only once",
      item: { baselineStatusClass: "failure", deltaDirection: "faster", deltaSignificant: true },
      text: "1 change"
    },
    {
      name: "a changed outcome with equal severity",
      item: { baselineStatusClass: "aborted", targetStatusClass: "unstable" },
      text: "1 change"
    },
    {
      name: "an ambiguous added stage",
      item: { ambiguous: true, changeType: "added" },
      text: "1 ambiguous"
    },
    { name: "an unchanged stage", item: {}, text: "no changes" },
    {
      name: "an insignificant speedup as unchanged",
      item: { deltaDirection: "faster", deltaSignificant: false },
      text: "no changes"
    }
  ])("reports $name", ({ item, text }) => {
    const model = createModel({
      stages: { status: "available", summaryLabel: "", items: [stage(item)] }
    });
    assert.deepEqual(resolveCompareSectionNavChip("stages", model), { text, tone: "neutral" });
  });

  it("counts only significant slowdowns for stages", () => {
    const model = createModel({
      stages: {
        status: "available",
        summaryLabel: "",
        items: [
          stage({ key: "a", deltaDirection: "slower", deltaSignificant: false }),
          stage({ key: "b", deltaDirection: "slower", deltaSignificant: true })
        ]
      }
    });
    assert.deepEqual(resolveCompareSectionNavChip("stages", model), {
      text: "1 slower",
      tone: "failure"
    });
  });

  it("treats a stage that goes from success to aborted as a regression", () => {
    const model = createModel({
      stages: {
        status: "available",
        summaryLabel: "",
        items: [
          stage({ key: "a", targetStatusClass: "aborted" }),
          stage({ key: "b", deltaDirection: "slower", deltaSignificant: true })
        ]
      }
    });
    assert.deepEqual(resolveCompareSectionNavChip("stages", model), {
      text: "1 regressed",
      tone: "failure"
    });
  });

  it("counts a new stage that did not succeed alongside regressions", () => {
    const model = createModel({
      stages: {
        status: "available",
        summaryLabel: "",
        items: [
          stage({ key: "a", targetStatusClass: "failure" }),
          stage({
            key: "b",
            changeType: "added",
            baselineStatusClass: undefined,
            targetStatusClass: "failure"
          }),
          stage({
            key: "c",
            changeType: "added",
            baselineStatusClass: undefined,
            targetStatusClass: "success"
          })
        ]
      }
    });
    assert.deepEqual(resolveCompareSectionNavChip("stages", model), {
      text: "1 regressed, 1 new failing",
      tone: "failure"
    });
  });
});

it("accepts the initial parameter section only for its document revision", async () => {
  const { parseBuildCompareOutgoingMessage } = await import(
    "../src/panels/buildCompare/shared/BuildComparePanelMessages"
  );
  const state = createBuildCompareState(createModel({ revision: 4 }));
  const parameters = {
    status: "available",
    summaryLabel: "1 not compared",
    items: [{ name: "FIELD", changeType: "notCompared", baselineValue: "***", targetValue: "***" }],
    unchangedCount: 0
  };
  const message = parseBuildCompareOutgoingMessage({
    type: "updateParameterSection",
    revision: 4,
    parameters
  });
  assert.ok(message?.type === "updateParameterSection");
  assert.deepEqual(buildCompareReducer(state, message).model.parameters, parameters);
  assert.equal(buildCompareReducer(state, { ...message, revision: 3 }), state);
  assert.equal(
    parseBuildCompareOutgoingMessage({ ...message, parameters: { ...parameters, items: [null] } }),
    undefined
  );
});
