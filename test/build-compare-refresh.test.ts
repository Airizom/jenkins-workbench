import { BuildParameterHistory } from "../src/shared/build/BuildParameterHistory";
import assert from "node:assert/strict";
import * as vscode from "vscode";
import { afterEach, describe, it, vi } from "vitest";
import type { JenkinsEnvironmentRef } from "../src/jenkins/JenkinsEnvironmentRef";
import type { JenkinsBuildDetails } from "../src/jenkins/types";
import type {
  BuildComparePanelLaunchRequest,
  BuildComparePanelLauncherOptions
} from "../src/panels/BuildComparePanelLauncher";
import {
  authorizeHistoryOwner,
  restoreComparison
} from "../src/panels/buildCompare/BuildCompareRestore";
import { BuildComparePanel } from "../src/panels/BuildComparePanel";
import type { BuildCompareOptions } from "../src/panels/buildCompare/BuildCompareOptions";
import { BuildComparePanelController } from "../src/panels/buildCompare/BuildComparePanelController";
import {
  BuildComparePanelView,
  renderBuildCompareLoadErrorHtml
} from "../src/panels/buildCompare/BuildComparePanelView";
import type { BuildCompareOutgoingMessage } from "../src/panels/buildCompare/shared/BuildComparePanelMessages";
import {
  createBuildComparePanelState,
  isBuildComparePanelState
} from "../src/panels/buildCompare/shared/BuildComparePanelWebviewState";
import type { BuildInspectionBackend } from "../src/panels/shared/backend/BuildInspectionBackend";

const ENVIRONMENT: JenkinsEnvironmentRef = {
  environmentId: "env-1",
  scope: "global",
  url: "https://jenkins.example/"
};
const BASELINE_URL = "https://jenkins.example/job/web-app/job/main/1/";
const TARGET_URL = "https://jenkins.example/job/web-app/job/main/2/";
const OPTIONS: BuildCompareOptions = {
  console: { maxBytes: 1024, maxLines: 100 },
  parameterRedaction: { allowList: [], denyList: [], maskPatterns: [], maskValue: "***" }
};

function createPanel() {
  const posted: unknown[] = [];
  let html = "";
  const panel = {
    title: "",
    webview: {
      cspSource: "vscode-resource:",
      get html() {
        return html;
      },
      set html(value: string) {
        html = value;
      },
      postMessage: async (message: unknown) => {
        posted.push(message);
        return true;
      }
    }
  };
  return { panel: panel as unknown as vscode.WebviewPanel, posted, getHtml: () => html };
}

function createBackend(failDetails: () => boolean): BuildInspectionBackend {
  return {
    status: {
      getBuildDetails: async (_environment: JenkinsEnvironmentRef, buildUrl: string) => {
        if (failDetails()) {
          throw new Error("HTTP 503");
        }
        const number = buildUrl === BASELINE_URL ? 1 : 2;
        return {
          number,
          url: buildUrl,
          fullDisplayName: `web-app » main #${number}`
        } satisfies JenkinsBuildDetails;
      },
      getWorkflowRun: async () => undefined
    },
    tests: { getTestReport: async () => undefined },
    console: {
      getConsoleTextProgressive: async () => ({
        text: "",
        textSize: 0,
        moreData: false,
        bytesRead: 0
      }),
      getConsoleTextHead: async () => ({ text: "", truncated: false })
    }
  } as unknown as BuildInspectionBackend;
}

const panelState = createBuildComparePanelState(ENVIRONMENT, BASELINE_URL, TARGET_URL);

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function loadWithPendingConsole() {
  const { panel, posted } = createPanel();
  const controller = new BuildComparePanelController(panel, {} as vscode.Uri);
  const backend = createBackend(() => false);
  const consoleRequest =
    createDeferred<
      Awaited<ReturnType<BuildInspectionBackend["console"]["getConsoleTextProgressive"]>>
    >();
  vi.spyOn(backend.console, "getConsoleTextProgressive").mockReturnValueOnce(
    consoleRequest.promise
  );
  vi.spyOn(BuildComparePanelView.prototype, "resolveAssetsAndRenderLoading").mockReturnValue({
    scriptUri: "",
    styleUris: []
  });
  vi.spyOn(BuildComparePanelView.prototype, "renderModel").mockImplementation(() => {});
  assert.deepEqual(await controller.load(backend, OPTIONS, ENVIRONMENT, BASELINE_URL, TARGET_URL), {
    status: "ok"
  });
  assert.equal(controller.canUpdateInPlace, true);
  assert.equal(posted.length, 0);
  const completeConsole = async () => {
    consoleRequest.resolve({
      text: "baseline only\n",
      textSize: 14,
      bytesRead: 14,
      moreData: false
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
  };
  return { controller, backend, posted, completeConsole };
}

describe("Build Compare webview messages", () => {
  it("replays the console only for a ready message", () => {
    const ready = vi.spyOn(BuildComparePanelController.prototype, "handleWebviewReady");
    const messages = new vscode.EventEmitter<unknown>();
    const panel = { onDidDispose: vi.fn(), webview: { onDidReceiveMessage: messages.event } };
    try {
      Reflect.construct(BuildComparePanel, [panel, vscode.Uri.file("/extension"), {}]);
      messages.fire({ type: "unknown" });
      assert.equal(ready.mock.calls.length, 0);
      messages.fire({ type: "buildCompareReady" });
      assert.equal(ready.mock.calls.length, 1);
    } finally {
      messages.dispose();
      ready.mockRestore();
    }
  });
});

describe("BuildComparePanelController.refresh", () => {
  it("serializes only protected replacements on initial render, refresh and swap", async () => {
    const { panel, posted } = createPanel();
    const controller = new BuildComparePanelController(panel, {} as vscode.Uri);
    const backend = createBackend(() => false);
    const getJobParameters = vi
      .fn()
      .mockResolvedValueOnce([
        { name: "INPUT", kind: "credentials", rawType: "CredentialsParameterDefinition" }
      ])
      .mockResolvedValue([{ name: "INPUT", kind: "string", rawType: "StringParameterDefinition" }]);
    backend.inspection = { getJobParameters };
    vi.spyOn(backend.status, "getBuildDetails").mockImplementation(async (_, url) => ({
      number: url === BASELINE_URL ? 1 : 2,
      url,
      actions: [
        {
          parameters: [
            {
              name: "INPUT",
              type: "StringParameterValue",
              sensitive: false,
              value: url === TARGET_URL ? "PRIVATE_PAYLOAD_TARGET" : "PRIVATE_PAYLOAD_BASELINE"
            }
          ]
        }
      ]
    }));
    vi.spyOn(BuildComparePanelView.prototype, "resolveAssetsAndRenderLoading").mockReturnValue({
      scriptUri: "",
      styleUris: []
    });
    const render = vi
      .spyOn(BuildComparePanelView.prototype, "renderModel")
      .mockImplementation(() => {});
    try {
      await controller.load(backend, OPTIONS, ENVIRONMENT, BASELINE_URL, TARGET_URL, {
        panelState
      });
      assert.equal(render.mock.calls[0][0].parameters.status, "unavailable");
      assert.match(render.mock.calls[0][0].parameters.summaryLabel, /Refresh/);
      const post = panel.webview.postMessage;
      let attempts = 0;
      panel.webview.postMessage = async (message: BuildCompareOutgoingMessage) => {
        if (message.type === "updateParameterSection" && ++attempts === 1) return false;
        return post(message);
      };
      await controller.handleWebviewReady();
      assert.equal(attempts, 2);
      assert.match(JSON.stringify(posted), /notCompared/);
      assert.doesNotMatch(JSON.stringify(posted), /PRIVATE_PAYLOAD/);
      posted.length = 0;
      assert.doesNotMatch(JSON.stringify(render.mock.calls), /PRIVATE_PAYLOAD/);
      const history = BuildParameterHistory.forService(backend.inspection);
      const churn = () => {
        for (let n = 1; n <= 55; n++)
          history
            .retain(ENVIRONMENT, { buildUrl: `${ENVIRONMENT.url}job/another/${n}/` })
            .release();
      };
      churn();
      await controller.refresh(backend, OPTIONS, ENVIRONMENT, TARGET_URL, BASELINE_URL, {
        panelState
      });
      assert.equal(getJobParameters.mock.calls.length, 2);
      assert.equal(getJobParameters.mock.calls[1][2].bypassCache, true);
      assert.match(JSON.stringify(posted), /notCompared/);
      assert.doesNotMatch(JSON.stringify(posted), /PRIVATE_PAYLOAD/);
      churn();
      await controller.refresh(backend, OPTIONS, ENVIRONMENT, BASELINE_URL, TARGET_URL, {
        panelState
      });
      assert.doesNotMatch(JSON.stringify(posted), /PRIVATE_PAYLOAD/);
      controller.dispose();
      churn();
      const released = history.retain(ENVIRONMENT, { buildUrl: BASELINE_URL });
      assert.equal(released.names.has("INPUT"), false);
      released.release();
    } finally {
      controller.dispose();
    }
  });

  it.each(["initial", "replacement"])(
    "withholds stale %s parameters on webview readiness after another inspection",
    async (mode) => {
      const { controller, backend, posted } = await loadWithPendingConsole();
      backend.inspection = {
        getJobParameters: vi
          .fn()
          .mockResolvedValue([{ name: "INPUT", kind: "string", rawType: "string" }])
      };
      vi.spyOn(backend.status, "getBuildDetails").mockImplementation(async (_, url) => ({
        number: url === BASELINE_URL ? 1 : 2,
        url,
        actions: [
          {
            parameters: [
              {
                name: "INPUT",
                type: "string",
                value: url === BASELINE_URL ? "OLD_VALUE" : "NEW_VALUE"
              }
            ]
          }
        ]
      }));
      const native = vi.spyOn(AbortSignal, "any").mockImplementation(() => {
        throw new Error("Unavailable on VS Code 1.85");
      });
      try {
        const signal = new AbortController().signal;
        if (mode === "initial") {
          const render = vi.mocked(BuildComparePanelView.prototype.renderModel);
          await controller.load(backend, OPTIONS, ENVIRONMENT, BASELINE_URL, TARGET_URL, {
            panelState,
            signal,
            refreshDefinitions: true
          });
          assert.equal(
            vi.mocked(backend.inspection.getJobParameters).mock.calls[0][2]?.bypassCache,
            true
          );
          assert.doesNotMatch(JSON.stringify(render.mock.calls), /OLD_VALUE|NEW_VALUE/);
          await controller.handleWebviewReady();
          assert.match(JSON.stringify(posted), /updateParameterSection/);
        } else
          await controller.refresh(backend, OPTIONS, ENVIRONMENT, BASELINE_URL, TARGET_URL, {
            panelState,
            signal
          });
        assert.match(JSON.stringify(posted), /OLD_VALUE/);
        posted.length = 0;
        const hover = BuildParameterHistory.forService(backend.inspection).retain(ENVIRONMENT, {
          buildUrl: TARGET_URL
        });
        hover.names.add("INPUT");
        hover.release();
        await controller.handleWebviewReady();
        assert.doesNotMatch(JSON.stringify(posted), /OLD_VALUE|NEW_VALUE/);
        assert.match(JSON.stringify(posted), /Parameter protection changed/);
      } finally {
        native.mockRestore();
        controller.dispose();
      }
    }
  );

  it("refreshes and swaps advertised URLs outside the configured proxy mount", async () => {
    const { panel } = createPanel();
    const controller = new BuildComparePanelController(panel, {} as vscode.Uri);
    const environment = { ...ENVIRONMENT, url: `${ENVIRONMENT.url}jenkins/` };
    const backend = createBackend(() => false);
    const read = vi.spyOn(backend.status, "getBuildDetails").mockImplementation(async (_, url) => ({
      number: url === BASELINE_URL ? 1 : 2,
      url,
      queueId: url === BASELINE_URL ? 53 : 54,
      building: false,
      result: "SUCCESS"
    }));
    vi.spyOn(BuildComparePanelView.prototype, "resolveAssetsAndRenderLoading").mockReturnValue({
      scriptUri: "",
      styleUris: []
    });
    vi.spyOn(BuildComparePanelView.prototype, "renderModel").mockImplementation(() => {});
    const expectedRuns = new Map();
    try {
      await controller.load(backend, OPTIONS, environment, BASELINE_URL, TARGET_URL, {
        expectedRuns
      });
      for (const [first, second] of [
        [BASELINE_URL, TARGET_URL],
        [TARGET_URL, BASELINE_URL]
      ]) {
        assert.equal(
          await controller.refresh(backend, OPTIONS, environment, first, second, {
            panelState,
            expectedRuns
          }),
          true
        );
        assert.deepEqual(
          read.mock.calls.slice(-2).map((call) => call[1]),
          [first, second]
        );
      }
    } finally {
      controller.dispose();
    }
  });

  it.each([
    { swap: true, seeded: false },
    { swap: false, seeded: false },
    { swap: true, seeded: true },
    { swap: false, seeded: true }
  ])("retains queue evidence from the first successful load %o", async ({ swap, seeded }) => {
    const { panel, posted } = createPanel();
    const controller = new BuildComparePanelController(panel, {} as vscode.Uri);
    const backend = createBackend(() => false);
    let queueId = 53;
    vi.spyOn(backend.status, "getBuildDetails").mockImplementation(async (_, url) => ({
      number: url === BASELINE_URL ? 1 : 2,
      url,
      timestamp: url === BASELINE_URL ? 123 : undefined,
      queueId: url === BASELINE_URL ? queueId : 54,
      building: false,
      result: "SUCCESS"
    }));
    vi.spyOn(BuildComparePanelView.prototype, "resolveAssetsAndRenderLoading").mockReturnValue({
      scriptUri: "",
      styleUris: []
    });
    vi.spyOn(BuildComparePanelView.prototype, "renderModel").mockImplementation(() => {});
    const expectedRuns = new Map([
      [BASELINE_URL, { buildNumber: 1, completion: {} }],
      [TARGET_URL, { buildNumber: 2, timestamp: 456, completion: {} }]
    ]);
    if (!seeded) expectedRuns.clear();
    try {
      await controller.load(backend, OPTIONS, ENVIRONMENT, BASELINE_URL, TARGET_URL, {
        expectedRuns
      });
      assert.deepEqual(expectedRuns.get(BASELINE_URL), {
        buildNumber: 1,
        timestamp: 123,
        queueId: 53,
        completion: { result: "SUCCESS" }
      });
      assert.deepEqual(expectedRuns.get(TARGET_URL), {
        buildNumber: 2,
        ...(seeded && { timestamp: 456 }),
        queueId: 54,
        completion: { result: "SUCCESS" }
      });
      queueId = 60;
      await assert.rejects(
        controller.refresh(
          backend,
          OPTIONS,
          ENVIRONMENT,
          swap ? TARGET_URL : BASELINE_URL,
          swap ? BASELINE_URL : TARGET_URL,
          { panelState, expectedRuns }
        ),
        /different or incomplete/
      );
      assert.equal(
        posted.some(
          (message) => (message as BuildCompareOutgoingMessage).type === "updateBuildCompare"
        ),
        false
      );
    } finally {
      controller.dispose();
    }
  });
  afterEach(() => vi.restoreAllMocks());

  it("aborts both console requests on disposal and posts no stale result", async () => {
    const { controller, backend, posted, completeConsole } = await loadWithPendingConsole();
    const calls = vi.mocked(backend.console.getConsoleTextProgressive).mock.calls;
    assert.equal(calls.length, 2);
    assert.equal(calls[0][4]?.aborted, false);
    controller.dispose();
    assert.equal(calls[0][4]?.aborted, true);
    assert.equal(calls[1][4]?.aborted, true);
    await completeConsole();
    assert.equal(posted.length, 0);
  });

  it.each(["before", "after"])(
    "keeps the initial console result when it finishes %s refresh failure",
    async (completionOrder) => {
      const { controller, backend, posted, completeConsole } = await loadWithPendingConsole();
      const refreshDetails = createDeferred<JenkinsBuildDetails>();
      vi.spyOn(backend.status, "getBuildDetails").mockReturnValue(refreshDetails.promise);
      const refresh = controller.refresh(backend, OPTIONS, ENVIRONMENT, BASELINE_URL, TARGET_URL, {
        panelState
      });
      const failure = assert.rejects(refresh, /HTTP 503/);

      if (completionOrder === "before") {
        await completeConsole();
      }
      refreshDetails.reject(new Error("HTTP 503"));
      await failure;
      if (completionOrder === "after") {
        await completeConsole();
      }

      const messages = posted as BuildCompareOutgoingMessage[];
      assert.equal(messages.filter((message) => message.type === "updateBuildCompare").length, 0);
      assert.equal(
        messages.filter((message) => message.type === "buildCompareRefreshFailed").length,
        1
      );
      const updates = messages.filter((message) => message.type === "updateConsoleSection");
      assert.equal(updates.length, 1);
      assert.equal(updates[0].console.status, "available");
      await controller.handleWebviewReady();
      assert.deepEqual(
        messages.filter((message) => message.type === "updateConsoleSection"),
        [updates[0], updates[0]]
      );
    }
  );

  it("discards the initial console result after a successful replacement", async () => {
    const { controller, backend, posted, completeConsole } = await loadWithPendingConsole();
    assert.equal(
      await controller.refresh(backend, OPTIONS, ENVIRONMENT, BASELINE_URL, TARGET_URL, {
        panelState
      }),
      true
    );
    await new Promise<void>((resolve) => setImmediate(resolve));
    const messages = posted as BuildCompareOutgoingMessage[];
    const updates = messages.filter((message) => message.type === "updateConsoleSection");
    assert.equal(updates.length, 1);
    assert.equal(updates[0].console.status, "identical");

    const messageCount = posted.length;
    await completeConsole();
    assert.equal(posted.length, messageCount);
    await controller.handleWebviewReady();
    assert.deepEqual(
      messages.filter((message) => message.type === "updateConsoleSection"),
      [updates[0], updates[0]]
    );
  });

  it("posts the new comparison instead of reloading the webview", async () => {
    const { panel, posted, getHtml } = createPanel();
    const controller = new BuildComparePanelController(panel, {} as vscode.Uri);

    const applied = await controller.refresh(
      createBackend(() => false),
      OPTIONS,
      ENVIRONMENT,
      BASELINE_URL,
      TARGET_URL,
      { panelState }
    );

    assert.equal(applied, true);
    assert.equal(getHtml(), "");
    const update = posted[0] as { type: string; model: { target: Record<string, unknown> } };
    assert.equal(update.type, "updateBuildCompare");
    assert.equal(update.model.target.buildNumberLabel, "#2");
    assert.equal(update.model.target.jobDisplayName, "web-app » main");
    assert.deepEqual((posted[0] as { panelState: unknown }).panelState, panelState);
  });

  it("reports refresh failures inline and keeps the rendered page", async () => {
    const { panel, posted, getHtml } = createPanel();
    const controller = new BuildComparePanelController(panel, {} as vscode.Uri);

    await assert.rejects(
      controller.refresh(
        createBackend(() => true),
        OPTIONS,
        ENVIRONMENT,
        BASELINE_URL,
        TARGET_URL,
        {
          panelState
        }
      )
    );

    assert.equal(getHtml(), "");
    assert.equal(posted.length, 1);
    const failure = posted[0] as { type: string; message: string };
    assert.equal(failure.type, "buildCompareRefreshFailed");
    assert.match(failure.message, /HTTP 503/);
  });
});

describe("renderBuildCompareLoadErrorHtml", () => {
  afterEach(() => vi.restoreAllMocks());
  it.each([true, false])(
    "pins launch evidence across retry and reload with queue IDs %s",
    async (queue) => {
      const controller = new BuildComparePanelController(createPanel().panel, {} as vscode.Uri);
      const loading = vi
        .spyOn(BuildComparePanelView.prototype, "resolveAssetsAndRenderLoading")
        .mockReturnValue({ scriptUri: "", styleUris: [] });
      const failed = vi
        .spyOn(BuildComparePanelView.prototype, "renderError")
        .mockImplementation(() => {});
      const backend = createBackend(() => false);
      vi.spyOn(backend.status, "getBuildDetails").mockImplementation(async (_, url) => ({
        number: url === BASELINE_URL ? 1 : 2,
        url,
        queueId: queue ? 999 : undefined,
        building: false,
        result: queue ? "SUCCESS" : "FAILURE"
      }));
      const expectedRuns = new Map([
        [
          BASELINE_URL,
          { buildNumber: 1, queueId: queue ? 101 : undefined, completion: { result: "SUCCESS" } }
        ],
        [
          TARGET_URL,
          { buildNumber: 2, queueId: queue ? 102 : undefined, completion: { result: "SUCCESS" } }
        ]
      ]);
      await assert.rejects(
        controller.load(backend, OPTIONS, ENVIRONMENT, BASELINE_URL, TARGET_URL, {
          expectedRuns,
          panelState
        }),
        /different/
      );
      for (const saved of [
        loading.mock.calls.at(-1)?.[0]?.panelState,
        failed.mock.calls.at(-1)?.[1]?.panelState
      ]) {
        assert.ok(isBuildComparePanelState(saved));
        assert.equal(saved.controllerUrl, ENVIRONMENT.url);
        const restored = await restoreComparison(ENVIRONMENT, saved, undefined, () => true);
        assert.equal(restored?.expectedRuns?.get(BASELINE_URL)?.queueId, queue ? 101 : undefined);
        assert.equal(restored?.expectedRuns?.get(TARGET_URL)?.queueId, queue ? 102 : undefined);
        assert.equal(saved.baselineResult, "SUCCESS");
        assert.equal(saved.targetResult, "SUCCESS");
        assert.equal(restored?.expectedRuns?.get(TARGET_URL)?.completion, undefined);
        await assert.rejects(
          controller.load(backend, OPTIONS, ENVIRONMENT, BASELINE_URL, TARGET_URL, {
            expectedRuns: restored?.expectedRuns,
            panelState: saved
          }),
          /different/
        );
      }
      controller.dispose();
    }
  );

  it("offers a nonce-gated Retry that posts a refresh message and escapes the error", () => {
    const html = renderBuildCompareLoadErrorHtml({
      cspSource: "vscode-resource:",
      nonce: "abc123",
      message: "Failed <script>alert(1)</script>",
      panelState
    });

    assert.match(html, /<button type="button" id="build-compare-retry">Retry<\/button>/);
    assert.match(html, /<script nonce="abc123">/);
    assert.match(html, /"type":"refreshBuildCompare"/);
    assert.match(html, /Failed &lt;script&gt;/);
    assert.match(html, /setState\?\.\(\{"environmentId":"env-1"/);
  });
});

describe("editing the committed comparison", () => {
  const job = new URL("../", TARGET_URL).href;
  const branchUrl = "https://jenkins.example/job/web-app/job/topic/7/";
  const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

  async function open(
    crossJob = false,
    reciprocal = false,
    branch = branchUrl,
    ownerUrl = new URL("../", branch).href,
    reportQueue = true
  ) {
    const messages = new vscode.EventEmitter<unknown>();
    const disposal = new vscode.EventEmitter<void>();
    const { panel, posted } = createPanel();
    Object.assign(panel, {
      onDidDispose: disposal.event,
      reveal: vi.fn(),
      dispose: vi.fn(() => disposal.fire())
    });
    Object.assign(panel.webview, { onDidReceiveMessage: messages.event });
    const backend = createBackend(() => false);
    const details = vi
      .spyOn(backend.status, "getBuildDetails")
      .mockImplementation(async (_, url) => {
        const number = Number(new URL(url).pathname.split("/").at(-2));
        return {
          number,
          url,
          queueId: reportQueue ? 100 + number : undefined,
          building: false,
          result: "SUCCESS",
          timestamp: number * 1000,
          duration: 5
        };
      });
    vi.spyOn(BuildComparePanelView.prototype, "resolveAssetsAndRenderLoading").mockReturnValue({
      scriptUri: "",
      styleUris: []
    });
    const rendered = vi
      .spyOn(BuildComparePanelView.prototype, "renderModel")
      .mockImplementation(() => {});
    const change = vi.fn<BuildComparePanelLauncherOptions["workflow"]["change"]>();
    const copy = vi.fn<BuildComparePanelLauncherOptions["workflow"]["copy"]>();
    const show = vi.fn();
    const openHistory = vi.fn();
    const current = vi.fn(() => true);
    const beginSelection = vi.fn(() => new AbortController());
    const deps = {
      beginSelection,
      backend,
      extensionUri: vscode.Uri.file("/extension"),
      buildDetailsPanelLauncher: { show },
      environmentStore: {
        getEnvironments: async () => [{ id: ENVIRONMENT.environmentId, url: ENVIRONMENT.url }],
        isCurrentController: current
      },
      workflow: { change, copy },
      resolveHistoryJob: async (_env: JenkinsEnvironmentRef, url: string) =>
        url === new URL("../", branch).href
          ? { ownerUrl, baselineUrl: job }
          : reciprocal
            ? { ownerUrl: url, baselineUrl: new URL("../", branch).href }
            : undefined,
      openHistory,
      getCompareOptions: () => OPTIONS
    } as unknown as BuildComparePanelLauncherOptions;
    const state = crossJob ? { ...panelState, targetBuildUrl: branch } : { ...panelState };
    if (reciprocal)
      [state.baselineBuildUrl, state.targetBuildUrl] = [
        state.targetBuildUrl,
        state.baselineBuildUrl
      ];
    await BuildComparePanel.revive(panel, state, deps);
    await tick();
    assert.equal(
      beginSelection.mock.calls.length,
      0,
      "Restoration is independent of pending selection intents"
    );
    const initial = rendered.mock.calls[0][0];
    const revision = initial.revision;
    assert.equal(initial.access, crossJob ? "history" : "sameJob");
    const send = (action: string, rev = revision) =>
      messages.fire({ type: "comparisonAction", action, revision: rev });
    return {
      messages,
      send,
      posted: posted as BuildCompareOutgoingMessage[],
      revision,
      deps,
      panel,
      dispose: () => disposal.fire(),
      change,
      copy,
      show,
      details,
      current,
      openHistory
    };
  }

  function selection(baseline: number, target: number): BuildComparePanelLaunchRequest {
    const baselineBuildUrl = `${job}${baseline}/`;
    const targetBuildUrl = `${job}${target}/`;
    return {
      baselineBuildUrl,
      targetBuildUrl,
      environment: ENVIRONMENT,
      expectedRuns: new Map([
        [baselineBuildUrl, { buildNumber: baseline, completion: {} }],
        [targetBuildUrl, { buildNumber: target, completion: {} }]
      ])
    };
  }

  afterEach(() => vi.restoreAllMocks());

  it("bypasses cached definitions on Retry after an initial build read failure", async () => {
    const p = await open();
    p.dispose();
    const { panel, posted, getHtml } = createPanel();
    const messages = new vscode.EventEmitter<unknown>();
    const disposal = new vscode.EventEmitter<void>();
    Object.assign(panel, { onDidDispose: disposal.event });
    Object.assign(panel.webview, { onDidReceiveMessage: messages.event });
    const getJobParameters = vi.fn(async (_env, _url, options) => [
      {
        name: "FIELD",
        kind: "string" as const,
        rawType: options.bypassCache ? "PasswordParameterDefinition" : "StringParameterDefinition"
      }
    ]);
    p.deps.backend.inspection = { getJobParameters };
    p.details
      .mockRejectedValueOnce(new Error("Initial request failed"))
      .mockImplementation(async (_, url) => ({
        number: url === BASELINE_URL ? 1 : 2,
        url,
        building: false,
        result: "SUCCESS",
        actions: [
          {
            parameters: [
              {
                name: "FIELD",
                type: "string",
                value: url === BASELINE_URL ? "PRIVATE_LEFT" : "PRIVATE_RIGHT"
              }
            ]
          }
        ]
      }));
    try {
      await BuildComparePanel.revive(panel, panelState, p.deps);
      assert.match(getHtml(), /Initial request failed/);
      messages.fire({ type: "refreshBuildCompare" });
      await tick();
      messages.fire({ type: "buildCompareReady" });
      await tick();
      assert.equal(getJobParameters.mock.calls.length, 1);
      assert.equal(getJobParameters.mock.calls[0][2].bypassCache, true);
      assert.match(JSON.stringify(posted), /notCompared/);
      assert.doesNotMatch(JSON.stringify(posted), /PRIVATE/);
    } finally {
      disposal.fire();
      messages.dispose();
      disposal.dispose();
    }
  });

  it("commits an already-delivered model before reporting a newer launch failure", async () => {
    const p = await open();
    try {
      const delivered = createDeferred<boolean>();
      const post = p.panel.webview.postMessage;
      vi.spyOn(p.panel.webview, "postMessage").mockImplementation(async (message) => {
        await post(message);
        if (message.type === "updateBuildCompare") return delivered.promise;
        return true;
      });
      const first = BuildComparePanel.show({ ...p.deps, ...selection(1, 3) });
      await tick();
      const update = p.posted.find((m) => m.type === "updateBuildCompare");
      assert.ok(update?.external);
      p.send("copy");
      assert.equal(p.copy.mock.calls.length, 0);
      p.details.mockRejectedValueOnce(new Error("deleted"));
      const second = BuildComparePanel.show({ ...p.deps, ...selection(1, 4) });
      delivered.resolve(true);
      await Promise.all([first, second]);
      const fail = p.posted.at(-1);
      assert.ok(fail?.type === "buildCompareRefreshFailed" && fail.external);
      assert.equal(fail.revision, update.model.revision);
      const starts = p.posted.filter((m) => m.type === "replacementStarted");
      assert.deepEqual(
        starts.map((m) => m.revision),
        [p.revision, update.model.revision]
      );
      p.send("copy", update.model.revision);
      await tick();
      assert.equal(p.copy.mock.calls[0][0].targetBuildUrl, `${job}3/`);
    } finally {
      p.dispose();
    }
  });
  it("replays the latest committed comparison after webview reload", async () => {
    const p = await open();
    try {
      p.messages.fire({ type: "buildCompareReady" });
      await tick();
      await BuildComparePanel.show({ ...p.deps, ...selection(1, 3) });
      await tick();
      p.messages.fire({ type: "buildCompareReady" });
      await tick();
      const updates = p.posted.filter((m) => m.type === "updateBuildCompare");
      assert.equal(updates.length, 2);
      assert.deepEqual(updates[1], updates[0]);
    } finally {
      p.dispose();
    }
  });
  it("replays the replacement if ready arrives during delivery", async () => {
    const p = await open();
    try {
      const held = createDeferred<boolean>();
      const post = p.panel.webview.postMessage;
      let count = 0;
      vi.spyOn(p.panel.webview, "postMessage").mockImplementation(async (message) => {
        if (message.type === "updateBuildCompare" && ++count === 1) return held.promise;
        return post(message);
      });
      const showing = BuildComparePanel.show({ ...p.deps, ...selection(1, 3) });
      await tick();
      p.messages.fire({ type: "buildCompareReady" });
      held.resolve(true);
      await showing;
      await tick();
      assert.equal(count, 2);
      assert.ok(
        p.posted.some(
          (m) => m.type === "updateBuildCompare" && m.model.target.buildNumberLabel === "#3"
        )
      );
    } finally {
      p.dispose();
    }
  });
  it.each(["rejected", "false"])(
    "reports %s delivery without committing or leaving busy controls",
    async (kind) => {
      const p = await open();
      try {
        const post = p.panel.webview.postMessage;
        vi.spyOn(p.panel.webview, "postMessage").mockImplementation(async (message) => {
          if (message.type !== "updateBuildCompare") return post(message);
          if (kind === "rejected") throw new Error("Not available");
          return false;
        });
        await BuildComparePanel.show({ ...p.deps, ...selection(1, 3) });
        assert.equal(p.posted.at(-1)?.type, "buildCompareRefreshFailed");
        p.send("copy");
        await tick();
        assert.equal(p.copy.mock.calls[0][0].targetBuildUrl, TARGET_URL);
      } finally {
        p.dispose();
      }
    }
  );
  it("invalidates an incoming environment removed while VS Code accepts the model", async () => {
    const p = await open();
    try {
      const held = createDeferred<boolean>();
      const post = p.panel.webview.postMessage;
      vi.spyOn(p.panel.webview, "postMessage").mockImplementation(async (message) => {
        if (message.type === "updateBuildCompare") return held.promise;
        return post(message);
      });
      const environment = { ...ENVIRONMENT, environmentId: "second" };
      const showing = BuildComparePanel.show({ ...p.deps, ...selection(1, 3), environment });
      await tick();
      BuildComparePanel.closeForEnvironment(environment.scope, environment.environmentId);
      held.resolve(true);
      await showing;
      assert.equal(vi.mocked(p.panel.dispose).mock.calls.length, 1);
    } finally {
      p.dispose();
    }
  });

  it("keeps the committed pair and title when an external launch fails", async () => {
    const p = await open();
    try {
      const title = p.panel.title;
      p.details.mockRejectedValueOnce(new Error("deleted"));
      await BuildComparePanel.show({ ...p.deps, ...selection(1, 3) });
      assert.equal(p.panel.title, title);
      assert.equal(p.posted.at(-1)?.type, "buildCompareRefreshFailed");
      p.send("copy");
      await tick();
      assert.equal(p.copy.mock.calls[0][0].targetBuildUrl, TARGET_URL);
      await BuildComparePanel.show({ ...p.deps, ...selection(1, 4) });
      const update = p.posted.find((m) => m.type === "updateBuildCompare");
      assert.equal(update?.model.target.buildNumberLabel, "#4");
    } finally {
      p.dispose();
    }
  });

  it("restores the original Job History owner when both jobs authorize a swapped pair", async () => {
    const p = await open(true, true);
    try {
      p.send("history");
      await tick();
      assert.equal(p.openHistory.mock.calls[0][1], new URL("../", branchUrl).href);
    } finally {
      p.dispose();
    }
  });

  it("applies a staged replacement and opens only the committed, freshly verified build", async () => {
    const p = await open();
    try {
      p.change.mockResolvedValueOnce(selection(1, 3));
      p.send("target");
      await tick();
      const update = p.posted.find((m) => m.type === "updateBuildCompare");
      assert.ok(update);
      assert.equal(update.model.target.buildNumberLabel, "#3");
      assert.equal(update.panelState.targetQueueId, 103);
      assert.equal(update.model.console.status, "loading");
      p.send("previous", p.revision);
      assert.equal(p.change.mock.calls.length, 1);
      p.messages.fire({
        type: "openBuildDetails",
        side: "target",
        revision: update.model.revision
      });
      assert.equal(p.show.mock.calls[0][0].selectedRun.queueId, 103);
      p.send("copy", update.model.revision);
      await tick();
      assert.equal(p.copy.mock.calls[0][0].targetBuildUrl, `${job}3/`);
    } finally {
      p.dispose();
    }
  });

  it.each(["refreshBuildCompare", "swapBuilds"])(
    "preserves newly observed queues after a partial %s failure",
    async (type) => {
      const p = await open(false, false, undefined, undefined, false);
      const run = (number: number, queueId: number) => ({
        number,
        url: `${job}${number}/`,
        queueId,
        building: false,
        result: "SUCCESS"
      });
      const send = () => p.messages.fire({ type, revision: p.revision });
      try {
        const first = type === "swapBuilds" ? 2 : 1;
        const second = 3 - first;
        p.details
          .mockRejectedValueOnce(new Error("temporary"))
          .mockResolvedValueOnce(run(second, 103));
        send();
        await tick();
        assert.equal(p.posted.at(-1)?.type, "buildCompareRefreshFailed");
        p.details.mockResolvedValueOnce(run(first, 101)).mockResolvedValueOnce(run(second, 999));
        send();
        await tick();
        assert.equal(p.posted.at(-1)?.type, "buildCompareRefreshFailed");
        assert.ok(!p.posted.some((m) => m.type === "updateBuildCompare"));
        p.details.mockResolvedValueOnce(run(first, 101)).mockResolvedValueOnce(run(second, 103));
        send();
        await tick();
        const update = p.posted.find((m) => m.type === "updateBuildCompare");
        assert.equal(update?.panelState.targetQueueId, 103);
        assert.equal(update?.panelState.targetBuildUrl, `${job}${second}/`);
      } finally {
        p.dispose();
      }
    }
  );

  it.each(["previous", "target"])(
    "retries the pinned %s pair without rerunning selection",
    async (action) => {
      const p = await open();
      try {
        const candidate = selection(1, 3);
        candidate.expectedRuns?.set(`${job}3/`, {
          buildNumber: 3,
          queueId: action === "target" ? undefined : 103,
          completion: { result: "SUCCESS" }
        });
        p.change.mockResolvedValueOnce(candidate).mockResolvedValueOnce(selection(1, 4));
        p.details.mockRejectedValueOnce(new Error("temporary"));
        p.send(action);
        await tick();
        assert.equal(p.posted.at(-1)?.type, "buildCompareRefreshFailed");
        const retry = () =>
          p.messages.fire({ type: "comparisonAction", action, revision: p.revision, retry: true });
        p.details
          .mockResolvedValueOnce({
            number: 1,
            url: `${job}1/`,
            queueId: 101,
            result: "SUCCESS",
            building: false
          })
          .mockResolvedValueOnce({
            number: 3,
            url: `${job}3/`,
            queueId: 999,
            result: "SUCCESS",
            building: false
          });
        retry();
        await tick();
        assert.equal(p.posted.at(-1)?.type, "buildCompareRefreshFailed");
        assert.ok(!p.posted.some((m) => m.type === "updateBuildCompare"));
        // A missing queue ID cannot clear the contradiction from the last attempt.
        p.details
          .mockResolvedValueOnce({
            number: 1,
            url: `${job}1/`,
            queueId: 101,
            result: "SUCCESS",
            building: false
          })
          .mockResolvedValueOnce({
            number: 3,
            url: `${job}3/`,
            result: "SUCCESS",
            building: false
          });
        retry();
        await tick();
        assert.equal(p.posted.at(-1)?.type, "buildCompareRefreshFailed");
        assert.ok(!p.posted.some((m) => m.type === "updateBuildCompare"));
        retry();
        await tick();
        const update = p.posted.find((m) => m.type === "updateBuildCompare");
        assert.equal(update?.panelState.targetQueueId, 103);
        assert.equal(update?.panelState.targetBuildUrl, `${job}3/`);
        assert.equal(p.change.mock.calls.length, 1);
        retry();
        await tick();
        assert.equal(p.change.mock.calls.length, 1);
      } finally {
        p.dispose();
      }
    }
  );

  it("prevents duplicate operations and preserves both sides on cancellation or load failure", async () => {
    const p = await open();
    try {
      const pending = createDeferred<BuildComparePanelLaunchRequest | undefined>();
      p.change.mockReturnValueOnce(pending.promise);
      p.send("baseline");
      p.send("target");
      p.messages.fire({ type: "swapBuilds", revision: p.revision });
      assert.equal(p.change.mock.calls.length, 1);
      pending.resolve(undefined);
      await tick();
      assert.equal(p.posted.at(-1)?.type, "comparisonActionEnded");
      p.change.mockResolvedValueOnce(selection(1, 3));
      p.details.mockRejectedValueOnce(new Error("deleted"));
      p.send("successful");
      await tick();
      assert.equal(p.posted.at(-1)?.type, "buildCompareRefreshFailed");
      assert.ok(!p.posted.some((m) => m.type === "updateBuildCompare"));
      p.send("copy");
      await tick();
      assert.equal(p.copy.mock.calls[0][0].targetBuildUrl, TARGET_URL);
      assert.equal(p.copy.mock.calls[0][0].expectedRuns?.get(TARGET_URL)?.queueId, 102);
    } finally {
      p.dispose();
    }
  });

  it("rejects changes when the controller changes while the picker is open", async () => {
    const p = await open();
    try {
      const pending = createDeferred<BuildComparePanelLaunchRequest | undefined>();
      p.change.mockReturnValueOnce(pending.promise);
      p.send("target");
      p.current.mockReturnValue(false);
      pending.resolve(selection(1, 3));
      await tick();
      assert.equal(p.details.mock.calls.length, 2);
      assert.equal(p.posted.at(-1)?.type, "buildCompareRefreshFailed");
    } finally {
      p.dispose();
    }
  });

  it("aborts in-progress selection on disposal and ignores a late result", async () => {
    const p = await open();
    const pending = createDeferred<BuildComparePanelLaunchRequest | undefined>();
    p.change.mockReturnValueOnce(pending.promise);
    p.send("target");
    p.dispose();
    assert.equal(p.change.mock.calls[0][2].aborted, true);
    pending.resolve(selection(1, 4));
    await tick();
    assert.equal(p.details.mock.calls.length, 2);
    assert.ok(!p.posted.some((m) => m.type === "updateBuildCompare"));
  });

  it("allows Job History navigation and swap while rejecting forged cross-job edits and sharing", async () => {
    const p = await open(true);
    try {
      for (const action of ["target", "copy", "previous", "history"]) {
        p.send(action);
        await tick();
      }
      assert.equal(p.change.mock.calls.length, 0);
      assert.equal(p.copy.mock.calls.length, 0);
      assert.equal(p.openHistory.mock.calls[0][1], new URL("../", branchUrl).href);
      p.messages.fire({ type: "swapBuilds", revision: p.revision });
      await tick();
      const update = p.posted.find((m) => m.type === "updateBuildCompare");
      assert.equal(update?.panelState.baselineBuildUrl, branchUrl);
      assert.equal(update?.model.access, "history");
    } finally {
      p.dispose();
    }
  });

  it.each([
    "https://jenkins.example/view/team/custom-runs/job/a/7/",
    "https://jenkins.example/job/app/custom-runs/7/"
  ])("restores the verified timing and navigation of an exact plugin owner %s", async (branch) => {
    const p = await open(true, false, branch);
    try {
      p.send("history");
      await tick();
      assert.equal(p.openHistory.mock.calls[0][1], new URL("../", branch).href);
    } finally {
      p.dispose();
    }
  });
  it.each(["view/team/custom-runs/job/a", "job/app/custom-runs"])(
    "rejects ad hoc restoration of two literal plugin routes under %s",
    async (path) => {
      const parent = new URL(path, ENVIRONMENT.url).href;
      const state = {
        ...panelState,
        baselineBuildUrl: `${parent}/7/`,
        targetBuildUrl: `${parent}/8/`
      };
      assert.equal(await restoreComparison(ENVIRONMENT, state, undefined, () => true), undefined);
    }
  );

  it("navigates restored canonical builds to the verified stored owner alias", async () => {
    const owner = new URL("../", branchUrl.replace("job/web-app", "view/team/job/web-app")).href;
    const p = await open(true, false, branchUrl, owner);
    try {
      p.send("history");
      await tick();
      assert.equal(p.openHistory.mock.calls[0][1], owner);
    } finally {
      p.dispose();
    }
  });
  it("reauthorizes a view-scoped custom baseline without trusting arbitrary owner routes", async () => {
    const view = branchUrl.replace("job/web-app", "view/team/job/web-app");
    const historyJobUrl = new URL("../", view).href;
    const resolve = vi.fn(async (_: JenkinsEnvironmentRef, url: string) =>
      url === historyJobUrl ? { ownerUrl: url, baselineUrl: job } : undefined
    );
    const state = { ...panelState, targetBuildUrl: branchUrl, historyJobUrl };
    const result = await restoreComparison(ENVIRONMENT, state, resolve, () => true);
    assert.equal(result?.historyJobUrl, historyJobUrl);
    for (const hint of [
      "https://other.example/job/web-app/job/topic/",
      "https://jenkins.example/job/wrong/"
    ]) {
      resolve.mockClear();
      assert.equal(
        await restoreComparison(
          ENVIRONMENT,
          { ...state, historyJobUrl: hint },
          resolve,
          () => true
        ),
        undefined
      );
      assert.ok(!resolve.mock.calls.some(([, url]) => url === hint));
    }
  });
  it.each(["match", "wrong owner", "wrong baseline", "superseded"])(
    "checks history relationships during restoration and reciprocal authorization (%s)",
    async (scenario) => {
      const owner = new URL("../", branchUrl).href;
      const state = { ...panelState, targetBuildUrl: branchUrl };
      const pair = { ...state, environment: ENVIRONMENT, historyJobUrl: job };
      let active = true;
      const current = () => active;
      const resolve = vi.fn(async () => {
        active = scenario !== "superseded";
        return {
          ownerUrl: scenario === "wrong owner" ? job : owner,
          baselineUrl: scenario === "wrong baseline" ? owner : job
        };
      });
      const matches = scenario === "match";
      const restored = await restoreComparison(ENVIRONMENT, state, resolve, current);
      assert.equal(restored?.historyJobUrl, matches ? owner : undefined);
      if (scenario === "superseded") assert.equal(resolve.mock.calls.length, 1);

      active = true;
      assert.equal(await authorizeHistoryOwner(pair, owner, resolve, current), matches);
      assert.equal(pair.historyJobUrl, matches ? owner : job);
    }
  );
  it("verifies both orientations of a saved cross-job relationship and rejects unrelated jobs", async () => {
    const state = { ...panelState, baselineBuildUrl: branchUrl };
    const result = await restoreComparison(
      ENVIRONMENT,
      state,
      async (_, url) => (url === job ? undefined : { ownerUrl: url, baselineUrl: job }),
      () => true
    );
    assert.equal(result?.historyJobUrl, new URL("../", branchUrl).href);
    assert.equal(result?.baselineBuildUrl, branchUrl);
    assert.equal(
      await restoreComparison(
        ENVIRONMENT,
        state,
        async () => undefined,
        () => true
      ),
      undefined
    );
    assert.equal(
      await restoreComparison(
        ENVIRONMENT,
        { ...panelState, controllerUrl: "https://other.example/" },
        undefined,
        () => true
      ),
      undefined
    );
    for (const baselineBuildUrl of [
      TARGET_URL,
      "http://[",
      "javascript:bad",
      "https://untrusted@jenkins.example/job/app/3/",
      `${TARGET_URL}console`
    ]) {
      assert.equal(
        await restoreComparison(
          ENVIRONMENT,
          { ...panelState, baselineBuildUrl },
          undefined,
          () => true
        ),
        undefined
      );
    }
  });
});
