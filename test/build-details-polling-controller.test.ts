import { markIncompleteSummary } from "../src/jenkins/BuildSummaryProvenance";
import assert from "node:assert/strict";
import { describe, it, vi } from "vitest";
import type { JenkinsBuildDetails, JenkinsWorkflowRun } from "../src/jenkins/types";
import { BuildDetailsPanelState } from "../src/panels/buildDetails/BuildDetailsPanelState";
import { BuildDetailsPollingController } from "../src/panels/buildDetails/BuildDetailsPollingController";
import { ConsoleStreamManager } from "../src/panels/buildDetails/ConsoleStreamManager";

const buildUrl = "https://jenkins.example/job/example/1/";
const details: JenkinsBuildDetails = { number: 1, url: buildUrl, building: false };

function deferredDetails(): {
  promise: Promise<JenkinsBuildDetails>;
  resolve: (value: JenkinsBuildDetails) => void;
} {
  let resolve!: (value: JenkinsBuildDetails) => void;
  const promise = new Promise<JenkinsBuildDetails>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function createController(
  getBuildDetails: () => Promise<JenkinsBuildDetails>,
  getWorkflowRun: () => Promise<JenkinsWorkflowRun | undefined> = async () => undefined,
  onErrors: (errors: string[]) => void = () => {},
  onComplete: (details: JenkinsBuildDetails) => void = () => {},
  state = new BuildDetailsPanelState(),
  endpoint = buildUrl,
  getPendingInputActions: (env: unknown, url: string) => Promise<unknown[]> = async () => []
): BuildDetailsPollingController {
  state.resetForLoad(
    { environmentId: "env", scope: "global", url: "https://jenkins.example/" },
    endpoint,
    "load"
  );
  return new BuildDetailsPollingController({
    statusBackend: { getBuildDetails, getWorkflowRun },
    readOrdered: (read, origin) => state.readBuildDetails(read, origin),
    testsBackend: {} as never,
    consoleBackend: {
      getConsoleTextTail: async () => ({
        text: "",
        truncated: false,
        bytesRead: 0,
        nextStart: 0,
        progressiveSupported: false
      }),
      getConsoleHtmlProgressive: async () => ({ html: "", textSize: 0, textSizeKnown: false })
    } as never,
    pendingInputsBackend: { getPendingInputActions } as never,
    environment: { environmentId: "env", scope: "global", url: "https://jenkins.example/" },
    buildUrl: endpoint,
    maxConsoleChars: 100,
    getRefreshIntervalMs: () => 1,
    formatError: (error) => String(error),
    callbacks: {
      getBuilding: () => state.currentDetails?.building,
      mergeLiveDetails: (live, fallback) => state.mergeLiveDetails(live, fallback),
      hasPendingSelection: () => state.awaitingVerification,
      hasLinkedPipelineRun: () => !!state.linkedPipelineRun,
      hasNewerDisplayedDetails: (details) => state.hasNewerDisplayedDetails(details),
      getActionRun: () => state.actionRun,
      getRunTarget: () => state.runTarget,
      onDetails: (details) => state.updateDetails(details),
      onWorkflowRun: () => {},
      onWorkflowError: () => {},
      onPendingInputs: (inputs) => state.setPendingInputs(inputs),
      onTitle: () => {},
      onConsoleAppend: () => {},
      onConsoleSet: () => {},
      onConsoleHtmlAppend: () => {},
      onConsoleHtmlSet: () => {},
      onErrors,
      onComplete
    }
  });
}

async function nextTurn(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

describe("BuildDetailsPollingController concurrent fetches", () => {
  it("publishes conflicts on repeated wrong-number live and summary responses", async () => {
    vi.useFakeTimers();
    const state = new BuildDetailsPanelState();
    const running = { ...details, building: true };
    const read = vi
      .fn()
      .mockResolvedValueOnce(running)
      .mockResolvedValue({ ...running, number: 2, url: "https://jenkins.example/job/example/2/" });
    const errors = vi.fn();
    const controller = createController(read, undefined, errors, undefined, state);
    const ordered = state.readBuildDetails.bind(state);
    vi.spyOn(state, "readBuildDetails").mockImplementation(async (read, origin) => {
      const observed = await ordered(read, origin);
      state.observePanelIdentity(observed);
      return observed;
    });
    try {
      state.applyInitialState(await controller.loadInitial(), undefined, undefined);
      controller.start();
      for (let i = 0; i < 2; i++) {
        await vi.advanceTimersToNextTimerAsync();
        assert.ok(state.awaitingVerification);
        assert.match(errors.mock.calls.at(-1)?.[0]?.[0] ?? "", /conflicting run/);
      }
    } finally {
      controller.dispose();
      vi.useRealTimers();
    }
  });
  it.each([17, 18, undefined])(
    "rechecks linked queue evidence before delayed workflow retry (%s)",
    async (queueId) => {
      vi.useFakeTimers();
      const state = new BuildDetailsPanelState();
      const fetchDetails = vi
        .fn()
        .mockResolvedValueOnce({ ...details, queueId: 17 })
        .mockResolvedValue({ ...details, queueId });
      const workflow = vi
        .fn()
        .mockRejectedValueOnce(new Error("503"))
        .mockResolvedValue({ id: "1", stages: [{ id: "2", name: "Test" }] });
      const controller = createController(fetchDetails, workflow, undefined, undefined, state);
      state.resetForLoad(
        { environmentId: "env", scope: "global", url: "https://jenkins.example/" },
        buildUrl,
        "link",
        { buildNumber: 1, queueId: 17, requireQueueId: true }
      );
      try {
        state.applyInitialState(await controller.loadInitial(), undefined, undefined);
        controller.start();
        await vi.advanceTimersByTimeAsync(15000);
        assert.equal(fetchDetails.mock.calls.length, 2);
        assert.equal(state.awaitingVerification, queueId !== 17);
        assert.equal(workflow.mock.calls.length, queueId === 17 ? 2 : 1);
      } finally {
        controller.dispose();
        vi.useRealTimers();
      }
    }
  );
  it("backs off terminal workflow failures without polling details or the console", async () => {
    vi.useFakeTimers();
    const state = new BuildDetailsPanelState();
    const fetchDetails = vi.fn(async () => details);
    const workflow = vi.fn(async () => {
      throw new Error("503");
    });
    const consoleRead = vi.spyOn(ConsoleStreamManager.prototype, "fetchNext");
    const controller = createController(fetchDetails, workflow, undefined, undefined, state);
    try {
      await controller.loadInitial();
      state.updateDetails(details);
      controller.start();
      await vi.advanceTimersByTimeAsync(14999);
      assert.equal(workflow.mock.calls.length, 1);
      await vi.advanceTimersByTimeAsync(300000);
      assert.equal(workflow.mock.calls.length, 4);
      assert.equal(fetchDetails.mock.calls.length, 1);
      assert.equal(consoleRead.mock.calls.length, 0);
      assert.equal(vi.getTimerCount(), 0);
      await controller.fetchWorkflowRunWithCallbacks(() => true);
      controller.stop();
      await vi.advanceTimersByTimeAsync(60000);
      assert.equal(workflow.mock.calls.length, 5);
    } finally {
      controller.dispose();
      consoleRead.mockRestore();
      vi.useRealTimers();
    }
  });

  it("waits for the identified initial Run and reports a workflow rejection", async () => {
    const pending = deferredDetails();
    const failure = new Error("workflow failed");
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    const workflow = vi.fn(async () => {
      throw failure;
    });
    const controller = createController(() => pending.promise, workflow);

    try {
      const load = controller.loadInitial();
      await nextTurn();
      assert.deepEqual(unhandled, []);
      assert.equal(workflow.mock.calls.length, 0);
      pending.resolve(details);
      const result = await load;
      assert.deepEqual(result.details, details);
      assert.equal(result.workflowError, failure);
    } finally {
      pending.resolve(details);
      controller.dispose();
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("handles an early console rejection while polled details are pending", async () => {
    const pending = deferredDetails();
    const failure = new Error("console failed");
    const errors: string[][] = [];
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    let signalStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    let signalErrors!: () => void;
    const errorsPublished = new Promise<void>((resolve) => {
      signalErrors = resolve;
    });
    const fetchNext = vi
      .spyOn(ConsoleStreamManager.prototype, "fetchNext")
      .mockRejectedValue(failure);
    const controller = createController(
      () => {
        signalStarted();
        return pending.promise;
      },
      undefined,
      (value) => {
        errors.push(value);
        signalErrors();
      }
    );
    process.on("unhandledRejection", onUnhandled);

    try {
      controller.start();
      await started;
      await nextTurn();
      assert.deepEqual(unhandled, []);
      pending.resolve(details);
      await errorsPublished;
      assert.deepEqual(errors, [["Console output: Error: console failed"]]);
    } finally {
      pending.resolve(details);
      controller.dispose();
      fetchNext.mockRestore();
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("reports the same build details error from loadInitial and poll", async () => {
    let signalErrors!: () => void;
    const errorsPublished = new Promise<void>((resolve) => {
      signalErrors = resolve;
    });
    const polledErrors: string[][] = [];
    const controller = createController(
      async () => {
        throw new Error("details failed");
      },
      undefined,
      (value) => {
        polledErrors.push(value);
        signalErrors();
      }
    );

    try {
      const initial = await controller.loadInitial();
      assert.deepEqual(initial.errors, ["Build details: Error: details failed"]);
      controller.start();
      await errorsPublished;
      // The fake console backend only supports the initial text tail, so compare the shared entry.
      const buildDetailsError = (errors: string[] | undefined) =>
        errors?.find((error) => error.startsWith("Build details:"));
      assert.equal(buildDetailsError(polledErrors[0]), initial.errors[0]);
    } finally {
      controller.dispose();
    }
  });

  it("continues polling a running build through a partial status and emits one explicit completion", async () => {
    vi.useFakeTimers();
    const state = new BuildDetailsPanelState();
    const running = { ...details, building: true, queueId: 8 };
    const pending = { number: 1, url: buildUrl };
    const terminal = { ...details, result: "SUCCESS" };
    const read = vi
      .fn()
      .mockResolvedValueOnce(running)
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce(pending)
      .mockResolvedValue(terminal);
    const completed = vi.fn();
    const controller = createController(read, undefined, undefined, completed, state);
    try {
      state.applyInitialState(await controller.loadInitial(), undefined, undefined);
      controller.start();
      await vi.advanceTimersToNextTimerAsync();
      assert.equal(completed.mock.calls.length, 0);
      assert.equal(state.currentDetails?.building, true);
      assert.equal(state.currentDetails?.queueId, 8);
      await vi.advanceTimersToNextTimerAsync();
      assert.deepEqual(completed.mock.calls, [[terminal]]);
      assert.equal(state.currentDetails?.building, false);
    } finally {
      controller.dispose();
      vi.useRealTimers();
    }
  });

  it("polls only live fields until completion, preserving unmodified collections and checkout evidence", async () => {
    vi.useFakeTimers();
    const state = new BuildDetailsPanelState();
    const cause = { causes: [{ userName: "builder" }] };
    const checkout = { lastBuiltRevision: { SHA1: "a".repeat(40) } };
    const live = { ...details, timestamp: 45, building: true, queueId: 8 };
    const initial = {
      ...live,
      actions: [cause, checkout, { totalCount: 1 }],
      artifacts: [{ fileName: "out", relativePath: "bin/out" }],
      changeSets: [{ items: [{ msg: "first" }] }]
    };
    const terminal = { ...live, building: false, result: "SUCCESS" };
    const final = { ...terminal, artifacts: [{ fileName: "out", relativePath: "dist/out" }] };
    const read = vi
      .fn()
      .mockResolvedValueOnce(initial)
      .mockResolvedValueOnce({ ...live, actions: [{}, { totalCount: 3 }] })
      .mockResolvedValueOnce({ ...live, duration: 12, actions: [{ totalCount: 9 }] })
      .mockResolvedValueOnce(terminal)
      .mockResolvedValue(final);
    const completed = vi.fn();
    const controller = createController(read, undefined, undefined, completed, state);
    try {
      state.applyInitialState(await controller.loadInitial(), undefined, undefined);
      controller.start();
      await vi.advanceTimersToNextTimerAsync();
      await vi.advanceTimersToNextTimerAsync();
      assert.equal(state.currentDetails?.artifacts, initial.artifacts);
      assert.equal(state.currentDetails?.changeSets, initial.changeSets);
      assert.equal(state.currentDetails?.duration, 12);
      assert.deepEqual(state.currentDetails?.actions, [cause, checkout, { totalCount: 9 }]);
      await vi.advanceTimersToNextTimerAsync();
      assert.equal(state.currentDetails?.artifacts, final.artifacts);
      assert.deepEqual(completed.mock.calls, [
        [
          {
            ...final,
            actions: [cause, checkout, { totalCount: 9 }],
            changeSets: initial.changeSets
          }
        ]
      ]);
      assert.ok(!("actions" in final));
      assert.deepEqual(
        read.mock.calls.map(([, , options]) => options.panel),
        ["summary", "live", "live", "live", "summary"]
      );
    } finally {
      controller.dispose();
      vi.useRealTimers();
    }
  });

  it("rejects running replacement merges after a verified terminal selection and partial summary", () => {
    const state = new BuildDetailsPanelState();
    state.resetForLoad(
      { environmentId: "env", scope: "global", url: "https://jenkins.example/" },
      buildUrl,
      "load"
    );
    state.applyInitialState(
      { details: { number: 1, url: buildUrl, artifacts: [] }, errors: [] },
      undefined,
      undefined,
      { buildNumber: 1, completion: { result: "SUCCESS" } }
    );
    const running = { ...details, building: true };
    assert.equal(state.mergeLiveDetails(running), undefined);
    assert.equal(state.updateDetails(running).targetChanged, true);
    assert.equal(state.currentDetails?.artifacts, undefined);
  });
  it("invalidates action identity, queue inheritance and workflow data on a changed timestamp", () => {
    const state = new BuildDetailsPanelState();
    state.resetForLoad(
      { environmentId: "env", scope: "global", url: "https://jenkins.example/" },
      buildUrl,
      "load"
    );
    state.updateDetails({ ...details, building: true, timestamp: 1, queueId: 41 });
    state.setPipelineRun({ stages: [], startTimeMillis: 2 });
    const old = state.actionRun;
    const change = state.updateDetails({ ...details, building: true, timestamp: 3 });
    assert.equal(change.targetChanged, true);
    assert.notEqual(state.actionRun, old);
    assert.equal(state.currentPipelineRun, undefined);
    assert.equal(state.actionRun?.queueId, undefined);
  });
  it.each(["queueId", "url", "timestamp"])(
    "keeps a stable live stream lightweight even when %s is omitted",
    async (field) => {
      vi.useFakeTimers();
      const state = new BuildDetailsPanelState();
      const running = { ...details, building: true, timestamp: 1000 };
      const artifacts = [{ fileName: "known", relativePath: "known" }];
      const read = vi
        .fn()
        .mockResolvedValueOnce({ ...running, queueId: 41, artifacts })
        .mockResolvedValue({ ...running, queueId: 41, [field]: undefined });
      const controller = createController(read, undefined, undefined, vi.fn(), state);
      try {
        state.applyInitialState(await controller.loadInitial(), undefined, undefined);
        controller.start();
        await vi.advanceTimersToNextTimerAsync();
        await vi.advanceTimersToNextTimerAsync();
        assert.equal(state.currentDetails?.artifacts, artifacts);
        assert.equal(state.actionRun?.queueId, 41);
        assert.deepEqual(
          read.mock.calls.map((call) => call[2].panel),
          ["summary", "live", "live"]
        );
      } finally {
        controller.dispose();
        vi.useRealTimers();
      }
    }
  );
  it.each([41, 42])(
    "recovers partial completion fields or revokes conflicting transfers for queue %s",
    async (queueId) => {
      vi.useFakeTimers();
      const state = new BuildDetailsPanelState();
      const actions = [{ causes: [{ userName: "Ada" }] }];
      const artifacts = [{ fileName: "known", relativePath: "known" }];
      const read = vi
        .fn()
        .mockResolvedValueOnce({ ...details, building: true, queueId: 41, actions, artifacts })
        .mockResolvedValueOnce({ ...details, duration: 500 })
        .mockResolvedValue({ ...details, queueId, artifacts: [] });
      const errors = vi.fn();
      const controller = createController(read, undefined, errors, vi.fn(), state);
      try {
        state.applyInitialState(await controller.loadInitial(), undefined, undefined);
        const selection = state.actionRun;
        controller.start();
        await vi.advanceTimersToNextTimerAsync();
        if (queueId === 41) {
          assert.deepEqual(state.currentDetails?.actions, actions);
          assert.deepEqual(state.currentDetails?.artifacts, []);
          assert.equal(state.currentDetails?.duration, 500);
        } else {
          assert.ok(selection?.inspectionRevoked);
          assert.equal(state.currentDetails?.building, true);
        }
        assert.match(JSON.stringify(errors.mock.calls), /incomplete/);
      } finally {
        controller.dispose();
        vi.useRealTimers();
      }
    }
  );
  it.each([true, false])(
    "uses terminal test counts unless the summary clears actions (omitted %s)",
    async (omitted) => {
      vi.useFakeTimers();
      const state = new BuildDetailsPanelState();
      const cause = { causes: [{ userName: "Ada" }] };
      const tests = { totalCount: 10, failCount: 2 };
      const read = vi
        .fn()
        .mockResolvedValueOnce({ ...details, building: true, actions: [cause, { totalCount: 1 }] })
        .mockResolvedValueOnce({ ...details, actions: [{}, tests] })
        .mockResolvedValue({ ...details, ...(!omitted && { actions: [] }) });
      const controller = createController(read, undefined, undefined, vi.fn(), state);
      try {
        state.applyInitialState(await controller.loadInitial(), undefined, undefined);
        controller.start();
        await vi.advanceTimersToNextTimerAsync();
        assert.deepEqual(state.currentDetails?.actions, omitted ? [cause, tests] : []);
      } finally {
        controller.dispose();
        vi.useRealTimers();
      }
    }
  );
  it("keeps the partial warning after a failed replacement read through later live polls", async () => {
    vi.useFakeTimers();
    const state = new BuildDetailsPanelState();
    const running = { ...details, building: true };
    const read = vi
      .fn()
      .mockResolvedValueOnce({ ...running, queueId: 41 })
      .mockResolvedValueOnce({ ...running, queueId: 42 })
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue({ ...running, queueId: 42 });
    const errors = vi.fn();
    const controller = createController(read, undefined, errors, vi.fn(), state);
    try {
      state.applyInitialState(await controller.loadInitial(), undefined, undefined);
      controller.start();
      await vi.advanceTimersToNextTimerAsync();
      await vi.advanceTimersToNextTimerAsync();
      assert.equal(read.mock.calls.length, 4);
      assert.match(JSON.stringify(errors.mock.calls.at(-1)), /incomplete/);
    } finally {
      controller.dispose();
      vi.useRealTimers();
    }
  });
  it("warns about a reduced summary on initial load and terminal hydration", async () => {
    vi.useFakeTimers();
    const state = new BuildDetailsPanelState();
    const reduced = { ...details, building: true };
    const terminal = { ...details };
    markIncompleteSummary(reduced);
    markIncompleteSummary(terminal);
    const read = vi
      .fn()
      .mockResolvedValueOnce(reduced)
      .mockResolvedValueOnce(details)
      .mockResolvedValue(terminal);
    const errors = vi.fn();
    const controller = createController(read, undefined, errors, undefined, state);
    try {
      const initial = await controller.loadInitial();
      assert.match(JSON.stringify(initial.errors), /incomplete/);
      state.applyInitialState(initial, undefined, undefined);
      controller.start();
      await vi.advanceTimersToNextTimerAsync();
      assert.match(JSON.stringify(errors.mock.calls.at(-1)), /incomplete/);
    } finally {
      controller.dispose();
      vi.useRealTimers();
    }
  });
  it("discards a delayed URL contradiction after newer verification", async () => {
    vi.useFakeTimers();
    const state = new BuildDetailsPanelState();
    const running = { ...details, building: true };
    const live = deferredDetails();
    const read = vi.fn().mockResolvedValueOnce(running).mockReturnValueOnce(live.promise);
    const errors = vi.fn();
    const controller = createController(read, undefined, errors, undefined, state);
    try {
      state.applyInitialState(await controller.loadInitial(), undefined, undefined);
      controller.start();
      await vi.advanceTimersToNextTimerAsync();
      state.updateDetails(await state.readBuildDetails(async () => running));
      live.resolve({ ...running, url: "https://jenkins.example/job/other/1/" });
      await vi.advanceTimersByTimeAsync(0);
      assert.equal(state.awaitingVerification, false);
      assert.doesNotMatch(JSON.stringify(errors.mock.calls), /conflicting run/);
    } finally {
      controller.dispose();
      vi.useRealTimers();
    }
  });
  it("rejects a different job before admitting its terminal response", async () => {
    vi.useFakeTimers();
    const state = new BuildDetailsPanelState();
    const mismatch = { ...details, url: "https://jenkins.example/job/other/1/", result: "SUCCESS" };
    const complete = vi.fn();
    const read = vi
      .fn()
      .mockResolvedValueOnce({ ...details, building: true })
      .mockResolvedValue(mismatch);
    const workflow = vi.fn(async () => undefined);
    const controller = createController(read, workflow, undefined, complete, state);
    const apply = vi.spyOn(ConsoleStreamManager.prototype, "applyResult");
    try {
      state.applyInitialState(await controller.loadInitial(), undefined, undefined);
      apply.mockClear();
      await assert.rejects(
        state.readBuildDetails(async () => mismatch),
        /conflicting/
      );
      controller.start();
      await vi.advanceTimersToNextTimerAsync();
      assert.equal(state.currentDetails?.building, true);
      assert.equal(complete.mock.calls.length, 0);
      assert.equal(workflow.mock.calls.length, 1);
      assert.equal(apply.mock.calls.length, 0);
      assert.ok(vi.getTimerCount());
    } finally {
      apply.mockRestore();
      controller.dispose();
      vi.useRealTimers();
    }
  });
  it.each([undefined, 2000])(
    "retains the scheduling constraint when a terminal observation omits it (summary %s)",
    async (timestamp) => {
      vi.useFakeTimers();
      const state = new BuildDetailsPanelState();
      const read = vi
        .fn()
        .mockResolvedValueOnce({ ...details, building: true, queueId: 41, timestamp: 3000 })
        .mockResolvedValueOnce({ ...details, queueId: 41, result: "SUCCESS" })
        .mockResolvedValue({ number: 1, url: buildUrl, timestamp, endTimeMillis: 2000 });
      const complete = vi.fn();
      const controller = createController(read, undefined, undefined, complete, state);
      try {
        state.applyInitialState(await controller.loadInitial(), undefined, undefined);
        controller.start();
        await vi.advanceTimersToNextTimerAsync();
        assert.equal(state.currentDetails?.timestamp, 3000);
        assert.equal(state.currentDetails?.building, timestamp !== undefined);
        assert.equal(complete.mock.calls.length, timestamp ? 0 : 1);
        assert.equal(!!state.actionRun?.inspectionRevoked, !!timestamp);
      } finally {
        controller.dispose();
        vi.useRealTimers();
      }
    }
  );
  it("retains a replacement queue ID through a partial running summary", async () => {
    vi.useFakeTimers();
    const state = new BuildDetailsPanelState();
    const running = { ...details, building: true };
    const read = vi
      .fn()
      .mockResolvedValueOnce({ ...running, queueId: 41 })
      .mockResolvedValueOnce({ ...running, queueId: 42 })
      .mockResolvedValue({ ...running, description: "replacement" });
    const controller = createController(read, undefined, undefined, vi.fn(), state);
    try {
      state.applyInitialState(await controller.loadInitial(), undefined, undefined);
      controller.start();
      await vi.advanceTimersToNextTimerAsync();
      assert.equal(state.currentDetails?.queueId, 42);
      assert.equal(state.actionRun?.queueId, 42);
      assert.equal(state.currentDetails?.description, "replacement");
    } finally {
      controller.dispose();
      vi.useRealTimers();
    }
  });
  it("retains corroborated static records and warns if completion hydration fails", async () => {
    vi.useFakeTimers();
    const state = new BuildDetailsPanelState();
    const actions = [{ causes: [{ userName: "Ada" }] }];
    const read = vi
      .fn()
      .mockResolvedValueOnce({ ...details, building: true, queueId: 8, actions })
      .mockResolvedValueOnce({ ...details, queueId: 8 })
      .mockRejectedValue(new Error("offline"));
    const errors = vi.fn();
    const controller = createController(read, undefined, errors, vi.fn(), state);
    try {
      state.applyInitialState(await controller.loadInitial(), undefined, undefined);
      controller.start();
      await vi.advanceTimersToNextTimerAsync();
      assert.deepEqual(state.currentDetails?.actions, actions);
      assert.equal(state.currentDetails?.building, false);
      assert.match(JSON.stringify(errors.mock.calls), /incomplete/);
    } finally {
      controller.dispose();
      vi.useRealTimers();
    }
  });
  it("retains completion evidence when optional fields are missing from the numbered summary", async () => {
    vi.useFakeTimers();
    const state = new BuildDetailsPanelState();
    const live = { ...details, result: "SUCCESS", queueId: 8, timestamp: 45 };
    const artifacts = [{ fileName: "x", relativePath: "x" }];
    const read = vi
      .fn()
      .mockResolvedValueOnce({ ...details, building: true, queueId: 8, timestamp: 45 })
      .mockResolvedValueOnce(live)
      .mockResolvedValue({ ...details, artifacts });
    const controller = createController(read, undefined, undefined, vi.fn(), state);
    try {
      state.applyInitialState(await controller.loadInitial(), undefined, undefined);
      controller.start();
      await vi.advanceTimersToNextTimerAsync();
      assert.deepEqual(state.currentDetails, { ...live, artifacts });
    } finally {
      controller.dispose();
      vi.useRealTimers();
    }
  });
  it("accepts stronger consistent queue evidence on terminal hydration", async () => {
    vi.useFakeTimers();
    const state = new BuildDetailsPanelState();
    const full = { ...details, queueId: 8, artifacts: [{ fileName: "x", relativePath: "x" }] };
    const read = vi
      .fn()
      .mockResolvedValueOnce({ ...details, building: true, queueId: 8 })
      .mockResolvedValueOnce(details)
      .mockResolvedValue(full);
    const controller = createController(read, undefined, undefined, vi.fn(), state);
    try {
      state.applyInitialState(await controller.loadInitial(), undefined, undefined);
      controller.start();
      await vi.advanceTimersToNextTimerAsync();
      assert.deepEqual(state.currentDetails, full);
    } finally {
      controller.dispose();
      vi.useRealTimers();
    }
  });

  it("retires console cursors when only inspection knew the old scheduling time", async () => {
    const state = new BuildDetailsPanelState();
    const running = { ...details, building: true };
    const controller = createController(
      async () => running,
      undefined,
      undefined,
      undefined,
      state
    );
    try {
      state.applyInitialState(await controller.loadInitial(), undefined, undefined);
      controller.selectConsoleRun(state.currentDetails);
      state.retainActionTimestamp(1000);
      assert.equal(state.currentDetails?.timestamp, undefined);
      state.updateDetails({ ...running, timestamp: 2000 });
      assert.equal(controller.selectConsoleRun(state.currentDetails), "replacement");
    } finally {
      controller.dispose();
    }
  });
  it.each(["conflict", "replacement"])(
    "discards delayed pending inputs across a newer %s",
    async (scenario) => {
      vi.useFakeTimers();
      const state = new BuildDetailsPanelState();
      const running = { ...details, building: true, queueId: 17 };
      const read = vi.fn().mockResolvedValueOnce(running);
      if (scenario === "replacement") read.mockRejectedValueOnce(new Error("offline"));
      else read.mockResolvedValueOnce(running);
      let release!: () => void;
      const inputs = vi
        .fn()
        .mockResolvedValueOnce([])
        .mockImplementationOnce(
          () =>
            new Promise((done) => {
              release = () => done([{ id: "stale", parameters: [] }]);
            })
        );
      const controller = createController(
        read,
        undefined,
        undefined,
        undefined,
        state,
        buildUrl,
        inputs
      );
      try {
        state.applyInitialState(await controller.loadInitial(), undefined, undefined);
        controller.start();
        await vi.advanceTimersToNextTimerAsync();
        if (scenario === "conflict") {
          await assert.rejects(
            state.readBuildDetails(async () => ({
              ...running,
              url: "https://jenkins.example/job/other/1/"
            })),
            /conflicting/
          );
        } else
          state.updateDetails(
            await state.readBuildDetails(async () => ({ ...running, queueId: 18 }))
          );
        release();
        await vi.advanceTimersByTimeAsync(0);
        assert.deepEqual(state.currentPendingInputs, []);
        assert.equal(state.awaitingVerification, scenario === "conflict");
        if (scenario === "conflict") {
          assert.ok(state.actionRun?.inspectionRevoked);
          state.updateDetails(await state.readBuildDetails(async () => running));
          assert.ok(!state.awaitingVerification && !state.actionRun?.inspectionRevoked);
        }
      } finally {
        controller.dispose();
        vi.useRealTimers();
      }
    }
  );
  it("orders numbered hydration by the initiating permalink observation", async () => {
    vi.useFakeTimers();
    const state = new BuildDetailsPanelState();
    const live = deferredDetails();
    const refresh = deferredDetails();
    const hydration = deferredDetails();
    const read = vi
      .fn()
      .mockResolvedValueOnce({ ...details, building: true })
      .mockReturnValueOnce(live.promise)
      .mockReturnValueOnce(hydration.promise);
    const controller = createController(
      read,
      undefined,
      undefined,
      undefined,
      state,
      new URL("../lastBuild/", buildUrl).href
    );
    try {
      state.applyInitialState(await controller.loadInitial(), undefined, undefined);
      controller.start();
      await vi.advanceTimersToNextTimerAsync();
      const newer = state.readBuildDetails(() => refresh.promise);
      live.resolve(details);
      await vi.advanceTimersByTimeAsync(0);
      assert.equal(read.mock.calls.length, 3);
      refresh.resolve({ number: 2, url: new URL("../2/", buildUrl).href, building: true });
      state.updateDetails(await newer);
      hydration.resolve(details);
      await vi.advanceTimersByTimeAsync(0);
      assert.equal(state.currentDetails?.number, 2);
      assert.ok(state.needsStatusPolling);
    } finally {
      controller.dispose();
      vi.useRealTimers();
    }
  });
  it.each(["manual", "fallback"])(
    "ignores pre-conflict %s input responses even after a compatible recovery",
    async (scenario) => {
      vi.useFakeTimers();
      const state = new BuildDetailsPanelState();
      const running = { ...details, building: true, queueId: 17 };
      const read = vi.fn().mockResolvedValueOnce(running).mockRejectedValue(new Error("offline"));
      let release!: () => void;
      const inputs = vi
        .fn()
        .mockResolvedValueOnce([])
        .mockImplementationOnce(
          () =>
            new Promise((done) => {
              release = () => done([{ id: "stale", parameters: [] }]);
            })
        );
      const controller = createController(
        read,
        undefined,
        undefined,
        undefined,
        state,
        buildUrl,
        inputs
      );
      try {
        state.applyInitialState(await controller.loadInitial(), undefined, undefined);
        const manual = scenario === "manual" ? controller.refreshPendingInputs() : undefined;
        if (!manual) {
          controller.start();
          await vi.advanceTimersToNextTimerAsync();
        }
        const target = state.runTarget;
        const selection = state.actionRun;
        state.rejectStatus();
        state.updateDetails(await state.readBuildDetails(async () => running));
        assert.equal(state.runTarget, target);
        assert.notEqual(state.actionRun, selection);
        release();
        await manual;
        await vi.advanceTimersByTimeAsync(0);
        assert.deepEqual(state.currentPendingInputs, []);
      } finally {
        controller.dispose();
        vi.useRealTimers();
      }
    }
  );
  it("requires a fresh summary when hydration fails during conflict recovery", async () => {
    vi.useFakeTimers();
    const state = new BuildDetailsPanelState();
    const running = { ...details, building: true };
    const read = vi
      .fn()
      .mockResolvedValueOnce(running)
      .mockResolvedValueOnce(running)
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(running);
    const controller = createController(read, undefined, undefined, undefined, state);
    try {
      state.applyInitialState(await controller.loadInitial(), undefined, undefined);
      state.rejectStatus();
      const revoked = state.actionRun;
      controller.start();
      await vi.advanceTimersToNextTimerAsync();
      assert.ok(state.awaitingVerification);
      await vi.advanceTimersToNextTimerAsync();
      assert.equal(state.awaitingVerification, false);
      assert.notEqual(state.actionRun, revoked);
      assert.ok(!state.actionRun?.inspectionRevoked && revoked?.inspectionRevoked);
      assert.deepEqual(
        read.mock.calls.map((call) => call[2].panel),
        ["summary", "live", "summary", "live", "summary"]
      );
    } finally {
      controller.dispose();
      vi.useRealTimers();
    }
  });
  it("pins terminal hydration when lastBuild advances between reads", async () => {
    vi.useFakeTimers();
    const state = new BuildDetailsPanelState();
    const permalink = new URL("../lastBuild/", buildUrl).href;
    const completed = vi.fn();
    const read = vi
      .fn()
      .mockResolvedValueOnce({ ...details, building: true })
      .mockResolvedValueOnce(details)
      .mockImplementation(async (_env, url) =>
        url === buildUrl ? details : { number: 2, building: true }
      );
    const input = vi.fn(async (_env: unknown, _url: string) => [{ id: "approve", parameters: [] }]);
    const controller = createController(
      read,
      undefined,
      undefined,
      completed,
      state,
      permalink,
      input
    );
    try {
      state.applyInitialState(await controller.loadInitial(), undefined, undefined);
      controller.start();
      await vi.advanceTimersToNextTimerAsync();
      assert.deepEqual(
        read.mock.calls.map((call) => call[1]),
        [permalink, permalink, buildUrl]
      );
      await controller.refreshPendingInputs();
      assert.deepEqual(
        input.mock.calls.map((call) => call[1]),
        [buildUrl, buildUrl, buildUrl]
      );
      assert.deepEqual(completed.mock.calls, [[details]]);
    } finally {
      controller.dispose();
      vi.useRealTimers();
    }
  });

  it("does not schedule a completion summary when a pending live poll is stopped", async () => {
    vi.useFakeTimers();
    const state = new BuildDetailsPanelState();
    const initial = { ...details, building: true, queueId: 12 };
    const pending = deferredDetails();
    const read = vi.fn().mockResolvedValueOnce(initial).mockReturnValueOnce(pending.promise);
    const controller = createController(read, undefined, undefined, undefined, state);
    try {
      state.applyInitialState(await controller.loadInitial(), undefined, undefined);
      controller.start();
      await vi.advanceTimersToNextTimerAsync();
      controller.stop();
      pending.resolve({ ...initial, building: false });
      await vi.advanceTimersByTimeAsync(10);
      assert.equal(read.mock.calls.length, 2);
      assert.equal(state.currentDetails?.building, true);
    } finally {
      controller.dispose();
      vi.useRealTimers();
    }
  });

  it("rejects mismatched live metadata and preserves read order on merged snapshots", async () => {
    const state = new BuildDetailsPanelState();
    state.resetForLoad(
      { environmentId: "env", scope: "global", url: "https://jenkins.example/" },
      buildUrl,
      "load"
    );
    const running = { ...details, timestamp: 45, building: true, queueId: 8 };
    state.updateDetails(running);
    assert.equal(state.mergeLiveDetails({ ...running, queueId: 9 }), undefined);
    assert.equal(state.mergeLiveDetails({ ...running, number: 2 }), undefined);
    assert.equal(state.mergeLiveDetails({ ...running, url: `${buildUrl}other/` }), undefined);
    assert.equal(state.mergeLiveDetails({ ...running, timestamp: 46 }), undefined);
    assert.equal(state.mergeLiveDetails({ ...running, building: false }), undefined);
    const live = state.mergeLiveDetails(await state.readBuildDetails(async () => running));
    assert.ok(live);
    state.updateDetails(await state.readBuildDetails(async () => ({ ...running, queueId: 10 })));
    assert.equal(state.updateDetails(live).superseded, true);
    assert.equal(state.currentDetails?.queueId, 10);
  });

  it("still reports completion when stopped during the completing poll's workflow fetch", async () => {
    let building = true;
    const state = new BuildDetailsPanelState();
    let workflowCalls = 0;
    let resolveWorkflow!: (value: JenkinsWorkflowRun | undefined) => void;
    let signalWorkflowStarted!: () => void;
    const workflowStarted = new Promise<void>((resolve) => {
      signalWorkflowStarted = resolve;
    });
    const completed: JenkinsBuildDetails[] = [];
    const controller = createController(
      async () => ({ ...details, building }),
      () => {
        workflowCalls += 1;
        if (workflowCalls === 1) {
          return Promise.resolve(undefined);
        }
        signalWorkflowStarted();
        return new Promise<JenkinsWorkflowRun | undefined>((resolve) => {
          resolveWorkflow = resolve;
        });
      },
      undefined,
      (value) => completed.push(value),
      state
    );

    try {
      state.applyInitialState(await controller.loadInitial(), undefined, undefined);
      building = false;
      controller.start();
      await workflowStarted;
      controller.stop();
      resolveWorkflow(undefined);
      await nextTurn();
      assert.equal(completed.length, 1);
      assert.equal(completed[0]?.building, false);
    } finally {
      controller.dispose();
    }
  });
});

it("discards a workflow identified as another numbered build", async () => {
  const controller = createController(
    async () => details,
    async () => ({ id: "2", stages: [{ id: "10", name: "Wrong build" }] })
  );
  try {
    assert.equal((await controller.loadInitial()).workflowRun, undefined);
  } finally {
    controller.dispose();
  }
});
