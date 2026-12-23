import assert from "node:assert/strict";
import { describe, it, vi } from "vitest";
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
