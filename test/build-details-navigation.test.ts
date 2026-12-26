import assert from "node:assert/strict";
import { describe, it, vi } from "vitest";
import {
  BuildDetailsNavigation,
  type BuildDetailsNavigationEntry
} from "../src/panels/buildDetails/BuildDetailsNavigation";
import type { BuildDetailsPanelSerializedState } from "../src/panels/buildDetails/shared/BuildDetailsPanelWebviewState";

const writeText = vi.fn();
const showWarningMessage = vi.fn();
vi.doMock("vscode", () => ({
  env: { uriScheme: "vscode", clipboard: { writeText } },
  window: {
    showErrorMessage: vi.fn(async () => undefined),
    showWarningMessage,
    showQuickPick: async (items: unknown[]) => items[0],
    setStatusBarMessage: vi.fn()
  }
}));
const { BuildDetailsPanel, toPipelineLogTargetViewModel, toPipelineNodeSelection } = await import(
  "../src/panels/BuildDetailsPanel"
);

const environment = {
  environmentId: "environment",
  scope: "workspace" as const,
  url: "https://jenkins.example/"
};

const { BuildDetailsPanelLauncher } = await import("../src/panels/BuildDetailsPanelLauncher");
type Selection = NonNullable<
  Parameters<InstanceType<typeof BuildDetailsPanelLauncher>["show"]>[0]["expectedRun"]
>;
type SelectedStatus = {
  number: number;
  queueId?: number;
  building?: boolean;
  result?: string;
  url: string;
};

function selectedPanel(read: () => Promise<SelectedStatus>) {
  const statics = BuildDetailsPanel as unknown as { currentPanel: unknown };
  const previous = statics.currentPanel;
  const panel = {
    navigationGeneration: 1,
    controller: { getLoadToken: vi.fn(() => 1) },
    panel: { reveal: vi.fn() },
    configure: vi.fn(),
    load: vi.fn()
  };
  statics.currentPanel = panel;
  const getBuildDetails = vi.fn(read);
  const isCurrentController = vi.fn(() => true);
  const launcher = new BuildDetailsPanelLauncher({
    backend: { status: { getBuildDetails } },
    environmentStore: { isCurrentController }
  } as never);
  showWarningMessage.mockClear();
  return {
    panel,
    launcher,
    getBuildDetails,
    isCurrentController,
    restore: () => {
      statics.currentPanel = previous;
    }
  };
}

describe("Build Details opened from a one-run action", () => {
  it.each([
    ["queue handoff without Run proof", { queueId: 17 }, { queueId: -1 }, true],
    ["matching queue ID", { queueId: 17, requireQueueId: true }, { queueId: 17 }, true],
    ["different positive queue ID", { queueId: 17 }, { queueId: 18 }, false],
    ["lost proven ID", { queueId: 17, requireQueueId: true }, { queueId: -1 }, false],
    ["missing proven ID", { queueId: 17, requireQueueId: true }, {}, false],
    [
      "watch reporting a different controller mount",
      { queueId: 17, requireQueueId: true, reportedJobUrl: "https://jenkins.example/job/example/" },
      { queueId: 17, url: "https://jenkins.example/other/job/example/42/" },
      false
    ],
    [
      "queue ID belonging to a different observed build",
      { timestamp: 100, requireTimestamp: true, excludedQueueId: 17 },
      { timestamp: 100, queueId: 17 },
      false
    ],
    ["matching timestamp", { timestamp: 100, requireTimestamp: true }, { timestamp: 100 }, true],
    ["missing timestamp", { timestamp: 100, requireTimestamp: true }, {}, false],
    [
      "new queue ID corroborated by timestamp",
      { timestamp: 100, requireTimestamp: true, completion: { result: "SUCCESS" } },
      { timestamp: 100, queueId: 17, building: false, result: "SUCCESS" },
      true
    ],
    [
      "changed timestamp despite a matching queue ID",
      { queueId: 17, requireQueueId: true, timestamp: 100 },
      { queueId: 17, timestamp: 101 },
      false
    ],
    [
      "lost queue ID despite matching timestamp",
      { queueId: 17, requireQueueId: true, timestamp: 100 },
      { timestamp: 100 },
      false
    ],
    ["number-only action", {}, { queueId: 17 }, true],
    ["different run number", { queueId: 17 }, { number: 43, queueId: 17 }, false],
    [
      "confirmed anonymous completion",
      { completion: { result: "SUCCESS" } },
      { building: false, result: "SUCCESS", queueId: -1 },
      true
    ],
    [
      "new run after anonymous completion",
      { completion: { result: "SUCCESS" } },
      { building: true, queueId: 18 },
      false
    ],
    [
      "changed terminal result",
      { queueId: 17, requireQueueId: true, completion: { result: "SUCCESS" } },
      { queueId: 17, building: false, result: "FAILURE" },
      false
    ]
  ] as const)(
    "checks the first full, uncached Run for %s",
    async (_scenario, proof, response, open) => {
      const target = entry(42);
      const details = { number: 42, url: target.buildUrl, ...response };
      const h = selectedPanel(async () => details);
      try {
        await h.launcher.show({ ...target, expectedRun: { buildNumber: 42, ...proof } });
        assert.deepEqual(h.getBuildDetails.mock.calls, [
          [
            environment,
            target.buildUrl,
            { includeCauses: true, panel: "summary", bypassCache: true }
          ]
        ]);
        assert.equal(h.panel.panel.reveal.mock.calls.length, Number(open));
        assert.equal(h.panel.load.mock.calls.length, Number(open));
        assert.equal(showWarningMessage.mock.calls.length, Number(!open));
        if (open) {
          assert.deepEqual(h.panel.load.mock.lastCall?.at(-1), {
            initialDetails: details,
            verifiedSelection: { buildNumber: 42, ...proof }
          });
        }
      } finally {
        h.restore();
      }
    }
  );

  it.each(["new show", "navigation", "refresh", "different controller", "failed read"])(
    "does not publish a delayed selection after %s",
    async (scenario) => {
      let resolve!: (run: SelectedStatus) => void;
      let reject!: (error: Error) => void;
      const h = selectedPanel(
        () =>
          new Promise((r, j) => {
            resolve = r;
            reject = j;
          })
      );
      const target = entry(42);
      try {
        const opening = h.launcher.show({
          ...target,
          expectedRun: { buildNumber: 42, queueId: 17 } satisfies Selection
        });
        if (scenario === "new show") {
          await h.launcher.show(entry(43));
          h.panel.load.mockClear();
        }
        if (scenario === "navigation") h.panel.navigationGeneration++;
        if (scenario === "refresh") h.panel.controller.getLoadToken.mockReturnValue(2);
        if (scenario === "different controller") h.isCurrentController.mockReturnValue(false);
        if (scenario === "failed read") reject(new Error("build unavailable"));
        else resolve({ number: 42, url: target.buildUrl, queueId: 17 });
        await opening;
        assert.equal(h.panel.load.mock.calls.length, 0);
        assert.equal(
          showWarningMessage.mock.calls.length,
          Number(["different controller", "failed read"].includes(scenario))
        );
      } finally {
        h.restore();
      }
    }
  );
});

function entry(number: number): BuildDetailsNavigationEntry {
  return {
    environment,
    buildUrl: `https://jenkins.example/job/example/${number}/`,
    label: `example #${number}`
  };
}

function state(number: number): BuildDetailsPanelSerializedState {
  return {
    environmentId: environment.environmentId,
    scope: environment.scope,
    buildUrl: entry(number).buildUrl,
    buildDetailsUi: { selectedTab: "console" }
  };
}

describe("BuildDetailsNavigation", () => {
  it("navigates backward and forward only after successful commits", () => {
    const history = new BuildDetailsNavigation();
    assert.equal(history.canGoBack, false);
    assert.equal(history.canGoForward, false);
    history.record(entry(1));
    history.record(entry(2));
    const back = history.target("back");
    assert.equal(back?.entry.buildUrl, entry(1).buildUrl);
    // Fetching a target alone cannot move the current position.
    assert.equal(history.canGoForward, false);
    assert.ok(back);
    history.commit(back, back.entry);
    assert.equal(history.canGoBack, false);
    assert.equal(history.canGoForward, true);
    const forward = history.target("forward");
    assert.ok(forward);
    history.commit(forward, forward.entry);
    assert.equal(history.canGoBack, true);
    assert.equal(history.canGoForward, false);
  });

  it("restores isolated per-entry UI state", () => {
    const history = new BuildDetailsNavigation();
    history.record(entry(1));
    const snapshot = state(1);
    history.snapshot(snapshot);
    snapshot.buildDetailsUi = { selectedTab: "tests" };
    history.record(entry(2));
    const back = history.target("back");
    assert.deepEqual(back?.entry.panelState?.buildDetailsUi, { selectedTab: "console" });
    assert.ok(back);
    assert.ok(back.entry.panelState);
    back.entry.panelState.buildDetailsUi = { selectedTab: "pipeline" };
    assert.deepEqual(history.target("back")?.entry.panelState?.buildDetailsUi, {
      selectedTab: "console"
    });
  });

  it("does not save a stale UI snapshot onto another build", () => {
    const history = new BuildDetailsNavigation();
    history.record(entry(1));
    history.snapshot(state(2));
    history.record(entry(2));
    assert.equal(history.target("back")?.entry.panelState, undefined);
  });

  it("deduplicates consecutive targets and truncates forward history on a new target", () => {
    const history = new BuildDetailsNavigation();
    history.record(entry(1));
    history.record({ ...entry(1), buildUrl: entry(1).buildUrl.slice(0, -1) });
    assert.equal(history.canGoBack, false);
    history.record(entry(2));
    history.record(entry(3));
    const back = history.target("back");
    assert.ok(back);
    history.commit(back, back.entry);
    history.record(entry(4));
    assert.equal(history.canGoForward, false);
    assert.equal(history.target("back")?.entry.buildUrl, entry(2).buildUrl);
  });

  it("caps history at 50 targets", () => {
    const history = new BuildDetailsNavigation();
    for (let number = 1; number <= 60; number++) history.record(entry(number));
    let oldest: number | undefined;
    let backwardSteps = 0;
    for (let target = history.target("back"); target; target = history.target("back")) {
      history.commit(target, target.entry);
      oldest = Number(target.entry.buildUrl.split("/").at(-2));
      backwardSteps++;
    }
    assert.equal(backwardSteps, 49);
    assert.equal(oldest, 11);
  });

  it("clears history for a different environment identity, scope, or URL", () => {
    for (const changed of [
      { environmentId: "other" },
      { scope: "global" as const },
      { url: "https://jenkins.example/new-context/" }
    ]) {
      const history = new BuildDetailsNavigation();
      history.record(entry(1));
      history.record(entry(2));
      history.setEnvironment({ ...environment, ...changed });
      assert.equal(history.canGoBack, false);
      assert.equal(history.canGoForward, false);
      assert.equal(history.target("back"), undefined);
    }
  });

  it("ignores an invalid history commit", () => {
    const history = new BuildDetailsNavigation();
    history.record(entry(1));
    history.record(entry(2));
    history.commit({ index: 9, entry: entry(1) }, entry(1));
    history.commit({ index: 0, entry: entry(1) }, entry(3));
    assert.equal(history.canGoForward, false);
  });
});

interface TestPanel {
  navigateToBuild(
    buildUrl: string,
    label?: string,
    target?: { index: number; entry: BuildDetailsNavigationEntry },
    selectedRun?: BuildDetailsNavigationEntry["selectedRun"]
  ): Promise<void>;
  navigationGeneration: number;
  navigationBusy: boolean;
  disposed: boolean;
  load: ReturnType<typeof vi.fn>;
  postNavigation: ReturnType<typeof vi.fn>;
}

function navigationPanel(getBuildDetails: ReturnType<typeof vi.fn>): TestPanel {
  const panel = Object.assign(Object.create(BuildDetailsPanel.prototype), {
    actions: { cancelBuildAction: vi.fn() },
    controller: {
      getSelectedRun: () => undefined,
      getCurrentDetails: () => undefined,
      getBackend: () => ({ status: { getBuildDetails } }),
      getEnvironment: () => environment,
      getBuildUrl: () => entry(1).buildUrl,
      getLoadToken: () => 1
    },
    artifactActionHandler: {},
    navigationGeneration: 0,
    navigationBusy: false,
    disposed: false,
    load: vi.fn(async () => undefined),
    postNavigation: vi.fn()
  });
  return panel as TestPanel;
}

describe("BuildDetailsPanel navigation preflight", () => {
  it("records a displayed source while its test and coverage activation is still pending", async () => {
    const panel = navigationPanel(vi.fn(async () => ({ number: 2, url: entry(2).buildUrl })));
    const history = new BuildDetailsNavigation();
    Object.assign(panel, {
      navigation: history,
      currentLoadComplete: false,
      serializedState: state(1)
    });
    const controller = (panel as unknown as { controller: { getCurrentDetails: () => unknown } })
      .controller;
    controller.getCurrentDetails = () => ({ number: 1, url: entry(1).buildUrl });
    await panel.navigateToBuild(entry(2).buildUrl);
    history.record(entry(2));
    const back = history.target("back");
    assert.equal(back?.entry.buildUrl, entry(1).buildUrl);
    assert.deepEqual(back?.entry.panelState?.buildDetailsUi, { selectedTab: "console" });
  });

  it.each([
    { building: true },
    { building: false, result: "FAILURE" },
    { building: false, result: "SUCCESS", queueId: 55 }
  ])("rejects replacement related runs %o before changing the panel", async (observed) => {
    const panel = navigationPanel(
      vi.fn(async () => ({ number: 2, url: entry(2).buildUrl, ...observed }))
    );
    await panel.navigateToBuild(entry(2).buildUrl, entry(2).label, undefined, {
      buildNumber: 2,
      queueId: 54,
      completion: { result: "SUCCESS" }
    });
    assert.equal(panel.load.mock.calls.length, 0);
    assert.equal(panel.navigationBusy, false);
  });
  it("checks the reported job before navigation while tolerating an internal Jenkins origin", async () => {
    for (const [name, count] of [
      ["other", 0],
      ["example", 1]
    ] as const) {
      const panel = navigationPanel(
        vi.fn(async () => ({ number: 2, url: `http://private/job/${name}/2/` }))
      );
      await panel.navigateToBuild(entry(2).buildUrl, undefined, undefined, { buildNumber: 2 });
      assert.equal(panel.load.mock.calls.length, count);
    }
  });
  it.each([
    { direction: "back", acquired: false },
    { direction: "forward", acquired: false },
    { direction: "back", acquired: true },
    { direction: "forward", acquired: true }
  ] as const)(
    "rechecks original and acquired queue evidence before restoring a linked stage %o",
    async ({ direction, acquired }) => {
      const navigation = new BuildDetailsNavigation();
      const linked = {
        ...entry(2),
        selectedRun: acquired ? { buildNumber: 2, timestamp: 1000, queueId: 17 } : undefined,
        panelState: {
          ...state(2),
          pipelineRun: acquired
            ? { buildNumber: 2, timestamp: 1000 }
            : { buildNumber: 2, queueId: 17 },
          buildDetailsUi: {
            selectedPipelineLogTarget: toPipelineLogTargetViewModel({
              kind: "stage",
              nodeId: "10",
              name: "Test"
            })
          }
        }
      };
      navigation.record(direction === "back" ? linked : entry(1));
      navigation.record(direction === "back" ? entry(1) : linked);
      const back = navigation.target("back");
      if (direction === "forward" && back) navigation.commit(back, entry(1));
      const target = navigation.target(direction);
      assert.ok(target);
      const details = {
        number: 2,
        url: entry(2).buildUrl,
        building: false,
        result: "SUCCESS",
        timestamp: 1000
      };
      const panel = navigationPanel(
        vi
          .fn()
          .mockResolvedValueOnce(details)
          .mockResolvedValueOnce({ ...details, queueId: 17 })
      );
      await panel.navigateToBuild(details.url, undefined, target);
      assert.equal(panel.load.mock.calls.length, 0);
      await panel.navigateToBuild(details.url, undefined, target);
      assert.equal(panel.load.mock.calls[0][6].verifiedSelection.requireQueueId, true);
    }
  );
  it("keeps the selected run evidence after the single access check", async () => {
    const selectedRun = { buildNumber: 2, queueId: 54, completion: { result: "SUCCESS" } };
    const details = { number: 2, url: entry(2).buildUrl, building: false, result: "SUCCESS" };
    const read = vi.fn(async () => details);
    const panel = navigationPanel(read);
    await panel.navigateToBuild(entry(2).buildUrl, entry(2).label, undefined, selectedRun);
    assert.equal(read.mock.calls.length, 1);
    assert.deepEqual(panel.load.mock.calls[0][6], {
      generation: 1,
      target: undefined,
      initialDetails: details,
      verifiedSelection: selectedRun
    });
  });
  it("retains refreshed queue and completion on a numbered proxy route", async () => {
    const panel = navigationPanel(vi.fn(async () => ({ number: 2, url: entry(2).buildUrl })));
    const history = new BuildDetailsNavigation();
    history.record(entry(1));
    Object.assign(panel, { navigation: history, serializedState: state(1) });
    Object.assign((panel as unknown as { controller: object }).controller, {
      getCurrentDetails: () => ({ number: 1, url: "http://private/job/demo/1/" }),
      getSelectedRun: () => ({ buildNumber: 1, queueId: 54, completion: { result: "SUCCESS" } })
    });
    await panel.navigateToBuild(entry(2).buildUrl);
    history.record(entry(2));
    assert.deepEqual(history.target("back")?.entry.selectedRun, {
      buildNumber: 1,
      queueId: 54,
      completion: { result: "SUCCESS" }
    });
  });
  it("checks target access before loading and reuses the fetched details", async () => {
    const details = { number: 2, url: entry(2).buildUrl };
    const getBuildDetails = vi.fn(async () => details);
    const panel = navigationPanel(getBuildDetails);
    await panel.navigateToBuild(entry(2).buildUrl, entry(2).label);
    assert.deepEqual(getBuildDetails.mock.calls, [
      [environment, entry(2).buildUrl, { includeCauses: true, panel: "summary", bypassCache: true }]
    ]);
    assert.equal(panel.load.mock.calls.length, 1);
    const loadArguments = panel.load.mock.calls[0] as unknown[];
    assert.deepEqual(loadArguments[6], {
      generation: 1,
      target: undefined,
      initialDetails: details
    });
    assert.equal(panel.navigationBusy, false);
  });

  it("leaves the source visible when a related build is unavailable", async () => {
    const panel = navigationPanel(
      vi.fn(async () => {
        throw new Error("Not found");
      })
    );
    await panel.navigateToBuild(entry(2).buildUrl);
    assert.equal(panel.load.mock.calls.length, 0);
    assert.equal(panel.navigationBusy, false);
  });

  it("drops a late preflight response after an external load", async () => {
    let resolve!: (value: unknown) => void;
    const panel = navigationPanel(
      vi.fn(
        () =>
          new Promise((done) => {
            resolve = done;
          })
      )
    );
    const pending = panel.navigateToBuild(entry(2).buildUrl);
    panel.navigationGeneration++;
    resolve({ number: 2, url: entry(2).buildUrl });
    await pending;
    assert.equal(panel.load.mock.calls.length, 0);
  });

  it("drops a late preflight response after disposal", async () => {
    let resolve!: (value: unknown) => void;
    const panel = navigationPanel(
      vi.fn(
        () =>
          new Promise((done) => {
            resolve = done;
          })
      )
    );
    const pending = panel.navigateToBuild(entry(2).buildUrl);
    panel.disposed = true;
    resolve({ number: 2, url: entry(2).buildUrl });
    await pending;
    assert.equal(panel.load.mock.calls.length, 0);
  });

  it("ignores duplicate clicks and the current build", async () => {
    const getBuildDetails = vi.fn(async () => ({ number: 2, url: entry(2).buildUrl }));
    const panel = navigationPanel(getBuildDetails);
    await panel.navigateToBuild(entry(1).buildUrl);
    panel.navigationBusy = true;
    await panel.navigateToBuild(entry(2).buildUrl);
    assert.equal(getBuildDetails.mock.calls.length, 0);
  });
});

interface LoadableTestPanel {
  load(
    backend: unknown,
    artifacts: unknown,
    selectedEnvironment: typeof environment,
    buildUrl: string,
    label?: string,
    selection?: unknown,
    navigationLoad?: unknown
  ): Promise<void>;
  navigation: BuildDetailsNavigation;
  navigationGeneration: number;
  serializedState?: BuildDetailsPanelSerializedState;
  currentLoadComplete: boolean;
  recordRecoveredNavigation(): void;
  receiveDetails(number: number): void;
}

function loadablePanel(initialStatusUnavailable = false): LoadableTestPanel {
  let statusUnavailable = initialStatusUnavailable;
  let currentUrl: string | undefined;
  let currentDetails: { number: number; url: string; displayName: string } | undefined;
  let currentEnvironment = environment;
  const receiveDetails = (number: number): void => {
    currentDetails = { number, url: entry(number).buildUrl, displayName: `#${number}` };
  };
  const controller = {
    load: vi.fn(async (_backend, _environment, url) => {
      currentUrl = url;
      currentEnvironment = _environment;
      const number = Number(url.split("/").at(-2));
      currentDetails = statusUnavailable ? undefined : { number, url, displayName: `#${number}` };
      statusUnavailable = false;
      return { status: "ok" };
    }),
    getSelectedRun: () => undefined,
    getCurrentDetails: () => currentDetails,
    getEnvironment: () => currentEnvironment,
    getBuildUrl: () => currentUrl
  };
  return Object.assign(Object.create(BuildDetailsPanel.prototype), {
    actions: { cancelBuildAction: vi.fn() },
    controller,
    navigation: new BuildDetailsNavigation(),
    navigationGeneration: 0,
    navigationBusy: false,
    currentLoadComplete: false,
    disposed: false,
    receiveDetails,
    buildDiagnosticsCoordinator: { setPanelOwner: vi.fn() },
    postCurrentBuildDiagnostics: vi.fn(),
    postNavigation: vi.fn(),
    updateHistory: vi.fn()
  }) as LoadableTestPanel;
}

describe("BuildDetailsPanel navigation load integration", () => {
  it("records a recovered initial target and its UI state before navigating away", async () => {
    const panel = loadablePanel(true);
    await panel.load({}, {}, environment, entry(1).buildUrl);
    assert.equal(panel.navigation.target("back"), undefined);
    panel.serializedState = state(1);
    panel.receiveDetails(1);
    panel.recordRecoveredNavigation();
    await panel.load({}, {}, environment, entry(2).buildUrl);
    const back = panel.navigation.target("back");
    assert.equal(back?.entry.buildUrl, entry(1).buildUrl);
    assert.deepEqual(back?.entry.panelState?.buildDetailsUi, { selectedTab: "console" });
  });

  it("does not record recovered details during a load or discard forward entries", async () => {
    const panel = loadablePanel();
    await panel.load({}, {}, environment, entry(1).buildUrl);
    panel.currentLoadComplete = false;
    panel.serializedState = state(2);
    panel.receiveDetails(2);
    panel.recordRecoveredNavigation();
    assert.equal(panel.navigation.canGoBack, false);
    await panel.load({}, {}, environment, entry(2).buildUrl);
    const back = panel.navigation.target("back");
    assert.ok(back);
    const generation = ++panel.navigationGeneration;
    await panel.load({}, {}, environment, back.entry.buildUrl, undefined, undefined, {
      generation,
      target: back,
      initialDetails: { number: 1, url: entry(1).buildUrl }
    });
    assert.equal(panel.navigation.canGoForward, true);
    panel.recordRecoveredNavigation();
    assert.equal(panel.navigation.canGoForward, true);
    assert.equal(panel.navigation.target("forward")?.entry.buildUrl, entry(2).buildUrl);
  });

  it("captures an identity learned only by a cancelled action before external panel reuse", async () => {
    const panel = loadablePanel();
    await panel.load({}, {}, environment, entry(1).buildUrl);
    Object.assign((panel as unknown as { controller: object }).controller, {
      getSelectedRun: () => ({ buildNumber: 1, queueId: 54, completion: { result: "SUCCESS" } })
    });
    await panel.load({}, {}, environment, entry(2).buildUrl);
    assert.deepEqual(panel.navigation.target("back")?.entry.selectedRun, {
      buildNumber: 1,
      queueId: 54,
      completion: { result: "SUCCESS" }
    });
  });
  it("records external opens and restores the saved tab when going back", async () => {
    const panel = loadablePanel();
    await panel.load({}, {}, environment, entry(1).buildUrl);
    panel.serializedState = state(1);
    await panel.load({}, {}, environment, entry(2).buildUrl);
    assert.equal(panel.navigation.canGoBack, true);
    const target = panel.navigation.target("back");
    assert.ok(target);
    const generation = ++panel.navigationGeneration;
    await panel.load({}, {}, environment, target.entry.buildUrl, undefined, undefined, {
      generation,
      target,
      initialDetails: { number: 1, url: entry(1).buildUrl }
    });
    assert.equal(
      (panel.serializedState?.buildDetailsUi as { selectedTab?: string })?.selectedTab,
      "console"
    );
    assert.equal(panel.navigation.canGoBack, false);
    assert.equal(panel.navigation.canGoForward, true);
  });

  it("does not commit a navigation request invalidated before loading", async () => {
    const panel = loadablePanel();
    await panel.load({}, {}, environment, entry(1).buildUrl);
    const before = panel.serializedState;
    await panel.load({}, {}, environment, entry(2).buildUrl, undefined, undefined, {
      generation: panel.navigationGeneration - 1,
      initialDetails: { number: 2, url: entry(2).buildUrl }
    });
    assert.equal(panel.serializedState, before);
    assert.equal(panel.navigation.canGoBack, false);
  });

  it("clears navigation when an external open switches environment", async () => {
    const panel = loadablePanel();
    await panel.load({}, {}, environment, entry(1).buildUrl);
    await panel.load({}, {}, environment, entry(2).buildUrl);
    await panel.load({}, {}, { ...environment, environmentId: "other" }, entry(3).buildUrl);
    assert.equal(panel.navigation.canGoBack, false);
    assert.equal(panel.navigation.canGoForward, false);
  });
});

describe("BuildDetailsPanel pipeline node selection mapping", () => {
  it("opens the pipeline tab with the requested node even when revisiting a build", async () => {
    const panel = loadablePanel();
    panel.serializedState = state(1);
    const selection = { kind: "stage" as const, nodeId: "16", name: "Integration" };
    await panel.load({}, {}, environment, entry(1).buildUrl, undefined, selection);
    assert.deepEqual(panel.serializedState?.buildDetailsUi, {
      selectedTab: "pipeline",
      selectedGraphStageKey: undefined,
      pipelinePresentation: undefined,
      selectedPipelineLogTarget: {
        ...toPipelineLogTargetViewModel(selection),
        childNodeIds: undefined
      }
    });
  });

  it("navigates back to a pasted link without restoring an unverifiable node", async () => {
    const panel = loadablePanel();
    const url = entry(2).buildUrl;
    const selectedRun = { buildNumber: 2, completion: { result: "SUCCESS" } };
    await panel.load(
      {},
      {},
      environment,
      url,
      undefined,
      { kind: "stage", nodeId: "16", name: "Test" },
      { selectedRun }
    );
    await panel.load({}, {}, environment, entry(3).buildUrl);
    const target = panel.navigation.target("back");
    assert.ok(target);
    const check = navigationPanel(
      vi.fn(async () => ({ number: 2, url, building: false, result: "SUCCESS" }))
    );
    await check.navigateToBuild(url, undefined, target, selectedRun);
    assert.equal(check.load.mock.calls.length, 1);
    await panel.load({}, {}, environment, url, undefined, undefined, {
      target,
      verifiedSelection: selectedRun
    });
    assert.ok(panel.serializedState);
    assert.equal(panel.serializedState.pipelineRun, undefined);
    assert.equal(
      (panel.serializedState.buildDetailsUi as { selectedPipelineLogTarget?: unknown })
        .selectedPipelineLogTarget,
      undefined
    );
  });

  it("discards an unverified URI target on revival or independent reopen", async () => {
    const panel = loadablePanel();
    const url = entry(1).buildUrl;
    await panel.load(
      {},
      {},
      environment,
      url,
      undefined,
      { kind: "stage", nodeId: "16", name: "Test" },
      {}
    );
    for (const navigation of [undefined, {}]) {
      const revived = loadablePanel();
      revived.serializedState = structuredClone(panel.serializedState);
      await revived.load({}, {}, environment, url, undefined, undefined, navigation);
      assert.ok(revived.serializedState);
      assert.equal(
        (revived.serializedState.buildDetailsUi as { selectedPipelineLogTarget?: unknown })
          .selectedPipelineLogTarget,
        undefined
      );
      assert.ok(revived.navigation);
    }
  });

  it.each([true, false])(
    "binds revival to queue evidence learned on the initial summary (%s) or later verification",
    async (initial) => {
      const { BuildDetailsPanelState } = await import(
        "../src/panels/buildDetails/BuildDetailsPanelState"
      );
      const { withPipelineRunEvidence } = await import(
        "../src/panels/buildDetails/shared/BuildDetailsPanelWebviewState"
      );
      const { matchesPanelSelection } = await import(
        "../src/panels/buildDetails/BuildDetailsRunIdentity"
      );
      const panel = loadablePanel();
      const url = entry(1).buildUrl;
      const selectedRun = { buildNumber: 1, timestamp: 1000, requireTimestamp: true };
      await panel.load(
        {},
        {},
        environment,
        url,
        undefined,
        { kind: "stage", nodeId: "16", name: "Test" },
        { selectedRun }
      );
      const saved = panel.serializedState;
      assert.ok(saved);
      const publish = vi.fn();
      const host = new BuildDetailsPanelState(undefined, publish);
      host.resetForLoad(environment, url, "load", selectedRun);
      const details = { number: 1, timestamp: 1000, url, building: false };
      host.updateDetails(initial ? { ...details, queueId: 17 } : details);
      if (!initial) await host.readBuildDetails(async () => ({ ...details, queueId: 17 }));
      assert.equal(publish.mock.calls.length, 1);
      assert.ok(host.linkedPipelineRun);
      const revived = loadablePanel();
      revived.serializedState = withPipelineRunEvidence(saved, host.linkedPipelineRun);
      await revived.load({}, {}, environment, url);
      const load = (revived as unknown as { controller: { load: ReturnType<typeof vi.fn> } })
        .controller.load;
      const evidence = load.mock.calls[0][3].selectedRun;
      assert.ok(matchesPanelSelection(evidence, { ...details, queueId: 17 }));
      assert.ok(!matchesPanelSelection(evidence, { ...details, queueId: 18 }));
      assert.ok(!matchesPanelSelection(evidence, details));
    }
  );

  it("revalidates the original run after a failed initial stage link and panel revival", async () => {
    const { matchesPanelSelection } = await import(
      "../src/panels/buildDetails/BuildDetailsRunIdentity"
    );
    const { isBuildDetailsPanelState } = await import(
      "../src/panels/buildDetails/shared/BuildDetailsPanelWebviewState"
    );
    const panel = loadablePanel(true);
    const selection = { kind: "stage", name: "Tests", nodeId: "16" };
    const url = entry(1).buildUrl;
    const selectedRun = {
      buildNumber: 1,
      queueId: 17,
      timestamp: 1000,
      completion: { result: "SUCCESS" }
    };
    await panel.load({}, {}, environment, url, undefined, selection, { selectedRun });
    const saved = structuredClone(panel.serializedState);
    assert.ok(isBuildDetailsPanelState(saved));
    assert.equal(
      isBuildDetailsPanelState({ ...saved, pipelineRun: { ...selectedRun, queueId: "17" } }),
      false
    );
    const revived = loadablePanel();
    revived.serializedState = saved;
    await revived.load({}, {}, environment, url);
    const load = (revived as unknown as { controller: { load: ReturnType<typeof vi.fn> } })
      .controller.load;
    const evidence = load.mock.calls[0][3].selectedRun;
    const original = {
      url,
      number: 1,
      queueId: 17,
      timestamp: 1000,
      building: false,
      result: "SUCCESS"
    };
    assert.ok(matchesPanelSelection(evidence, original));
    assert.ok(!matchesPanelSelection(evidence, { ...original, queueId: 18 }));
    assert.ok(!matchesPanelSelection(evidence, { ...original, timestamp: 2000 }));
    assert.ok(!matchesPanelSelection(evidence, { ...original, queueId: undefined }));
    revived.serializedState = { ...saved, pipelineRun: { buildNumber: 1 } };
    await revived.load({}, {}, environment, url);
    assert.equal(
      (revived.serializedState.buildDetailsUi as { selectedPipelineLogTarget?: unknown })
        .selectedPipelineLogTarget,
      undefined
    );
  });

  it("round-trips a deep-link selection through the log target view model", () => {
    for (const selection of [
      { kind: "stage" as const, nodeId: "12", name: "Build" },
      { kind: "step" as const, nodeId: "40", name: "sh: make test" }
    ]) {
      assert.deepEqual(toPipelineNodeSelection(toPipelineLogTargetViewModel(selection)), selection);
    }
  });

  it("keeps the default name and drops targets without a node id", () => {
    assert.deepEqual(
      toPipelineNodeSelection(toPipelineLogTargetViewModel({ kind: "step", nodeId: " 7 " })),
      { kind: "step", nodeId: "7", name: "Step" }
    );
    assert.equal(
      toPipelineNodeSelection({
        key: "stage::Build",
        kind: "stage",
        name: "Build",
        childNodeIds: ["3"]
      }),
      undefined
    );
    assert.equal(toPipelineNodeSelection(undefined), undefined);
  });
});

describe("BuildDetailsPanel.getCurrentBuildContext", () => {
  type PanelStatics = { currentPanel: unknown };

  it.each([
    ["job/app/0?view=full#log", 0, "job/app/0/"],
    ["view/team/custom-runs/job/app/0/", 0, "view/team/custom-runs/job/app/0/"],
    ["job/app/0/", 1, undefined],
    ["job/app/1/", 0, undefined],
    ["job/app/lastBuild/", 0, undefined],
    ["job/app/7/artifact/0/", 0, undefined],
    ["https://internal/job/app/0/", 0, undefined]
  ] as const)(
    "copies only a verified literal zero endpoint for %s displaying #%s",
    async (path, number, expected) => {
      const mounted = { ...environment, url: "https://public/job/team/" };
      const panel = Object.assign(Object.create(BuildDetailsPanel.prototype), {
        disposed: false,
        controller: {
          getEnvironment: () => mounted,
          getBuildUrl: () => new URL(path, mounted.url).href,
          getCurrentDetails: () => ({ number, url: `https://internal/job/app/${number}/` }),
          getCurrentPipelineNodeLog: () => undefined
        }
      });
      writeText.mockClear();
      await panel.copyBuildLink();
      assert.deepEqual(writeText.mock.calls, expected ? [[mounted.url + expected]] : []);
    }
  );

  it.each([
    [
      "view/team/custom-runs/job/matrix/os=linux/42/",
      "view/team/custom-runs/job/matrix/os=linux/42/"
    ],
    ["job/matrix/lastBuild/", "job/matrix/42/"],
    ["view/team/job/matrix/lastBuild/", "job/matrix/42/"],
    ["job/matrix/lastBuild/", "job/matrix/custom-runs/42/", "job/matrix/custom-runs/42/"]
  ])(
    "shares %s as the displayed numbered run",
    (panelPath, expected, reportedPath = "job/matrix/os=linux/42/") => {
      const buildUrl = `${environment.url}${panelPath}`;
      const statics = BuildDetailsPanel as unknown as PanelStatics;
      const previous = statics.currentPanel;
      try {
        statics.currentPanel = Object.assign(Object.create(BuildDetailsPanel.prototype), {
          disposed: false,
          controller: {
            getEnvironment: () => environment,
            getBuildUrl: () => buildUrl,
            getCurrentDetails: () => ({
              number: 42,
              url: environment.url + reportedPath
            }),
            getCurrentPipelineNodeLog: () => undefined
          }
        });
        assert.equal(
          BuildDetailsPanel.getCurrentBuildContext()?.buildUrl,
          `${environment.url}${expected}`
        );
      } finally {
        statics.currentPanel = previous;
      }
    }
  );

  it("returns undefined without an open panel and the loaded build otherwise", () => {
    const statics = BuildDetailsPanel as unknown as PanelStatics;
    const previous = statics.currentPanel;
    try {
      statics.currentPanel = undefined;
      assert.equal(BuildDetailsPanel.getCurrentBuildContext(), undefined);

      const target = { key: "k", kind: "stage", name: "Build", nodeId: "12" };
      statics.currentPanel = Object.assign(Object.create(BuildDetailsPanel.prototype), {
        disposed: false,
        controller: {
          getEnvironment: () => environment,
          getBuildUrl: () => entry(5).buildUrl,
          getCurrentDetails: () => ({
            number: 5,
            url: entry(5).buildUrl,
            fullDisplayName: "example #5"
          }),
          getCurrentPipelineNodeLog: () => ({ target, text: "", truncated: false, loading: false })
        }
      });
      assert.deepEqual(BuildDetailsPanel.getCurrentBuildContext(), {
        environment,
        buildUrl: entry(5).buildUrl,
        label: "example #5",
        pipelineNode: { kind: "stage", nodeId: "12", name: "Build" }
      });

      statics.currentPanel = Object.assign(Object.create(BuildDetailsPanel.prototype), {
        disposed: false,
        controller: {
          getEnvironment: () => environment,
          getBuildUrl: () => "https://jenkins.example/view/All/job/example/6/",
          getCurrentDetails: () => undefined,
          getCurrentPipelineNodeLog: () => undefined
        }
      });
      assert.equal(BuildDetailsPanel.getCurrentBuildContext()?.buildUrl, entry(6).buildUrl);

      statics.currentPanel = Object.assign(Object.create(BuildDetailsPanel.prototype), {
        disposed: false,
        controller: {
          getEnvironment: () => environment,
          getBuildUrl: () => `${environment.url}job/example/lastBuild/`,
          getCurrentDetails: () => undefined
        }
      });
      assert.equal(BuildDetailsPanel.getCurrentBuildContext(), undefined);

      statics.currentPanel = Object.assign(Object.create(BuildDetailsPanel.prototype), {
        disposed: false,
        controller: { getEnvironment: () => environment, getBuildUrl: () => undefined }
      });
      assert.equal(BuildDetailsPanel.getCurrentBuildContext(), undefined);
    } finally {
      statics.currentPanel = previous;
    }
  });
});
