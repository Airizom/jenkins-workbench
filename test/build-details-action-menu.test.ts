import assert from "node:assert/strict";
import { describe, it, vi } from "vitest";
import { type JenkinsBuildDetails, PIPELINE_RUN_CLASS } from "../src/jenkins/types";
import {
  buildActionMenu,
  retainedSelection,
  panelBuildActionTarget
} from "../src/panels/buildDetails/BuildDetailsActionTarget";
import { BuildDetailsPanelState } from "../src/panels/buildDetails/BuildDetailsPanelState";
import { buildActionMenuItems } from "../src/panels/buildDetails/webview/components/buildDetails/hero/buildActionMenu";

const environment = {
  scope: "workspace" as const,
  environmentId: "env",
  url: "https://example.com/jenkins/"
};
const jobUrl = `${environment.url}job/app/job/feature%252Fone/`;
const details = {
  number: 171,
  building: true,
  _class: PIPELINE_RUN_CLASS,
  url: "https://internal/job/app/job/feature%252Fone/171/"
};
function display(overrides: Partial<JenkinsBuildDetails> = {}, path = `${jobUrl}lastBuild/`) {
  const state = new BuildDetailsPanelState();
  state.resetForLoad(environment, path, "nonce");
  state.updateDetails({ ...details, ...overrides });
  return state;
}

describe("Build Details action menu", () => {
  it("preserves verification evidence for a numbered retry without exposing an actionable target", async () => {
    const url = `${jobUrl}171/`;
    const state = display(
      { timestamp: 1000, queueId: 17, building: false, result: "FAILURE" },
      url
    );
    state.rejectStatus();
    const retained = retainedSelection(state, url);
    assert.deepEqual(retained, {
      buildNumber: 171,
      timestamp: 1000,
      queueId: 17,
      completion: { result: "FAILURE" }
    });
    assert.deepEqual(buildActionMenu(state).actions, []);
    state.resetForLoad(environment, url, "retry", retained);
    await assert.rejects(
      state.readBuildDetails(async () => ({ ...details, timestamp: 2000, building: false })),
      /selected build/
    );
    await assert.rejects(
      state.readBuildDetails(async () => ({ ...details, queueId: 18, building: false })),
      /selected build/
    );
  });
  it("allows provisional results to change but invalidates a contradictory terminal result", () => {
    const state = display({ queueId: 54, result: "UNSTABLE" });
    const token = state.actionTargetToken;
    const terminal = { ...details, building: false, queueId: 54, result: "FAILURE" };
    state.updateDetails(terminal);
    assert.equal(state.actionTargetToken, token);
    assert.equal(panelBuildActionTarget(state)?.result, "FAILURE");
    state.updateDetails({ ...terminal, result: "SUCCESS" });
    assert.notEqual(state.actionTargetToken, token);
  });
  it("orders actions once and separates only populated groups", () => {
    const items = buildActionMenuItems(["revealBuild", "replay", "rebuild", "replay"], vi.fn());
    assert.deepEqual(
      items.map(({ id, separatorBefore }) => [id, separatorBefore]),
      [
        ["rebuild", false],
        ["replay", false],
        ["revealBuild", true]
      ]
    );
  });

  it("pins a permalink to its displayed run and groups the menu without invoking a workflow", () => {
    const state = display();
    const target = panelBuildActionTarget(state);
    assert.equal(target?.buildUrl, `${jobUrl}171/`);
    assert.equal(target?.jobUrl, jobUrl);
    assert.equal(target?.environment, environment);
    const run = vi.fn();
    const items = buildActionMenuItems(buildActionMenu(state).actions, run);
    assert.equal(run.mock.calls.length, 0);
    assert.deepEqual(
      items.map((i) => i.id),
      [
        "stop",
        "terminate",
        "kill",
        "rebuild",
        "rebuildWithChanges",
        "replay",
        "quickReplay",
        "localReplay",
        "jobHistory",
        "revealJob",
        "revealBuild",
        "keepForever",
        "editBuild",
        "deleteBuild"
      ]
    );
    assert.deepEqual(
      items.filter((i) => i.separatorBefore).map((i) => i.id),
      ["rebuild", "jobHistory", "revealJob", "keepForever"]
    );
    assert.equal(items.at(-1)?.disabled, true);
    assert.match(items.at(-1)?.label ?? "", /unavailable while running/);
    items[0].run();
    assert.deepEqual(run.mock.calls, [["stop"]]);
  });

  it.each([{ building: false }, { building: undefined, result: "SUCCESS" }])(
    "retains confirmed completion when a later response is partial %o",
    async (partial) => {
      const state = new BuildDetailsPanelState();
      state.resetForLoad(environment, `${jobUrl}171/`, "nonce", {
        buildNumber: 171,
        queueId: 54,
        completion: { result: "SUCCESS" }
      });
      const response = { ...details, queueId: 54, ...partial };
      await assert.rejects(
        state.readBuildDetails(async () => ({ ...response, result: "FAILURE" })),
        /selected build/
      );
      state.updateDetails(await state.readBuildDetails(async () => response));
      assert.equal(panelBuildActionTarget(state)?.result, "SUCCESS");
      assert.equal(panelBuildActionTarget(state)?.isBuilding, false);
      assert.equal(state.needsStatusPolling, partial.building === undefined);
    }
  );
  it.each([true, false])(
    "does not invalidate a prompt when polling confirms the selected queue (building %s)",
    (building) => {
      const state = new BuildDetailsPanelState();
      state.resetForLoad(environment, `${jobUrl}171/`, "nonce", { buildNumber: 171, queueId: 54 });
      state.updateDetails(details);
      const token = state.actionTargetToken;
      assert.equal(state.runTarget?.queueId, undefined);
      assert.equal(panelBuildActionTarget(state)?.queueId, 54);
      state.updateDetails({
        ...details,
        queueId: 54,
        building,
        result: building ? undefined : "SUCCESS"
      });
      assert.equal(state.actionTargetToken, token);
      assert.equal(state.runTarget?.queueId, 54);
      assert.equal(panelBuildActionTarget(state)?.queueId, 54);
      state.updateDetails({ ...details, queueId: 55, building });
      assert.notEqual(state.actionTargetToken, token);
    }
  );

  it("keeps the action queue constraint across a queue-less completion without inventing evidence", () => {
    const state = display({ queueId: 54 });
    const token = state.actionTargetToken;
    const terminal = { ...details, building: false, result: "SUCCESS" };
    state.updateDetails(terminal);
    assert.equal(state.actionTargetToken, token);
    assert.equal(state.terminalRun?.queueId, undefined);
    assert.equal(panelBuildActionTarget(state)?.queueId, 54);
    state.updateDetails({ ...terminal, queueId: 55 });
    assert.notEqual(state.actionTargetToken, token);
    assert.equal(panelBuildActionTarget(state)?.queueId, 55);
  });

  it.each(["SUCCESS", "FAILURE", "ABORTED", "UNSTABLE"])(
    "switches from running to %s without changing the run token",
    (result) => {
      const state = display();
      const token = state.actionTargetToken;
      state.updateDetails({ ...details, building: false, result, keepLog: true });
      const menu = buildActionMenu(state);
      assert.equal(menu.targetToken, token);
      assert.deepEqual(menu.actions, [
        "rebuild",
        "rebuildWithChanges",
        "replay",
        "quickReplay",
        "localReplay",
        "comparePrevious",
        "compareSuccessful",
        "compareWithBuild",
        "jobHistory",
        "revealJob",
        "revealBuild",
        "releaseKeep",
        "editBuild",
        "deleteBuild"
      ]);
      assert.equal(buildActionMenuItems(menu.actions, vi.fn())[0].separatorBefore, false);
    }
  );

  it("allows Jenkins to resolve unknown capabilities but hides Pipeline operations for freestyle", () => {
    const state = display({ _class: undefined });
    const unknown = buildActionMenu(state);
    state.updateDetails({ ...details, _class: "hudson.model.FreeStyleBuild" });
    const freestyle = buildActionMenu(state);
    assert.deepEqual(
      unknown.actions.filter((action) => !freestyle.actions.includes(action)),
      ["terminate", "kill", "replay", "quickReplay", "localReplay"]
    );
    assert.ok(freestyle.actions.includes("stop"));
  });

  it("omits tree actions for a matrix child that cannot be revealed", () => {
    const { actions } = buildActionMenu(display({}, `${environment.url}job/matrix/os=linux/171/`));
    assert.ok(actions.includes("rebuild"));
    assert.ok(!actions.includes("revealJob"));
    assert.ok(!actions.includes("revealBuild"));
  });

  it("rejects a numbered mismatch and retains build-only actions on opaque endpoints", () => {
    assert.deepEqual(buildActionMenu(display({}, `${jobUrl}172/`)).actions, []);
    const state = display({}, `${environment.url}plugin/run/171/`);
    assert.equal(panelBuildActionTarget(state)?.jobUrl, undefined);
    assert.deepEqual(buildActionMenu(state).actions, [
      "stop",
      "terminate",
      "kill",
      "rebuild",
      "replay",
      "quickReplay",
      "localReplay",
      "keepForever",
      "editBuild"
    ]);
    assert.equal(panelBuildActionTarget(display({ number: 0 }, `${jobUrl}0/`))?.buildNumber, 0);
  });
});
