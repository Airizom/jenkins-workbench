import assert from "node:assert/strict";
import { describe, it, vi } from "vitest";
import { toPipelineRun } from "../src/jenkins/pipeline/JenkinsPipelineAdapter";
import { buildPipelineStagesViewModel } from "../src/panels/buildDetails/BuildDetailsPipelineViewModel";
import { BuildDetailsDiagnosticConsoleSync } from "../src/panels/buildDetails/BuildDetailsDiagnosticConsoleSync";
import { buildInitialBuildDetailsViewModel } from "../src/panels/buildDetails/BuildDetailsInitialState";
import { BuildDetailsPanelController } from "../src/panels/buildDetails/BuildDetailsPanelController";
import { BuildDetailsPanelState } from "../src/panels/buildDetails/BuildDetailsPanelState";
import { BuildDetailsPanelView } from "../src/panels/buildDetails/BuildDetailsPanelView";
import type { BuildDetailsUpdateMessage } from "../src/panels/buildDetails/shared/BuildDetailsContracts";
import {
  buildDetailsReducer,
  buildInitialState
} from "../src/panels/buildDetails/webview/state/buildDetailsState";
import { LoadTokenTracker } from "../src/panels/shared/PanelRuntimeHelpers";

vi.mock("../src/panels/buildDetails/BuildDetailsConfig", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../src/panels/buildDetails/BuildDetailsConfig")>();
  return {
    ...actual,
    getBuildDetailsCoverageEnabled: () => true,
    getBuildDetailsRefreshIntervalMs: () => 5000
  };
});

const environment = {
  environmentId: "environment",
  scope: "workspace",
  url: "https://jenkins.example/"
} as const;
const buildUrl = "https://jenkins.example/job/example/1/";

function withControllerPrototype(fields: Record<string, unknown>): BuildDetailsPanelController {
  return Object.assign(Object.create(BuildDetailsPanelController.prototype), {
    relationships: { clear: vi.fn(), handleHidden: vi.fn() },
    ...fields
  });
}

function createDiagnosticConsoleSync(
  getConsoleTextProgressive: (...args: unknown[]) => Promise<{ text: string }>,
  changed: () => void,
  initialText = ""
): BuildDetailsDiagnosticConsoleSync {
  const sync = new BuildDetailsDiagnosticConsoleSync({
    maxConsoleChars: 100_000,
    getBackend: () => ({ getConsoleTextProgressive }) as never,
    getEnvironment: () => environment,
    getBuildUrl: () => buildUrl,
    getLoadToken: () => 3,
    isLoadTokenCurrent: (token) => token === 3,
    onTextChanged: changed
  });
  sync.setText(initialText);
  return sync;
}

describe("BuildDetailsPanelController", () => {
  it("reuses delivered test rows until the report, source availability, run or document changes", () => {
    const messages: BuildDetailsUpdateMessage[] = [];
    const view = new BuildDetailsPanelView(
      {
        visible: true,
        webview: {
          postMessage: (message: BuildDetailsUpdateMessage) => {
            messages.push(message);
            return Promise.resolve(true);
          }
        }
      } as never,
      {} as never
    );
    const state = new BuildDetailsPanelState();
    state.resetForLoad(environment, buildUrl, "load");
    state.updateDetails({ number: 1, url: buildUrl, building: false, queueId: 1 });
    const report = {
      totalCount: 1,
      suites: [{ cases: [{ name: "checkout", className: "CheckoutTest", status: "PASSED" }] }]
    };
    state.setTestReport(report);
    const canOpenSource = vi.fn(() => true);
    const initial = buildInitialState(
      buildInitialBuildDetailsViewModel(state, { errors: [] }, undefined)
    );
    view.postStateUpdate(state, { canOpenSource });
    const first = buildDetailsReducer(initial, { type: "updateDetails", payload: messages[0] });
    state.setTestResultsLoading(true);
    view.postStateUpdate(state, { canOpenSource });
    assert.equal(messages[1].reuseTestItems, true);
    assert.deepEqual(messages[1].testState.results.items, []);
    assert.equal(canOpenSource.mock.calls.length, 1);
    const next = buildDetailsReducer(first, { type: "updateDetails", payload: messages[1] });
    assert.equal(next.testState.results.items, first.testState.results.items);
    assert.equal(next.testState.results.loading, true);
    view.postStateUpdate(state, { forceFull: true, canOpenSource });
    view.postStateUpdate(state);
    state.setTestReport(report, { logsIncluded: true });
    view.postStateUpdate(state);
    state.updateDetails({ number: 1, url: buildUrl, building: false, queueId: 2 });
    state.setTestReport(report, { logsIncluded: true });
    view.postStateUpdate(state);
    for (const update of messages.slice(2)) assert.equal(update.testState.results.items.length, 1);
    assert.equal(messages[3].testState.results.items[0].canOpenSource, false);
  });

  it("renders test cases that finished loading before the initial webview was ready", () => {
    const state = new BuildDetailsPanelState();
    state.setTestReport({
      totalCount: 1,
      suites: [{ cases: [{ name: "checkout", status: "PASSED" }] }]
    });
    const model = buildInitialBuildDetailsViewModel(state, { errors: [] }, undefined);
    assert.equal(model.testState.summary.hasDetailedResults, true);
    assert.equal(model.testState.results.items[0]?.name, "checkout");
  });

  it.each([buildUrl, buildUrl.replace("/1/", "/lastBuild/")])(
    "preserves only numbered selection evidence on Retry for %s",
    async (url) => {
      const state = new BuildDetailsPanelState();
      state.resetForLoad(environment, url, "load");
      state.updateDetails({ number: 1, url: buildUrl, building: false, result: "SUCCESS" });
      state.retainActionQueueId(54);
      state.rejectStatus();
      const load = vi.fn();
      await withControllerPrototype({ state, backend: {}, load }).refreshBuildDetails();
      assert.deepEqual(
        load.mock.calls[0][3]?.selectedRun,
        url === buildUrl
          ? { buildNumber: 1, queueId: 54, completion: { result: "SUCCESS" } }
          : undefined
      );
    }
  );
  it("retries build details through a full load", async () => {
    const backend = {};
    const environment = { id: "environment" };
    const options = { label: "Build", panelState: { selectedTab: "console" } };
    const load = vi.fn().mockResolvedValue({ status: "ok" });
    const controller = {
      backend,
      state: {
        environment,
        currentBuildUrl: "https://jenkins.example/job/example/1/"
      },
      load
    } as unknown as BuildDetailsPanelController;

    await BuildDetailsPanelController.prototype.refreshBuildDetails.call(controller, options);

    assert.deepEqual(load.mock.calls, [
      [backend, environment, "https://jenkins.example/job/example/1/", options]
    ]);
  });

  it("does not render or activate runtime work when disposed before the initial load resolves", async () => {
    let resolveInitial: (state: unknown) => void = () => undefined;
    const loadInitial = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveInitial = resolve;
        })
    );
    const pollingController = { loadInitial, dispose: vi.fn(), start: vi.fn() };
    const pipelineNodeLogManager = { dispose: vi.fn() };
    const loadTokenTracker = new LoadTokenTracker();
    const applyInitialStateAndRender = vi.fn();
    const activateInitialRuntime = vi.fn(async () => undefined);
    const controller = withControllerPrototype({
      loadTokenTracker,
      state: { currentNonce: "nonce" },
      view: { resolveAssetsAndRenderLoading: vi.fn(() => ({ scriptUri: "", styleUris: [] })) },
      runtime: { dispose: vi.fn() },
      loadTracker: { resetLoadingRequests: vi.fn() },
      diagnosticConsoleSync: { dispose: vi.fn() },
      prepareLoad: vi.fn(() => loadTokenTracker.next()),
      createPipelineNodeLogManager: vi.fn(() => pipelineNodeLogManager),
      createPollingController: vi.fn(() => pollingController),
      applyInitialStateAndRender,
      activateInitialRuntime
    });

    const loadPromise = BuildDetailsPanelController.prototype.load.call(
      controller,
      {} as never,
      environment as never,
      buildUrl
    );
    assert.equal(loadInitial.mock.calls.length, 1);

    BuildDetailsPanelController.prototype.dispose.call(controller);
    resolveInitial({ details: { building: true }, errors: [] });
    const result = await loadPromise;

    assert.deepEqual(result, { status: "ok" });
    assert.equal(applyInitialStateAndRender.mock.calls.length, 0);
    assert.equal(activateInitialRuntime.mock.calls.length, 0);
    assert.equal(pollingController.dispose.mock.calls.length, 1);
    assert.equal(pipelineNodeLogManager.dispose.mock.calls.length, 1);
  });

  it("invalidates retained parameters before waiting for Jenkins on reveal after policy changes", async () => {
    let visible = false;
    const postStateUpdate = vi.fn();
    const controller = withControllerPrototype({
      inspection: { clear: vi.fn() },
      state: { currentDetails: { number: 1 } },
      loadTokenTracker: new LoadTokenTracker(),
      runtime: {
        postStateUpdate,
        handlePanelVisible: async () => {
          assert.deepEqual(postStateUpdate.mock.calls, [[true]]);
          return false;
        }
      },
      view: { isVisible: () => visible },
      loadTracker: { beginLoading: vi.fn(() => 1), endLoading: vi.fn() }
    });
    controller.resetInspection();
    assert.equal(postStateUpdate.mock.calls.length, 0);
    visible = true;
    await controller.handlePanelVisible();
  });

  it("keeps node logs paused when the panel is hidden during the visibility refresh", async () => {
    let resolveVisible: (stillVisible: boolean) => void = () => undefined;
    const runtime = {
      handlePanelVisible: vi.fn(
        () =>
          new Promise<boolean>((resolve) => {
            resolveVisible = resolve;
          })
      ),
      handlePanelHidden: vi.fn()
    };
    const pipelineNodeLogManager = { pause: vi.fn(), resume: vi.fn() };
    let visible = true;
    const controller = withControllerPrototype({
      loadTokenTracker: new LoadTokenTracker(),
      runtime,
      pipelineNodeLogManager,
      view: { isVisible: () => visible },
      loadTracker: { beginLoading: vi.fn(() => 1), endLoading: vi.fn() }
    });

    const visiblePromise =
      BuildDetailsPanelController.prototype.handlePanelVisible.call(controller);
    visible = false;
    BuildDetailsPanelController.prototype.handlePanelHidden.call(controller);
    resolveVisible(false);
    await visiblePromise;

    assert.equal(pipelineNodeLogManager.pause.mock.calls.length, 1);
    assert.equal(pipelineNodeLogManager.resume.mock.calls.length, 0);
    assert.equal(runtime.handlePanelHidden.mock.calls.length, 1);
  });

  it("resumes node logs when the panel stays visible through the visibility refresh", async () => {
    const runtime = {
      handlePanelVisible: vi.fn(async () => true),
      handlePanelHidden: vi.fn()
    };
    const pipelineNodeLogManager = { pause: vi.fn(), resume: vi.fn() };
    const controller = withControllerPrototype({
      loadTokenTracker: new LoadTokenTracker(),
      runtime,
      pipelineNodeLogManager,
      view: { isVisible: () => true },
      loadTracker: { beginLoading: vi.fn(() => 1), endLoading: vi.fn() }
    });

    await BuildDetailsPanelController.prototype.handlePanelVisible.call(controller);

    assert.equal(pipelineNodeLogManager.resume.mock.calls.length, 1);
  });

  it.each([undefined, { buildNumber: 1, queueId: 17 }])(
    "retries a failed initial details request with selection %o",
    async (selection) => {
      vi.useFakeTimers();
      try {
        const loadTokenTracker = new LoadTokenTracker();
        const token = loadTokenTracker.next();
        const state = new BuildDetailsPanelState();
        state.resetForLoad(environment, buildUrl, "nonce", selection);
        await assert.rejects(
          state.readBuildDetails(async () => {
            throw new Error("connection reset");
          }),
          /connection reset/
        );
        state.applyInitialState(
          { errors: ["Build details: connection reset"] },
          undefined,
          "Pipeline stages: unavailable"
        );
        const details = { number: 1, url: buildUrl, building: false, result: "SUCCESS" };
        const refreshBuildStatus = vi.fn(async (): Promise<void> => {
          if (refreshBuildStatus.mock.calls.length === 1) {
            if (selection)
              await assert.rejects(
                state.readBuildDetails(async () => ({ ...details, queueId: 18 })),
                /selected build/
              );
            assert.equal(state.runTarget, undefined);
            return;
          }
          state.updateDetails(await state.readBuildDetails(async () => details));
        });
        const loadTerminalReports = vi.fn(async () => undefined);
        const postErrors = vi.fn();
        const controller = withControllerPrototype({
          loadTokenTracker,
          state,
          view: { isVisible: () => true, postErrors },
          runtime: { refreshBuildStatus, loadTerminalReports },
          pollingController: { start: vi.fn() }
        });
        const activate = (
          BuildDetailsPanelController.prototype as unknown as {
            activateInitialRuntime: (
              details: unknown,
              workflowError: unknown,
              token: number
            ) => Promise<void>;
          }
        ).activateInitialRuntime;

        await activate.call(controller, undefined, undefined, token);
        assert.equal(refreshBuildStatus.mock.calls.length, 0);

        await vi.advanceTimersByTimeAsync(5000);
        assert.equal(refreshBuildStatus.mock.calls.length, 1);
        assert.equal(loadTerminalReports.mock.calls.length, 0);

        await vi.advanceTimersByTimeAsync(5000);
        assert.equal(refreshBuildStatus.mock.calls.length, 2);
        assert.deepEqual(state.currentDetails, details);
        assert.equal(state.actionRun?.queueId, selection?.queueId);
        assert.equal(state.pendingSelection, undefined);
        assert.deepEqual(state.currentErrors, ["Pipeline stages: unavailable"]);
        assert.deepEqual(postErrors.mock.calls, [[["Pipeline stages: unavailable"]]]);
        assert.deepEqual(loadTerminalReports.mock.calls, [[token]]);

        await vi.advanceTimersByTimeAsync(30000);
        assert.equal(refreshBuildStatus.mock.calls.length, 2);
      } finally {
        vi.useRealTimers();
      }
    }
  );

  it("bounds initial status retries and stops them when the load is superseded", async () => {
    vi.useFakeTimers();
    try {
      const loadTokenTracker = new LoadTokenTracker();
      const token = loadTokenTracker.next();
      const state = new BuildDetailsPanelState();
      state.resetForLoad(environment, buildUrl, "nonce");
      const refreshBuildStatus = vi.fn(async () => undefined);
      const controller = withControllerPrototype({
        loadTokenTracker,
        state,
        view: { isVisible: () => true, postErrors: vi.fn() },
        runtime: { refreshBuildStatus }
      });
      const activate = (
        BuildDetailsPanelController.prototype as unknown as {
          activateInitialRuntime: (
            details: unknown,
            workflowError: unknown,
            token: number
          ) => Promise<void>;
        }
      ).activateInitialRuntime;

      await activate.call(controller, undefined, undefined, token);
      await vi.advanceTimersByTimeAsync(5000 * 10);
      assert.equal(refreshBuildStatus.mock.calls.length, 5);

      await activate.call(controller, undefined, undefined, token);
      loadTokenTracker.next();
      await vi.advanceTimersByTimeAsync(5000 * 10);
      assert.equal(refreshBuildStatus.mock.calls.length, 5);
    } finally {
      vi.useRealTimers();
    }
  });

  it("propagates a diagnostic sync rejection and runs the queued append", async () => {
    const changed = vi.fn().mockImplementationOnce(() => {
      throw new Error("notification failed");
    });
    const sync = createDiagnosticConsoleSync(async () => ({ text: "tail" }), changed);
    const first = sync.sync({ start: 0, end: 0 });
    const range = { start: 0, end: 4 };
    const next = sync.sync(range, range);

    await assert.rejects(first, /notification failed/);
    await next;
    assert.equal(sync.getText(), "tail");
  });

  it("refreshes the exact raw console byte window used for HTML diagnostic offsets", async () => {
    const changed = vi.fn();
    const getConsoleTextProgressive = vi.fn(async () => ({ text: "new HTML-backed text" }));
    const sync = createDiagnosticConsoleSync(getConsoleTextProgressive, changed, "old text");

    await sync.sync({ start: 7, end: 29 });

    assert.equal(sync.getText(), "new HTML-backed text");
    assert.deepEqual(getConsoleTextProgressive.mock.calls, [[environment, buildUrl, 7, 22]]);
    assert.equal(changed.mock.calls.length, 1);
  });

  it("fetches and appends only the new raw text bytes for HTML append updates", async () => {
    const changed = vi.fn();
    const getConsoleTextProgressive = vi.fn(async () => ({ text: "tail" }));
    const sync = createDiagnosticConsoleSync(getConsoleTextProgressive, changed, "seed");

    await sync.sync({ start: 0, end: 8 }, { start: 4, end: 8 });

    assert.equal(sync.getText(), "seedtail");
    assert.deepEqual(getConsoleTextProgressive.mock.calls, [[environment, buildUrl, 4, 4]]);
    assert.equal(changed.mock.calls.length, 1);
  });

  it("ignores empty console appends and clears text once on an empty replacement", async () => {
    const changed = vi.fn();
    const getConsoleTextProgressive = vi.fn();
    const sync = createDiagnosticConsoleSync(getConsoleTextProgressive, changed, "seed");

    await sync.sync({ start: 0, end: 4 }, { start: 4, end: 4 });
    assert.equal(sync.getText(), "seed");
    assert.equal(changed.mock.calls.length, 0);

    await sync.sync({ start: 0, end: 0 });
    assert.equal(sync.getText(), "");
    assert.equal(changed.mock.calls.length, 1);
    assert.equal(getConsoleTextProgressive.mock.calls.length, 0);
  });

  it("clears diagnostic console offsets when current HTML text synchronization fails", async () => {
    const changed = vi.fn();
    const getConsoleTextProgressive = async (): Promise<{ text: string }> => {
      throw new Error("console text unavailable");
    };
    const sync = createDiagnosticConsoleSync(
      getConsoleTextProgressive,
      changed,
      "stale HTML-backed text"
    );

    await sync.sync({ start: 20, end: 40 });

    assert.equal(sync.getText(), "");
    assert.equal(changed.mock.calls.length, 1);
  });

  it("drops webview messages after disposal, such as a completion posted after delete", () => {
    const postMessage = vi.fn();
    const controller = withControllerPrototype({
      view: { postMessage },
      loadTokenTracker: new LoadTokenTracker(),
      runtime: { dispose: vi.fn() },
      diagnosticConsoleSync: { dispose: vi.fn() },
      loadTracker: { resetLoadingRequests: vi.fn() }
    });

    controller.postMessage({
      type: "buildActionComplete",
      requestId: "id",
      loadToken: 1,
      targetToken: 2
    });
    controller.dispose();
    controller.postMessage({
      type: "buildActionComplete",
      requestId: "id",
      loadToken: 1,
      targetToken: 2
    });

    assert.deepEqual(postMessage.mock.calls, [
      [{ type: "buildActionComplete", requestId: "id", loadToken: 1, targetToken: 2 }]
    ]);
  });
});

it("binds a linked stage on the first verified response after a status retry", () => {
  const state = new BuildDetailsPanelState();
  state.resetForLoad(environment, buildUrl, "load");
  const initial = buildInitialState(
    buildInitialBuildDetailsViewModel(state, { errors: [] }, undefined)
  );
  assert.equal(initial.initialRunToken, undefined);
  const messages: BuildDetailsUpdateMessage[] = [];
  const view = new BuildDetailsPanelView(
    {
      visible: true,
      webview: {
        postMessage(message: BuildDetailsUpdateMessage) {
          messages.push(message);
          return Promise.resolve(true);
        }
      }
    } as never,
    {} as never
  );
  const details = { number: 1, url: buildUrl, building: false, queueId: 1 };
  state.updateDetails(details);
  view.postStateUpdate(state);
  const retry = buildDetailsReducer(initial, { type: "updateDetails", payload: messages[0] });
  assert.equal(retry.initialRunToken, state.actionTargetToken);
  assert.notEqual(retry.initialRunToken, initial.actionMenu?.targetToken);
  state.updateDetails({ ...details, queueId: 2 });
  view.postStateUpdate(state);
  const replacement = buildDetailsReducer(retry, { type: "updateDetails", payload: messages[1] });
  assert.equal(replacement.initialRunToken, retry.initialRunToken);
  assert.notEqual(replacement.initialRunToken, replacement.actionMenu?.targetToken);
});

it.each(["replacement", "conflict", "linked conflict"])(
  "retires node logs and their cached content on run %s",
  (event) => {
    const state: BuildDetailsPanelState = new BuildDetailsPanelState(() =>
      (controller as unknown as { handleStatusRejected(): void }).handleStatusRejected()
    );
    const linked = event === "linked conflict";
    state.resetForLoad(
      environment,
      buildUrl,
      "load",
      linked ? { buildNumber: 1, queueId: 1, requireQueueId: true } : undefined
    );
    const details = { number: 1, url: buildUrl, building: false, queueId: 1 };
    state.updateDetails(details);
    const postStateUpdate = vi.fn(() => [state.awaitingVerification, state.actionTargetToken]);
    const logTargetToken = state.actionTargetToken;
    const old = { dispose: vi.fn() };
    const postMessage = vi.fn();
    const create = vi.fn(() => ({ resume: vi.fn(), clear: vi.fn() }));
    const controller = withControllerPrototype({
      state,
      logTargetToken,
      pipelineNodeLogManager: old,
      backend: {},
      createPipelineNodeLogManager: create,
      runtime: { postStateUpdate },
      view: { postMessage, postErrors: vi.fn() },
      relationships: { updateUpstream: vi.fn() }
    });
    const replacement = { ...details, queueId: 2 };
    if (event !== "replacement") state.rejectStatus();
    else {
      state.updateDetails(replacement);
      (
        controller as unknown as { handleBuildDetailsChanged(value: typeof details): void }
      ).handleBuildDetailsChanged(replacement);
    }
    assert.notEqual(state.actionTargetToken, logTargetToken);
    if (linked)
      assert.deepEqual(postStateUpdate.mock.results[0].value, [true, state.actionTargetToken]);
    assert.equal(old.dispose.mock.calls.length, 1);
    assert.equal(create.mock.calls.length, 1);
    assert.equal(postMessage.mock.calls[0][0].type, "setPipelineNodeLog");
    assert.equal(postMessage.mock.calls[0][0].log.target, undefined);
  }
);

it("blocks dispatch of a stage log whose step belongs to another nested step", () => {
  const state = new BuildDetailsPanelState();
  state.resetForLoad(environment, buildUrl, "load", {
    buildNumber: 1,
    queueId: 17,
    requireQueueId: true
  });
  state.updateDetails({ number: 1, url: buildUrl, building: false, queueId: 17 });
  state.setPipelineRun(
    toPipelineRun({
      stages: [
        { id: "1", name: "Deploy", steps: [{ id: "10" }] },
        { id: "2", name: "Test", steps: [{ id: "20", steps: [{ id: "10" }] }] }
      ]
    })
  );
  const selectTarget = vi.fn();
  const postErrors = vi.fn();
  const controller = withControllerPrototype({
    state,
    pipelineNodeLogManager: { selectTarget, clear: vi.fn() },
    view: { postMessage: vi.fn(), postErrors }
  });
  for (const [name, nodeId] of [
    ["Deploy", "1"],
    ["Test", "2"]
  ]) {
    controller.selectPipelineLogTarget({
      kind: "stage",
      nodeId,
      name,
      key: `deeplink::stage::${nodeId}`
    });
  }
  assert.equal(selectTarget.mock.calls.length, 0);
  assert.equal(postErrors.mock.calls.length, 2);
});

it("publishes revocation if verification fails after closing the log", async () => {
  const state: BuildDetailsPanelState = new BuildDetailsPanelState(() =>
    (controller as unknown as { handleStatusRejected(): void }).handleStatusRejected()
  );
  state.resetForLoad(environment, buildUrl, "load", {
    buildNumber: 1,
    queueId: 17,
    requireQueueId: true
  });
  state.updateDetails({ number: 1, url: buildUrl, building: false, queueId: 17 });
  const postStateUpdate = vi.fn(() => [state.awaitingVerification, state.actionTargetToken]);
  const controller = withControllerPrototype({
    state,
    logTargetToken: state.actionTargetToken,
    view: { postMessage: vi.fn() },
    runtime: { postStateUpdate }
  });
  const pending = state.readBuildDetails(async () => {
    throw new Error("offline");
  });
  controller.clearPipelineLogTarget();
  await assert.rejects(pending, /offline/);
  assert.deepEqual(postStateUpdate.mock.results[0].value, [true, state.actionTargetToken]);
});

it.each([true, false])(
  "requires fresh evidence after confirming a stage link (active log %s)",
  async (active) => {
    const rejected = vi.fn();
    const state = new BuildDetailsPanelState(rejected);
    state.resetForLoad(environment, buildUrl, "load", {
      buildNumber: 1,
      queueId: 17,
      requireQueueId: true
    });
    const details = { number: 1, url: buildUrl, building: false, result: "SUCCESS" };
    state.updateDetails(await state.readBuildDetails(async () => ({ ...details, queueId: 17 })));
    assert.equal(state.pendingSelection, undefined);
    if (active)
      state.setPipelineNodeLog({
        target: { kind: "stage", key: "test", nodeId: "2", name: "Test" },
        text: "",
        loading: true,
        truncated: false
      });
    const token = state.actionTargetToken;
    await assert.rejects(
      state.readBuildDetails(async () => details),
      /conflicting run/
    );
    assert.equal(state.awaitingVerification, true);
    assert.notEqual(state.actionTargetToken, token);
    assert.equal(rejected.mock.calls.length, 1);
  }
);

it.each([
  { hide: true, retain: true, change: false },
  { hide: true, retain: false, change: false },
  { hide: false, retain: false, change: false },
  { hide: false, retain: false, change: false, duplicate: true },
  { hide: true, retain: true, change: true },
  { hide: true, retain: false, change: true }
])(
  "revalidates the latest stage against the refreshed tree %o",
  async ({ hide, retain, change, duplicate }) => {
    const state = new BuildDetailsPanelState();
    state.resetForLoad(environment, buildUrl, "load", {
      buildNumber: 1,
      queueId: 17,
      requireQueueId: true
    });
    const details = { number: 1, url: buildUrl, building: false, result: "SUCCESS", queueId: 17 };
    state.updateDetails(details);
    const stage = { name: "Test", id: "2", status: "SUCCESS" };
    const compile = { name: "Compile", id: "1", status: "SUCCESS" };
    const run = toPipelineRun({ stages: [stage, compile] });
    state.setPipelineRun(run);
    const target = buildPipelineStagesViewModel(run)[0].logTarget;
    state.setPipelineNodeLog({ target, text: "", loading: true, truncated: false });
    const old = { dispose: vi.fn(), resume: vi.fn() };
    const next = { selectTarget: vi.fn(), clear: vi.fn() };
    const postErrors = vi.fn();
    const controller = withControllerPrototype({
      state,
      logTargetToken: state.actionTargetToken,
      loadTokenTracker: new LoadTokenTracker(),
      backend: {},
      pipelineNodeLogManager: old,
      createPipelineNodeLogManager: () => next,
      view: { isVisible: () => true, postMessage: vi.fn(), postErrors },
      loadTracker: { beginLoading: vi.fn(() => 1), endLoading: vi.fn() },
      runtime: {
        handlePanelHidden: vi.fn(),
        handlePanelVisible: async () => {
          state.updateDetails(await state.readBuildDetails(async () => ({ ...details })));
          state.setPipelineRun(
            toPipelineRun({
              stages: duplicate
                ? [stage, { ...compile, id: stage.id }]
                : retain
                  ? [stage, compile]
                  : change
                    ? [stage]
                    : [compile]
            })
          );
          return true;
        }
      }
    });
    if (hide) controller.handlePanelHidden();
    const refresh = controller.handlePanelVisible();
    if (change) {
      const requested = buildPipelineStagesViewModel(run)[1].logTarget;
      assert.ok(requested);
      controller.selectPipelineLogTarget(requested);
    }
    assert.equal(old.dispose.mock.calls.length, 1);
    await refresh;
    assert.equal(old.resume.mock.calls.length, 0);
    assert.equal(next.selectTarget.mock.calls.length, retain ? 1 : 0);
    if (retain) assert.equal(next.selectTarget.mock.calls[0][0].nodeId, change ? "1" : "2");
    else {
      assert.equal(state.pipelineNodeLog.target, undefined);
      assert.match(postErrors.mock.calls[0][0].join(" "), /unavailable/);
    }
  }
);

it("dispatches a recovered linked target after an unsuccessful reveal and automatic retry", async () => {
  const state = new BuildDetailsPanelState();
  state.resetForLoad(environment, buildUrl, "load", {
    buildNumber: 1,
    queueId: 17,
    requireQueueId: true
  });
  const outage = async () => {
    throw new Error("Unavailable");
  };
  await assert.rejects(state.readBuildDetails(outage));
  const selectTarget = vi.fn();
  const controller = withControllerPrototype({
    state,
    backend: {},
    loadTokenTracker: new LoadTokenTracker(),
    loadTracker: { beginLoading: () => 1, endLoading: vi.fn() },
    view: { isVisible: () => true, postMessage: vi.fn() },
    pipelineNodeLogManager: { dispose: vi.fn() },
    createPipelineNodeLogManager: () => ({ selectTarget }),
    runtime: {
      handlePanelHidden: vi.fn(),
      handlePanelVisible: async () => {
        await assert.rejects(state.readBuildDetails(outage));
        return false;
      }
    }
  });
  controller.handlePanelHidden();
  await controller.handlePanelVisible();
  assert.ok(state.awaitingVerification);
  state.updateDetails(
    await state.readBuildDetails(async () => ({
      number: 1,
      url: buildUrl,
      queueId: 17,
      building: false
    }))
  );
  state.setPipelineRun(toPipelineRun({ stages: [{ name: "Test", id: "2", status: "SUCCESS" }] }));
  controller.selectPipelineLogTarget({
    kind: "stage",
    name: "Test",
    nodeId: "2",
    key: "deeplink::stage::2"
  });
  assert.equal(selectTarget.mock.calls.length, 1);
  assert.equal(selectTarget.mock.calls[0][0].nodeId, "2");
});

it.each([
  { evidence: { queueId: 17, requireQueueId: true }, conflict: false },
  { evidence: { timestamp: 1000, requireTimestamp: true }, conflict: false },
  { evidence: { queueId: 17, requireQueueId: true }, conflict: true },
  { evidence: undefined, conflict: true },
  { evidence: undefined, conflict: false }
])(
  "prevents child log reads across reused runs and conflicting node ownership for %o",
  async ({ evidence, conflict }) => {
    const { createBuildDetailsPipelineNodeLogManager } = await import(
      "../src/panels/buildDetails/BuildDetailsLoadCollaborators"
    );
    vi.useFakeTimers();
    try {
      const details = {
        number: 1,
        url: buildUrl,
        building: false,
        result: "SUCCESS",
        queueId: 17,
        timestamp: 1000
      };
      const getBuildDetails = vi
        .fn()
        .mockResolvedValueOnce(details)
        .mockResolvedValue({ ...details, queueId: 18 });
      const getFlowNodeLog = vi.fn(async () => ({
        text: "first run",
        nodeStatus: "SUCCESS",
        hasMore: false
      }));
      const state: BuildDetailsPanelState = new BuildDetailsPanelState(() => manager.dispose());
      const url = evidence ? buildUrl : buildUrl.replace("/1/", "/lastBuild/");
      state.resetForLoad(
        environment,
        url,
        "load",
        evidence && { buildNumber: 1, ...evidence },
        true
      );
      state.updateDetails(details);
      assert.equal(state.linkedPipelineRun?.queueId, 17);
      state.setPipelineRun(
        toPipelineRun({
          stages: [
            { id: "stage", name: "Test", status: "SUCCESS" },
            { id: conflict ? "1" : "other", name: "Other", status: "SUCCESS" }
          ]
        })
      );
      const manager = createBuildDetailsPipelineNodeLogManager(
        {
          environment,
          buildUrl: url,
          backend: {
            status: { getBuildDetails },
            console: {
              getFlowNodeLog,
              getFlowNodeDetails: async () => ({
                id: "stage",
                status: "SUCCESS",
                stageFlowNodes: Array.from({ length: 7 }, (_, i) => ({ id: String(i + 1) }))
              })
            }
          } as never
        },
        state,
        { postMessage: vi.fn(), getActiveLog: () => undefined }
      );
      const target = buildPipelineStagesViewModel(state.currentPipelineRun)[0].logTarget;
      assert.ok(target);
      manager.selectTarget(target);
      await vi.advanceTimersByTimeAsync(0);
      assert.equal(getBuildDetails.mock.calls[0][1], buildUrl);
      if (conflict) {
        assert.equal(getFlowNodeLog.mock.calls.length, 0);
        assert.match(state.pipelineNodeLog.error ?? "", /conflicting pipeline nodes/);
        manager.dispose();
        return;
      }
      assert.equal(getFlowNodeLog.mock.calls.length, 6);
      for (const call of getFlowNodeLog.mock.calls) assert.equal((call as unknown[])[1], buildUrl);
      await vi.advanceTimersToNextTimerAsync();
      assert.equal(getBuildDetails.mock.calls.length, 2);
      assert.equal(getFlowNodeLog.mock.calls.length, 6);
      assert.equal(state.awaitingVerification, true);
      assert.equal(vi.getTimerCount(), 0);
    } finally {
      vi.useRealTimers();
    }
  }
);

it("explains an explicit URI without verifiable Jenkins run evidence", () => {
  const state = new BuildDetailsPanelState();
  state.resetForLoad(environment, buildUrl, "load", undefined, true);
  state.updateDetails({ number: 1, url: buildUrl, building: false });
  state.setPipelineRun(
    toPipelineRun({ stages: [{ id: "stage", name: "Test", status: "SUCCESS" }] })
  );
  const createPipelineNodeLogManager = vi.fn();
  const postErrors = vi.fn();
  const controller = withControllerPrototype({
    state,
    createPipelineNodeLogManager,
    runtime: { postStateUpdate: vi.fn() },
    embeddedConsole: {},
    readyDocuments: new Set(),
    pollingController: { setConsoleReady: vi.fn(), withConsoleSnapshot: vi.fn() },
    loadTokenTracker: new LoadTokenTracker(),
    view: { postMessage: vi.fn(), postErrors }
  });
  controller.selectPipelineLogTarget({
    key: "deeplink::stage::stage",
    nodeId: "stage",
    name: "Test",
    kind: "stage"
  });
  assert.equal(createPipelineNodeLogManager.mock.calls.length, 0);
  assert.match(postErrors.mock.calls[0][0].join(" "), /unavailable/);
  assert.equal(controller.handleWebviewReady(0, "document"), true);
  assert.match(postErrors.mock.calls.at(-1)?.[0].join(" "), /unavailable/);
  state.setBaseErrors(["Another warning"]);
  state.updateErrors();
  assert.ok(state.currentErrors.some((message) => message.includes("unavailable")));
  state.retainActionQueueId(17);
  const selectTarget = vi.fn();
  Object.assign(controller, { pipelineNodeLogManager: { selectTarget } });
  const target = buildPipelineStagesViewModel(state.currentPipelineRun)[0].logTarget;
  assert.ok(target);
  controller.selectPipelineLogTarget(target);
  assert.equal(selectTarget.mock.calls.length, 1);
  assert.deepEqual(postErrors.mock.calls.at(-1)?.[0], ["Another warning"]);
  state.setLinkedLogError("unavailable");
  state.resetForLoad(environment, buildUrl, "next");
  assert.deepEqual(state.currentErrors, []);
});
