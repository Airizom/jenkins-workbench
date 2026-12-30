import assert from "node:assert/strict";
import { describe, it } from "vitest";
import type { PipelineStageViewModel } from "../src/panels/buildDetails/shared/BuildDetailsContracts";
import { reconcileSkippedStages } from "../src/panels/buildDetails/webview/components/buildDetails/pipelineStages/reconcileSkippedStages";
import {
  buildStageStripSegments,
  countFailedSegments,
  describeSegmentAria,
  describeSegmentBranches,
  describeSegmentDetail,
  describeSegmentTitle,
  findAttentionSegmentKey,
  stageStripLabel
} from "../src/panels/buildDetails/webview/components/buildDetails/stageStrip/stageStripModel";

function makeStage(overrides: Partial<PipelineStageViewModel> = {}): PipelineStageViewModel {
  return {
    key: "stage-1",
    name: "Build",
    statusLabel: "Success",
    statusClass: "success",
    durationLabel: "12s",
    canRestartFromStage: false,
    hasSteps: false,
    stepsFailedOnly: [],
    stepsAll: [],
    parallelBranches: [],
    canOpenLog: false,
    ...overrides
  };
}

describe("stageStripModel", () => {
  it("maps top-level stages to segments in order", () => {
    const segments = buildStageStripSegments([
      makeStage({ key: "a", name: "Checkout" }),
      makeStage({ key: "b", name: "Build", statusClass: "running", statusLabel: "Running" }),
      makeStage({ key: "c", name: "Deploy", statusClass: "neutral", statusLabel: "Skipped" })
    ]);

    assert.deepEqual(
      segments.map((segment) => segment.key),
      ["a", "b", "c"]
    );
    assert.deepEqual(
      segments.map((segment) => segment.statusClass),
      ["success", "running", "neutral"]
    );
    assert.equal(segments[1]?.statusLabel, "Running");
    assert.equal(segments[0]?.durationLabel, "12s");
  });

  it("escalates a success parent when a nested branch ended worse", () => {
    const segments = buildStageStripSegments([
      makeStage({
        key: "parallel",
        statusClass: "success",
        parallelBranches: [
          makeStage({ key: "branch-ok" }),
          makeStage({
            key: "branch-nested",
            parallelBranches: [
              makeStage({ key: "deep-fail", statusClass: "failure", statusLabel: "Failed" })
            ]
          })
        ]
      })
    ]);

    assert.equal(segments[0]?.statusClass, "failure");
    assert.equal(segments[0]?.statusLabel, "Failed");
    assert.equal(segments[0]?.branchCount, 3);
  });

  it("counts nested failures without escalating a running parent", () => {
    const failure = makeStage({ statusClass: "failure", statusLabel: "Failed" });
    const [segment] = buildStageStripSegments([
      makeStage({
        statusClass: "running",
        statusLabel: "Running",
        parallelBranches: [makeStage({ parallelBranches: [failure] })]
      })
    ]);

    assert.equal(segment?.branchCount, 2);
    assert.equal(segment?.statusClass, "running");
    assert.equal(segment?.statusLabel, "Running");
  });

  it("keeps a neutral parent neutral when nested branches succeeded", () => {
    const segments = buildStageStripSegments([
      makeStage({
        key: "parallel",
        statusClass: "neutral",
        statusLabel: "Not built",
        parallelBranches: [
          makeStage({ key: "branch-ok", statusClass: "success", statusLabel: "Success" })
        ]
      })
    ]);

    assert.equal(segments[0]?.statusClass, "neutral");
    assert.equal(segments[0]?.statusLabel, "Not built");
  });

  it("escalates a neutral parent when a nested branch was aborted", () => {
    const segments = buildStageStripSegments([
      makeStage({
        key: "parallel",
        statusClass: "neutral",
        statusLabel: "Not built",
        parallelBranches: [
          makeStage({ key: "branch-aborted", statusClass: "aborted", statusLabel: "Aborted" })
        ]
      })
    ]);

    assert.equal(segments[0]?.statusClass, "aborted");
    assert.equal(segments[0]?.statusLabel, "Aborted");
  });

  it("does not downgrade a parent that already reports a worse status", () => {
    const segments = buildStageStripSegments([
      makeStage({
        key: "parallel",
        statusClass: "failure",
        parallelBranches: [makeStage({ key: "branch-ok", statusClass: "success" })]
      })
    ]);

    assert.equal(segments[0]?.statusClass, "failure");
  });

  it("prefers failure over unstable when escalating", () => {
    const segments = buildStageStripSegments([
      makeStage({
        key: "parallel",
        statusClass: "neutral",
        parallelBranches: [
          makeStage({ key: "branch-unstable", statusClass: "unstable" }),
          makeStage({ key: "branch-failed", statusClass: "failure" })
        ]
      })
    ]);

    assert.equal(segments[0]?.statusClass, "failure");
  });

  it("counts nested parallel branches", () => {
    const segments = buildStageStripSegments([
      makeStage({
        key: "parallel",
        parallelBranches: [
          makeStage({ key: "b1" }),
          makeStage({
            key: "b2",
            parallelBranches: [makeStage({ key: "b2a" }), makeStage({ key: "b2b" })]
          })
        ]
      }),
      makeStage({ key: "plain" })
    ]);

    assert.equal(segments[0]?.branchCount, 4);
    assert.equal(segments[1]?.branchCount, 0);
  });

  it("treats unknown status classes as neutral severity", () => {
    const segments = buildStageStripSegments([
      makeStage({
        key: "parallel",
        statusClass: "success",
        parallelBranches: [makeStage({ key: "weird", statusClass: "bogus-status" })]
      })
    ]);

    assert.equal(segments[0]?.statusClass, "success");
  });

  it("shortens generated names only for display", () => {
    assert.equal(stageStripLabel("Declarative: Checkout SCM"), "Checkout");
    assert.equal(stageStripLabel("Declarative: Post Actions"), "Post Actions");
    assert.equal(stageStripLabel("Declarative: Custom stage"), "Declarative: Custom stage");
    const [segment] = buildStageStripSegments([makeStage({ name: "Declarative: Checkout SCM" })]);
    assert.equal(describeSegmentTitle(segment), "Declarative: Checkout SCM");
  });

  it("describes segments for aria labels and tooltips", () => {
    const [plain, parallel] = buildStageStripSegments([
      makeStage({ key: "a", name: "Checkout", statusLabel: "Success", durationLabel: "12s" }),
      makeStage({
        key: "b",
        name: "Test",
        statusLabel: "Failed",
        statusClass: "failure",
        durationLabel: "—",
        parallelBranches: [makeStage({ key: "b1" })]
      })
    ]);

    assert.ok(plain && parallel);
    assert.equal(describeSegmentAria(plain), "Checkout: Success");
    assert.equal(describeSegmentDetail(plain), "Success · 12s");
    assert.equal(describeSegmentAria(parallel), "Test · 1 parallel branch: Failed");
    assert.equal(describeSegmentDetail(parallel), "Failed");
    assert.equal(describeSegmentTitle(parallel), "Test · 1 parallel branch");
    assert.equal(describeSegmentTitle(plain), "Checkout");
    assert.equal(describeSegmentBranches(parallel), "1 parallel branch");
  });

  it("counts failed segments", () => {
    const segments = buildStageStripSegments([
      makeStage({ key: "a", statusClass: "failure" }),
      makeStage({ key: "b" }),
      makeStage({ key: "c", statusClass: "failure" }),
      makeStage({ key: "d", statusClass: "unstable" })
    ]);

    assert.equal(countFailedSegments(segments), 2);
  });

  it("marks running segments as paused while the build awaits input", () => {
    const stages = [
      makeStage({ key: "a" }),
      makeStage({ key: "b", statusClass: "running", statusLabel: "Running" })
    ];

    const [done, paused] = buildStageStripSegments(stages, true);
    assert.equal(done?.paused, undefined);
    assert.equal(paused?.paused, true);
    assert.equal(paused?.statusClass, "running");
    assert.equal(paused?.statusLabel, "Waiting for input");
    assert.equal(buildStageStripSegments(stages)[1]?.paused, undefined);
  });

  it("points a clipped strip at the first failure, else the running stage", () => {
    const running = makeStage({ key: "r", statusClass: "running" });
    const failed = makeStage({ key: "f", statusClass: "failure" });

    assert.equal(
      findAttentionSegmentKey(buildStageStripSegments([makeStage(), running, failed])),
      "f"
    );
    assert.equal(findAttentionSegmentKey(buildStageStripSegments([makeStage(), running])), "r");
    assert.equal(findAttentionSegmentKey(buildStageStripSegments([makeStage()])), undefined);
  });
});

describe("Declarative pipeline skips", () => {
  const failed = makeStage({
    key: "verify",
    name: "Verify",
    statusClass: "failure",
    statusLabel: "Failed"
  });
  const inherited = { ...failed, key: "package", name: "Package", durationMs: 10 };
  const skipBlock = [
    "[Pipeline] stage",
    "[Pipeline] { (Package)",
    'Stage "Package" skipped due to earlier failure(s)',
    "[Pipeline] getContext",
    "[Pipeline] }",
    "[Pipeline] // stage"
  ];

  it("excludes inherited failures from the count but keeps the original stage target", () => {
    const stages = reconcileSkippedStages([failed, inherited], skipBlock.join("\r\n"));
    const segments = buildStageStripSegments(stages);
    assert.equal(countFailedSegments(segments), 1);
    assert.equal(findAttentionSegmentKey(segments), "verify");
    assert.equal(segments[1].key, "package");
    assert.equal(describeSegmentDetail(segments[1]), "Skipped");
    assert.equal(inherited.statusClass, "failure");
  });

  it("does not override ambiguous, truncated or conflicting evidence", () => {
    const block = skipBlock.join("\n");
    for (const text of [
      skipBlock[2],
      skipBlock.slice(0, -1).join("\n"),
      block.replace("getContext", "sh"),
      block.replace("(Package)", "(Deploy)"),
      `${block}\n${block}`
    ]) {
      assert.equal(reconcileSkippedStages([failed, inherited], text)[1].statusClass, "failure");
    }
    for (const other of [
      { ...inherited, key: "duplicate" },
      { ...failed, parallelBranches: [inherited] }
    ]) {
      assert.equal(reconcileSkippedStages([other, inherited], block)[1].statusClass, "failure");
    }
    const executed = { ...inherited, hasSteps: true };
    assert.equal(reconcileSkippedStages([failed, executed], block)[1].statusClass, "failure");
  });
});
