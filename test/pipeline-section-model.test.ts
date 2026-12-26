import assert from "node:assert/strict";
import { describe, it } from "vitest";
import type {
  PipelineLogTargetViewModel,
  PipelineStageViewModel
} from "../src/panels/buildDetails/shared/BuildDetailsContracts";
import {
  pipelineLogRun,
  resolvePipelineLogTarget
} from "../src/panels/buildDetails/shared/PipelineLogTargetResolution";
import { isPipelinePresentation } from "../src/panels/buildDetails/shared/BuildDetailsPanelWebviewState";
import {
  derivePipelineSectionView,
  findDefaultPipelineStage,
  findStageByKey,
  findStagePath,
  findStageLogTarget,
  planRestoredLogTarget,
  resolveInitialPipelineLog,
  resolvePersistedPipelineLogTarget,
  retainPipelineLink
} from "../src/panels/buildDetails/webview/components/buildDetails/pipelineSectionModel";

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

function makeTarget(
  overrides: Partial<PipelineLogTargetViewModel> = {}
): PipelineLogTargetViewModel {
  return {
    key: "stage-1",
    kind: "stage",
    name: "Build",
    nodeId: "10",
    ...overrides
  };
}

describe("derivePipelineSectionView", () => {
  it("hides the section when not loading and there are no stages", () => {
    const view = derivePipelineSectionView(false, 0, "list");
    assert.equal(view.hidden, true);
    assert.equal(view.hasStages, false);
    assert.equal(view.canValidateLogTarget, false);
    assert.equal(view.showLoadingBanner, false);
  });

  it("keeps a restored log target while not loading with no stages yet", () => {
    const restoredTarget = makeTarget();
    const { canValidateLogTarget } = derivePipelineSectionView(false, 0, "list");
    const context = { restoredTarget, canValidateLogTarget, currentTarget: undefined, stages: [] };
    assert.deepEqual(planRestoredLogTarget({ ...context, alreadyConsumed: false }), {
      consume: false
    });
    assert.equal(resolvePersistedPipelineLogTarget(context), restoredTarget);
  });

  it("shows the placeholder body while loading without stages", () => {
    const view = derivePipelineSectionView(true, 0, "graph");
    assert.equal(view.hidden, false);
    assert.equal(view.body, "placeholder");
    assert.equal(view.canValidateLogTarget, false);
    assert.equal(view.showLoadingBanner, false);
  });

  it("shows the loading banner while loading with stages", () => {
    const view = derivePipelineSectionView(true, 2, "list");
    assert.equal(view.hidden, false);
    assert.equal(view.hasStages, true);
    assert.equal(view.showLoadingBanner, true);
    assert.equal(view.canValidateLogTarget, true);
    assert.equal(view.body, "list");
  });

  it("renders the graph body when the graph presentation is selected", () => {
    const view = derivePipelineSectionView(false, 1, "graph");
    assert.equal(view.hidden, false);
    assert.equal(view.body, "graph");
  });

  it("renders the list body when the list presentation is selected", () => {
    const view = derivePipelineSectionView(false, 1, "list");
    assert.equal(view.body, "list");
  });
});

describe("isPipelinePresentation", () => {
  it("accepts graph and list", () => {
    assert.equal(isPipelinePresentation("graph"), true);
    assert.equal(isPipelinePresentation("list"), true);
  });

  it("rejects other values", () => {
    assert.equal(isPipelinePresentation(""), false);
    assert.equal(isPipelinePresentation("table"), false);
    assert.equal(isPipelinePresentation(undefined), false);
  });
});

describe("resolvePersistedPipelineLogTarget", () => {
  it("retains an explicit link after resolution even when only a different failure is restored", async () => {
    const { isLinkedPipelineTarget } = await import(
      "../src/panels/buildDetails/shared/PipelineLogTargetResolution"
    );
    const link = makeTarget({ key: "deeplink::stage::10" });
    const resolved = resolvePipelineLogTarget([makeStage({ logTarget: makeTarget() })], link);
    assert.ok(resolved);
    assert.equal(retainPipelineLink(link, undefined, false), link);
    const persisted = retainPipelineLink(link, resolved, false);
    assert.ok(persisted && isLinkedPipelineTarget(persisted));
    const other = makeTarget({ key: "compile", name: "Compile", nodeId: "20" });
    assert.equal(
      resolvePipelineLogTarget(
        [makeStage({ statusClass: "failure", logTarget: other })],
        persisted
      ),
      undefined
    );
    const unavailable = retainPipelineLink(persisted, undefined, false);
    assert.ok(unavailable && isLinkedPipelineTarget(unavailable));
    assert.equal(retainPipelineLink(persisted, undefined, true), undefined);
    assert.equal(retainPipelineLink(persisted, other, true), undefined);
  });
  it("keeps the current target when validation is not possible yet", () => {
    const currentTarget = makeTarget();
    const resolved = resolvePersistedPipelineLogTarget({
      currentTarget,
      restoredTarget: undefined,
      canValidateLogTarget: false,
      stages: []
    });
    assert.equal(resolved, currentTarget);
  });

  it("keeps the current target when it exists in the stages", () => {
    const currentTarget = makeTarget();
    const resolved = resolvePersistedPipelineLogTarget({
      currentTarget,
      restoredTarget: undefined,
      canValidateLogTarget: true,
      stages: [makeStage({ logTarget: makeTarget() })]
    });
    assert.equal(resolved, currentTarget);
  });

  it("drops a current target that is missing from the stages", () => {
    const resolved = resolvePersistedPipelineLogTarget({
      currentTarget: makeTarget({ key: "missing" }),
      restoredTarget: makeTarget(),
      canValidateLogTarget: true,
      stages: [makeStage({ logTarget: makeTarget() })]
    });
    assert.equal(resolved, undefined);
  });

  it("falls back to the restored target while validation is not possible", () => {
    const restoredTarget = makeTarget();
    const resolved = resolvePersistedPipelineLogTarget({
      currentTarget: undefined,
      restoredTarget,
      canValidateLogTarget: false,
      stages: []
    });
    assert.equal(resolved, restoredTarget);
  });

  it("clears the persisted target when nothing is selected and validation is possible", () => {
    const resolved = resolvePersistedPipelineLogTarget({
      currentTarget: undefined,
      restoredTarget: makeTarget(),
      canValidateLogTarget: true,
      stages: [makeStage()]
    });
    assert.equal(resolved, undefined);
  });
});

describe("linked pipeline selection", () => {
  const request = makeTarget({ key: "deeplink::stage::10", childNodeIds: ["untrusted"] });
  const target = makeTarget({ key: "actual-run-key", childNodeIds: ["11"] });
  const branch = makeStage({ key: target.key, logTarget: target });
  const parent = makeStage({ key: "parent", parallelBranches: [branch] });
  const stages = [makeStage({ statusClass: "failure" }), parent];
  it("keeps a pending link but never restores it against a replacement run", () => {
    assert.equal(resolveInitialPipelineLog(request, []).restoredLogTarget, request);
    assert.equal(resolveInitialPipelineLog(request, stages).restoredLogTarget, target);
    assert.equal(resolveInitialPipelineLog(request, [makeStage()]).restoredLogTarget, undefined);
    assert.deepEqual(resolveInitialPipelineLog(request, stages, true), {
      explicitLink: request,
      unresolvedLink: true,
      restoredLogTarget: undefined
    });
    assert.equal(resolveInitialPipelineLog(target, stages).restoredLogTarget, target);
    assert.equal(resolveInitialPipelineLog(target, stages, true).restoredLogTarget, undefined);
  });
  it("replaces the link with the actual build's nested target and reveals its full path", () => {
    const restoredTarget = resolvePipelineLogTarget(stages, request);
    assert.equal(restoredTarget, target);
    const plan = planRestoredLogTarget({
      alreadyConsumed: false,
      restoredTarget,
      currentTarget: undefined,
      canValidateLogTarget: true,
      stages
    });
    assert.equal(plan.targetToRestore, target);
    assert.deepEqual(findStagePath(stages, target.key), [parent, branch]);
    assert.equal(
      resolvePipelineLogTarget(stages, { ...target, childNodeIds: ["untrusted"] }),
      target
    );
  });
  it("retains acquired queue evidence alongside the link timestamp on retry", () => {
    const saved = { buildNumber: 1, timestamp: 1000 };
    assert.deepEqual(pipelineLogRun(saved, { buildNumber: 1, queueId: 17 }), {
      ...saved,
      completion: undefined,
      queueId: 17,
      requireQueueId: true,
      requireTimestamp: true
    });
  });
  it("rejects IDs shared by a stage and another stage's step on arrival and refresh", () => {
    const step = makeTarget({ key: "step", kind: "step" });
    const aggregate = makeTarget({ key: "deploy", nodeId: "12", childNodeIds: ["10"] });
    const other = makeStage({
      logTarget: aggregate,
      stepsAll: [
        {
          ...step,
          statusLabel: "Success",
          statusClass: "success",
          durationLabel: "2s",
          canOpenLog: true,
          logTarget: step
        }
      ]
    });
    for (const selection of [request, target, step, aggregate])
      assert.equal(resolvePipelineLogTarget([...stages, other], selection), undefined);
  });
  it("rejects duplicate, missing and conflicting node evidence", () => {
    assert.equal(resolvePipelineLogTarget([...stages, branch], request), undefined);
    const reused = makeStage({ logTarget: makeTarget({ key: "other", name: "Other" }) });
    assert.equal(resolvePipelineLogTarget([...stages, reused], target), undefined);
    assert.equal(resolvePipelineLogTarget([...stages, reused], request), undefined);
    assert.equal(resolvePipelineLogTarget([], request), undefined);
    assert.equal(resolvePipelineLogTarget(stages, { ...request, name: "Stage" }), undefined);
    assert.equal(
      resolvePipelineLogTarget(stages, { ...request, key: "unnamed::stage::10", name: "Stage" }),
      target
    );
    assert.equal(resolvePipelineLogTarget(stages, { ...request, name: "Wrong" }), undefined);
    assert.equal(
      resolvePipelineLogTarget(stages, { ...request, kind: "step", key: "deeplink::step::10" }),
      undefined
    );
    assert.equal(resolvePipelineLogTarget(stages, { ...request, key: "stale" }), undefined);
  });
});

describe("planRestoredLogTarget", () => {
  it("does nothing once the restored target has been consumed", () => {
    const plan = planRestoredLogTarget({
      alreadyConsumed: true,
      restoredTarget: makeTarget(),
      canValidateLogTarget: true,
      currentTarget: undefined,
      stages: [makeStage({ logTarget: makeTarget() })]
    });
    assert.deepEqual(plan, { consume: false });
  });

  it("does nothing without a restored target", () => {
    const plan = planRestoredLogTarget({
      alreadyConsumed: false,
      restoredTarget: undefined,
      canValidateLogTarget: true,
      currentTarget: undefined,
      stages: []
    });
    assert.deepEqual(plan, { consume: false });
  });

  it("waits until the target can be validated", () => {
    const plan = planRestoredLogTarget({
      alreadyConsumed: false,
      restoredTarget: makeTarget(),
      canValidateLogTarget: false,
      currentTarget: undefined,
      stages: []
    });
    assert.deepEqual(plan, { consume: false });
  });

  it("consumes without restoring when a log target is already selected", () => {
    const plan = planRestoredLogTarget({
      alreadyConsumed: false,
      restoredTarget: makeTarget(),
      canValidateLogTarget: true,
      currentTarget: makeTarget({ key: "other" }),
      stages: [
        makeStage({ logTarget: makeTarget() }),
        makeStage({ key: "other", logTarget: makeTarget({ key: "other" }) })
      ]
    });
    assert.equal(plan.consume, true);
    assert.equal(plan.targetToRestore, undefined);
  });

  it("restores a valid persisted target when the current target is stale", () => {
    const restoredTarget = makeTarget();
    const plan = planRestoredLogTarget({
      alreadyConsumed: false,
      restoredTarget,
      canValidateLogTarget: true,
      currentTarget: makeTarget({ key: "stale" }),
      stages: [makeStage({ logTarget: restoredTarget })]
    });
    assert.deepEqual(plan, { consume: true, targetToRestore: restoredTarget });
  });

  it("consumes without restoring when the restored target no longer exists", () => {
    const plan = planRestoredLogTarget({
      alreadyConsumed: false,
      restoredTarget: makeTarget({ key: "missing" }),
      canValidateLogTarget: true,
      currentTarget: undefined,
      stages: [makeStage({ logTarget: makeTarget() })]
    });
    assert.equal(plan.consume, true);
    assert.equal(plan.targetToRestore, undefined);
  });

  it("restores the persisted target when it is still present", () => {
    const restoredTarget = makeTarget();
    const plan = planRestoredLogTarget({
      alreadyConsumed: false,
      restoredTarget,
      canValidateLogTarget: true,
      currentTarget: undefined,
      stages: [makeStage({ logTarget: makeTarget() })]
    });
    assert.equal(plan.consume, true);
    assert.equal(plan.targetToRestore, restoredTarget);
  });
});

describe("findStageByKey", () => {
  it("finds a top-level stage", () => {
    const stage = makeStage({ key: "top" });
    assert.equal(findStageByKey([makeStage({ key: "other" }), stage], "top"), stage);
  });

  it("finds a stage nested inside parallel branches", () => {
    const branch = makeStage({ key: "branch" });
    const stages = [
      makeStage({
        key: "parent",
        parallelBranches: [makeStage({ key: "sibling" }), branch]
      })
    ];
    assert.equal(findStageByKey(stages, "branch"), branch);
  });

  it("returns undefined when no stage matches", () => {
    assert.equal(findStageByKey([makeStage({ key: "a" })], "missing"), undefined);
  });
});

describe("findStageLogTarget", () => {
  it("returns undefined without a stage key", () => {
    assert.equal(findStageLogTarget([makeStage()], undefined), undefined);
  });

  it("returns the log target of the matching stage", () => {
    const target = makeTarget();
    const stages = [makeStage({ key: "with-log", logTarget: target })];
    assert.equal(findStageLogTarget(stages, "with-log"), target);
  });

  it("returns undefined when the matching stage has no log target", () => {
    assert.equal(findStageLogTarget([makeStage({ key: "no-log" })], "no-log"), undefined);
  });

  it("returns undefined when the stage key is unknown", () => {
    assert.equal(findStageLogTarget([makeStage({ key: "a" })], "missing"), undefined);
  });
});

describe("findDefaultPipelineStage", () => {
  const stages = [
    makeStage({ key: "checkout", statusClass: "success" }),
    makeStage({ key: "unstable", statusClass: "unstable" }),
    makeStage({ key: "tests", statusClass: "failure" }),
    makeStage({ key: "deploy", statusClass: "running" })
  ];

  it("prefers the first failed stage of a completed build", () => {
    assert.equal(findDefaultPipelineStage(stages, false)?.key, "tests");
  });

  it("prefers the running stage of a running build", () => {
    assert.equal(findDefaultPipelineStage(stages, true)?.key, "deploy");
  });

  it("falls back to unstable stages and has no default for clean runs", () => {
    assert.equal(findDefaultPipelineStage(stages.slice(0, 2), false)?.key, "unstable");
    assert.equal(findDefaultPipelineStage(stages.slice(0, 1), false), undefined);
  });
});
