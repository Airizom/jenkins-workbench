import { describe, expect, it, vi, beforeEach } from "vitest";
import type { PaletteTargets } from "../src/commands/palette/PaletteTargets";
import type { Choice, PickerFlow } from "../src/ui/PickerFlow";
import { PIPELINE_RUN_CLASS } from "../src/jenkins/types";
import { JenkinsRequestError } from "../src/jenkins/errors";
import * as stub from "./helpers/vscodeStub";

const showErrorMessage = vi.fn();
const showWarningMessage = vi.fn(
  async (_text: string, _options: unknown, action: string) => action
);
const showInformationMessage = vi.fn();
vi.doMock("vscode", () => ({
  ...stub,
  ProgressLocation: { Notification: 1 },
  window: {
    showErrorMessage,
    showWarningMessage,
    showInformationMessage,
    withProgress: (
      _options: unknown,
      run: (progress: unknown, token: { isCancellationRequested: boolean }) => Promise<unknown>
    ) => run({}, { isCancellationRequested: false })
  }
}));
const { createBulkCommandHandler } = await import("../src/commands/BulkCommand");
const { resolveBulkActionTargets } = await import("../src/commands/bulk/BulkActionTargets");
const { pickFollow, pickPendingInput, pickRunning, pickQueueForCancellation } = await import(
  "../src/commands/palette/ActiveWork"
);
const { discoverRunning } = await import("../src/commands/palette/ActiveDiscovery");
const { pickBulk } = await import("../src/commands/palette/ActiveBulk");
const { removeMissingPins } = await import("../src/commands/pin/PinCommandHandlers");
const environment = {
  scope: "workspace" as const,
  environmentId: "id",
  name: "CI",
  url: "https://jenkins.example/"
};
const jobUrl = `${environment.url}job/sample/job/feat%252Ftest/`;
const run = {
  number: 9,
  queueId: 34,
  _class: PIPELINE_RUN_CLASS,
  building: true,
  url: `${jobUrl}9/`,
  timestamp: Date.now() - 60000
};
const entry = { name: "demo", url: jobUrl, color: "blue_anime", kind: "pipeline" };
const queue = {
  id: 8,
  taskUrl: jobUrl,
  inQueueSince: Date.now() - 9000,
  name: "task",
  reason: "Waiting for a free executor"
};
const summary = {
  awaitingInput: true,
  count: 2,
  inputs: [
    { id: "go", message: "Deploy?", signature: "s" },
    { id: "hold", message: "Canary?", signature: "t" }
  ]
};
type Load = (
  signal: AbortSignal,
  publish: (rows: Choice<unknown>[]) => void
) => Promise<Choice<unknown>[]>;
function fixture() {
  const rows = new Map<string, Choice<unknown>[]>();
  const controller = new AbortController();
  const many = async (key: string, _placeholder: string, load: Load) => {
    const items = await load(controller.signal, () => {});
    rows.set(key, items);
    return items.flatMap((item) => (item.value && item.value !== "job" ? [item.value] : []));
  };
  const flow = {
    many,
    pick: async (...args: Parameters<typeof many>) => (await many(...args))[0],
    signal: controller.signal
  } as unknown as PickerFlow;
  const data = {
    getNodes: vi.fn().mockResolvedValue([{ oneOffExecutors: [{ currentExecutable: run }] }]),
    getQueueItems: vi.fn().mockResolvedValue([queue]),
    getBuildStopState: vi.fn().mockResolvedValue({ ...run, className: PIPELINE_RUN_CLASS }),
    getBuildsForJob: vi.fn().mockResolvedValue([run]),
    getJob: vi.fn(),
    getPendingInputActions: vi
      .fn()
      .mockResolvedValue(summary.inputs.map((input) => ({ ...input, parameters: [] }))),
    approveInput: vi.fn(),
    rejectInput: vi.fn(),
    iterateJobsForEnvironment: vi.fn(() => [[]] as unknown[][])
  };
  const tracker = {
    isFollowingQueueItem: vi.fn(() => false),
    getObservedBuildState: vi.fn(() => "available"),
    followQueueItem: vi.fn(),
    follow: vi.fn()
  };
  const pending = {
    getSummary: vi.fn().mockResolvedValue(summary),
    refreshSummary: vi.fn().mockResolvedValue(summary)
  };
  const refreshHost = { fullEnvironmentRefresh: vi.fn(() => ({ executed: true })) };
  const entries = [
    { scope: "workspace", environmentId: "id", jobUrl },
    { scope: "workspace", environmentId: "id", jobUrl: jobUrl.slice(environment.url.length) },
    {
      scope: "workspace",
      environmentId: "id",
      jobUrl: jobUrl.replace("job/sample", "view/all/job/sample")
    },
    { scope: "global", environmentId: "id", jobUrl }
  ];
  const pins = {
    listPinnedJobs: vi.fn().mockResolvedValue(entries),
    listPinnedJobsForEnvironment: vi.fn().mockResolvedValue(entries.slice(0, 1)),
    removePin: vi.fn().mockResolvedValue(true)
  };
  const watches = { listWatchedJobs: vi.fn().mockResolvedValue(entries) };
  const jobs = vi.fn().mockResolvedValue([{ environment, entry }]);
  const current = vi.fn(() => true);
  const palette = {
    data,
    tracker,
    run: (_title: string, select: (flow: PickerFlow) => Promise<unknown>) => select(flow),
    current,
    environment: async () => environment,
    environments: async () => [environment],
    activeBuild: () => undefined,
    selection: () => [],
    activityOptions: {
      collection: {
        pendingInputLookupConcurrency: 2,
        pendingInputCandidateLimit: 2,
        pendingInputBuildLookupLimit: 5,
        maxFolderRequests: 100,
        maxScanResults: 100,
        jobSearchBatchSize: 20
      }
    },
    pending,
    jobs,
    pins,
    watches,
    store: { listEnvironmentsWithScope: async () => [{ ...environment, id: "id" }] }
  } as unknown as PaletteTargets;
  return {
    palette,
    controller,
    flow,
    rows,
    data,
    pending,
    tracker,
    jobs,
    pins,
    refreshHost,
    current
  };
}
beforeEach(() => {
  vi.clearAllMocks();
});

describe("active work from the palette", () => {
  it("strengthens an executor row from the later activity summary without duplicating it", async () => {
    const { palette, flow, data } = fixture();
    data.getNodes.mockResolvedValue([
      { executors: [{ currentExecutable: { ...run, queueId: undefined } }] }
    ]);
    data.iterateJobsForEnvironment.mockReturnValue([[entry]]);
    data.getBuildsForJob.mockResolvedValue([run]);
    const results = await pickRunning(palette, flow, "stop");
    expect(results).toMatchObject([{ queueId: 34 }]);
  });
  it.each([true, false])(
    "filters followed subscriptions with merged queue evidence (panel %s)",
    async (panel) => {
      const { palette, data, tracker } = fixture();
      if (panel)
        palette.activeBuild = vi.fn().mockReturnValue({
          environment,
          buildUrl: run.url,
          buildNumber: 9,
          isBuilding: true,
          queueId: 34
        });
      data.getNodes.mockResolvedValue([
        { executors: [{ currentExecutable: { ...run, queueId: undefined } }] }
      ]);
      data.iterateJobsForEnvironment.mockReturnValue([[entry]]);
      data.getBuildsForJob.mockResolvedValue([run]);
      tracker.getObservedBuildState.mockImplementation((...args: unknown[]) =>
        (args[0] as { queueId?: number }).queueId === 34 ? "following" : "available"
      );
      const emit = vi.fn();
      await discoverRunning(
        palette,
        environment,
        "follow",
        new AbortController().signal,
        emit,
        vi.fn()
      );
      expect(emit.mock.calls.filter(([row]) => row.value)).toHaveLength(0);
      expect(tracker.getObservedBuildState).toHaveBeenCalledWith(
        expect.objectContaining({ queueId: 34 })
      );
    }
  );
  it("merges a configured view alias before deciding what can be followed", async () => {
    const { palette, data, tracker, flow } = fixture();
    palette.activeBuild = vi.fn().mockReturnValue({
      environment,
      sourceUrlKind: "configured",
      buildUrl: run.url.replace("/job/sample/", "/view/All/job/sample/"),
      buildNumber: 9,
      isBuilding: true,
      queueId: 34
    });
    data.getNodes.mockResolvedValue([
      { executors: [{ currentExecutable: { ...run, queueId: undefined } }] }
    ]);
    const results = await pickRunning(palette, flow, "stop");
    expect(results).toMatchObject([{ queueId: 34, suggested: true }]);
    tracker.getObservedBuildState.mockImplementation((...args: unknown[]) =>
      (args[0] as { queueId?: number }).queueId === 34 ? "following" : "available"
    );
    const emit = vi.fn();
    await discoverRunning(palette, environment, "follow", flow.signal, emit, vi.fn());
    expect(emit).not.toHaveBeenCalled();
  });
  it("retains executor queue identity across Find by job even without panel context", async () => {
    const { palette, flow, data, tracker, rows } = fixture();
    palette.job = vi.fn().mockResolvedValue({ environment, entry });
    data.getBuildsForJob.mockResolvedValue([{ ...run, queueId: -1 }]);
    tracker.getObservedBuildState.mockImplementation((...args: unknown[]) =>
      (args[0] as { queueId?: number }).queueId === 34 ? "following" : "available"
    );
    const cancelled = new Error("done");
    flow.pick = (async (key: string, _prompt: string, load: Load) => {
      const items = await load(flow.signal, () => {});
      rows.set(key, items);
      if (key === "runs") return "job";
      throw cancelled;
    }) as PickerFlow["pick"];
    await expect(pickRunning(palette, flow, "follow")).rejects.toBe(cancelled);
    expect(rows.get("job-runs")?.map((item) => item.value)).toEqual([{ numberEntry: true }]);
    expect(tracker.getObservedBuildState).toHaveBeenLastCalledWith(
      expect.objectContaining({ queueId: 34 })
    );
  });
  it("uses matching panel evidence for targeted job and number searches", async () => {
    const { palette, data, tracker, flow } = fixture();
    palette.activeBuild = vi.fn().mockReturnValue({
      environment,
      buildUrl: run.url,
      buildNumber: 9,
      isBuilding: true,
      queueId: 34
    });
    data.getBuildsForJob.mockResolvedValue([{ ...run, queueId: -1 }]);
    data.getBuildStopState.mockResolvedValue({ ...run, queueId: -1 });
    tracker.getObservedBuildState.mockImplementation((...args: unknown[]) =>
      (args[0] as { queueId?: number }).queueId === 34 ? "following" : "available"
    );
    const emit = vi.fn();
    for (const exact of [
      undefined,
      { environment, buildUrl: run.url, buildNumber: 9, isBuilding: true, label: "test #9" }
    ]) {
      await discoverRunning(
        palette,
        environment,
        "follow",
        flow.signal,
        emit,
        vi.fn(),
        { ...entry, kind: "pipeline", fullName: "demo", path: [] },
        exact
      );
    }
    expect(tracker.getObservedBuildState).toHaveBeenCalledTimes(2);
    expect(emit).not.toHaveBeenCalled();
  });
  it("keeps queue evidence when the final status reports an unknown ID", async () => {
    const { palette, data, tracker } = fixture();
    data.getBuildStopState.mockImplementation(async () => {
      tracker.getObservedBuildState.mockImplementation((...args: unknown[]) =>
        (args[0] as { queueId?: number }).queueId === 34 ? "following" : "available"
      );
      return { ...run, queueId: -1 };
    });
    await pickFollow(palette, "build");
    expect(tracker.getObservedBuildState).toHaveBeenLastCalledWith(
      expect.objectContaining({ queueId: 34 })
    );
    expect(tracker.follow).not.toHaveBeenCalled();
  });
  it("preserves an active panel queue ID and rejects contradictory executor evidence", async () => {
    const { palette, data, flow } = fixture();
    palette.activeBuild = vi.fn().mockReturnValue({
      environment,
      buildUrl: run.url,
      buildNumber: 9,
      isBuilding: true,
      queueId: 34
    });
    data.getNodes.mockResolvedValue([
      { executors: [{ currentExecutable: { ...run, queueId: undefined } }] }
    ]);
    expect((await pickRunning(palette, flow, "stop"))[0]).toMatchObject({
      queueId: 34,
      suggested: true
    });
    const emit = vi.fn(),
      warn = vi.fn();
    data.getNodes.mockResolvedValue([
      { executors: [{ currentExecutable: { ...run, queueId: 36 } }] }
    ]);
    await discoverRunning(palette, environment, "stop", flow.signal, emit, warn);
    expect(emit).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("changed"));
  });
  it("labels truncated automatic activity windows and a zero discovery budget", async () => {
    const { palette, data, flow } = fixture();
    data.getNodes.mockResolvedValue([]);
    data.iterateJobsForEnvironment.mockReturnValue([[entry]]);
    data.getBuildsForJob.mockResolvedValue(Array(5).fill({ ...run, building: false }));
    const warn = vi.fn();
    await discoverRunning(palette, environment, "input", flow.signal, vi.fn(), warn);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("latest 5"));
    palette.activityOptions.collection.pendingInputCandidateLimit = 0;
    await discoverRunning(palette, environment, "input", flow.signal, vi.fn(), warn);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("limit reached"));
  });
  it("abandons all missing pin checks after the controller changes", async () => {
    const { palette, pins, data, current, refreshHost } = fixture();
    pins.listPinnedJobsForEnvironment.mockResolvedValue(Array(10).fill({ jobUrl }));
    data.getJob.mockImplementation(async () => {
      current.mockReturnValue(false);
      throw new JenkinsRequestError("missing", 404);
    });
    await removeMissingPins(palette.data, palette.pins, refreshHost, undefined, palette);
    expect(data.getJob.mock.calls.length).toBeLessThanOrEqual(3);
    expect(data.getJob).toHaveBeenCalled();
    expect(pins.removePin).not.toHaveBeenCalled();
    expect(showWarningMessage).not.toHaveBeenCalled();
  });

  it("combines suspended runs with unrelated executor work", async () => {
    const { palette, flow, data } = fixture();
    data.iterateJobsForEnvironment.mockReturnValue([[entry]]);
    data.getBuildsForJob.mockResolvedValue([
      run,
      { ...run, number: 2, queueId: 4, url: `${jobUrl}2/` }
    ]);
    const picked = await pickRunning(palette, flow, "stop");
    expect(picked.map((b) => b.buildNumber)).toEqual([9, 2]);
  });
  it("checks an older suspended numbered run and still requires explicit acceptance", async () => {
    const { palette, flow, data } = fixture();
    palette.job = vi
      .fn()
      .mockResolvedValue({ environment, entry: { ...entry, path: [], fullName: "demo" } });
    data.getBuildsForJob.mockResolvedValue([]);
    const numbered = { ...run, number: 2, queueId: 4, url: `${jobUrl}2/` };
    data.getBuildStopState.mockResolvedValue({ ...numbered, className: PIPELINE_RUN_CLASS });
    palette.data.getBuildDetails = vi.fn().mockResolvedValue(numbered);
    const pick = vi.spyOn(flow, "pick").mockResolvedValueOnce("job");
    flow.input = vi.fn().mockResolvedValue("2");
    const result = await pickRunning(palette, flow, "input");
    expect(result[0].buildNumber).toEqual(2);
    expect(pick.mock.calls.map(([key]) => key)).toEqual(["runs", "job-runs", "numbered-run"]);
  });
  it("offers only unique nonempty input IDs in their original order", async () => {
    const { palette, pending, refreshHost, rows } = fixture();
    const [go, hold] = summary.inputs;
    pending.getSummary.mockResolvedValue({
      ...summary,
      inputs: [{ id: "dup" }, hold, {}, { id: "" }, go, { id: "dup" }]
    });
    await pickPendingInput(palette, refreshHost, "approve");
    expect(rows.get("input")?.map((item) => item.id)).toEqual(["hold", "go"]);
  });
  it("distinguishes parallel inputs with identical messages", async () => {
    const { palette, pending, refreshHost, rows } = fixture();
    pending.getSummary.mockResolvedValue({
      ...summary,
      inputs: summary.inputs.map((item) => ({ ...item, message: "Deploy?" }))
    });
    await pickPendingInput(palette, refreshHost, "approve");
    expect(rows.get("input")?.map((i) => i.description)).toEqual([
      expect.stringContaining("Input go"),
      expect.stringContaining("Input hold")
    ]);
  });
  it.each(["stop", "terminate", "kill"] as const)(
    "offers eligible builds through %s and keeps an explicit target out of the picker",
    async (action) => {
      const { palette, rows, data } = fixture();
      data.getNodes.mockResolvedValue([
        {
          executors: [
            { currentExecutable: run },
            { currentExecutable: { ...run, building: false } },
            {
              currentExecutable: {
                ...run,
                number: 3,
                url: `${jobUrl}3/`,
                _class: "hudson.model.FreeStyleBuild"
              }
            }
          ],
          oneOffExecutors: [{ currentExecutable: run }]
        }
      ]);
      const execute = vi.fn();
      const resolve = vi.fn(() => []);
      const handler = createBulkCommandHandler(
        { palette, treeBulkSelection: { resolve }, bulkActionService: { run: execute } },
        action
      );
      await handler();
      expect(resolve).not.toHaveBeenCalled();
      expect(execute.mock.calls[0][1]).toHaveLength(action === "stop" ? 2 : 1);
      expect(rows.get("runs")?.[0]).toMatchObject({
        label: "sample/feat/test #9",
        description: expect.stringContaining("CI · workspace")
      });
      expect(data.iterateJobsForEnvironment).toHaveBeenCalledOnce();
      await handler({} as never);
      expect(resolve).toHaveBeenCalledTimes(1);
      expect(data.getNodes).toHaveBeenCalledTimes(1);
    }
  );
  it("does not act on a stale controller or cancelled selection", async () => {
    const { palette, current } = fixture();
    const execute = vi.fn();
    const handler = createBulkCommandHandler(
      { palette, treeBulkSelection: { resolve: vi.fn() }, bulkActionService: { run: execute } },
      "cancel"
    );
    current.mockReturnValue(false);
    await handler();
    expect(execute).not.toHaveBeenCalled();
    current.mockReturnValue(true);
    palette.run = vi.fn().mockResolvedValue(undefined);
    await handler();
    expect(execute).not.toHaveBeenCalled();
  });
  it("uses bounded running candidates to find pending builds without executors", async () => {
    const { palette, data, flow } = fixture();
    data.getNodes.mockResolvedValue([]);
    data.iterateJobsForEnvironment.mockReturnValue([
      [{ ...entry, color: "blue" }, entry, entry, entry]
    ]);
    const builds = await pickRunning(palette, flow, "input");
    expect(builds).toHaveLength(1);
    expect(data.getBuildsForJob.mock.calls.length).toBeLessThanOrEqual(2);
    expect(data.getBuildsForJob).toHaveBeenCalledWith(
      environment,
      jobUrl,
      5,
      expect.objectContaining({ detailLevel: "summary", bypassCache: true })
    );
    expect(data.getPendingInputActions).not.toHaveBeenCalled();
  });
  it("does not emit cancelled or replaced executor reads", async () => {
    const { palette, data, controller } = fixture();
    const emit = vi.fn();
    data.getNodes.mockImplementation(async () => {
      controller.abort();
      return [{ oneOffExecutors: [{ currentExecutable: run }] }];
    });
    await discoverRunning(palette, environment, "stop", controller.signal, emit, vi.fn());
    expect(emit).not.toHaveBeenCalled();
    expect(data.iterateJobsForEnvironment).not.toHaveBeenCalled();
  });
  it("uses the exact pending input and rechecks the selected run", async () => {
    const { palette, data, pending, refreshHost, rows } = fixture();
    await pickPendingInput(palette, refreshHost, "approve");
    expect(rows.get("input")?.map((item) => item.label)).toEqual(["Deploy?", "Canary?"]);
    expect(pending.refreshSummary).toHaveBeenCalled();
    expect(data.approveInput).toHaveBeenCalledWith(environment, run.url, "go", expect.anything());
    expect(refreshHost.fullEnvironmentRefresh).toHaveBeenCalledTimes(1);
  });
  it.each(["approve", "reject"] as const)(
    "blocks %s when the selected input or run changes",
    async (action) => {
      const { palette, data, pending, refreshHost } = fixture();
      pending.refreshSummary.mockResolvedValueOnce({ ...summary, inputs: [summary.inputs[1]] });
      await pickPendingInput(palette, refreshHost, action);
      data.getBuildStopState.mockResolvedValue({ ...run, queueId: 99 });
      await pickPendingInput(palette, refreshHost, action);
      expect(data.approveInput).not.toHaveBeenCalled();
      expect(data.rejectInput).not.toHaveBeenCalled();
      expect(refreshHost.fullEnvironmentRefresh).not.toHaveBeenCalled();
      expect(showErrorMessage).toHaveBeenCalledTimes(2);
      if (action === "reject")
        expect(showWarningMessage).toHaveBeenCalledWith(
          expect.stringContaining("aborted"),
          { modal: true },
          "Reject"
        );
    }
  );
  it("shows queue identity and safe waiting reasons without searching jobs", async () => {
    const { palette, data, flow, rows } = fixture();
    data.getQueueItems.mockResolvedValue([
      queue,
      { ...queue, id: 10, reason: "password=private" },
      { ...queue, id: -1 }
    ]);
    const items = await pickQueueForCancellation(palette, flow);
    expect(items).toHaveLength(2);
    expect(rows.get("queue")?.[0]).toMatchObject({
      label: "sample / feat/test · Queue #8",
      detail: queue.reason,
      description: expect.stringContaining("Waiting")
    });
    expect(rows.get("queue")?.[1].detail).toBeUndefined();
    expect(data.iterateJobsForEnvironment).not.toHaveBeenCalled();
  });
  it("uses the shared tracker and checks for duplicate follows", async () => {
    const { palette, tracker } = fixture();
    await pickFollow(palette, "queue");
    expect(tracker.followQueueItem).toHaveBeenCalledWith(expect.objectContaining({ queueId: 8 }));
    tracker.isFollowingQueueItem.mockReturnValue(true);
    await pickFollow(palette, "queue");
    expect(tracker.followQueueItem).toHaveBeenCalledTimes(1);
    await pickFollow(palette, "build");
    expect(tracker.follow).toHaveBeenCalledWith(
      expect.objectContaining({ buildNumber: 9 }),
      "configured"
    );
  });
  it.each(["unwatch", "unpin"] as const)(
    "loads local entries only and deduplicates aliases for %s",
    async (action) => {
      const { palette, jobs, data } = fixture();
      const selected = await pickBulk(palette, action);
      expect(selected).toHaveLength(1);
      const target = resolveBulkActionTargets(action, selected ?? []).targets[0];
      expect(target.kind === "job" && target.aliases).toHaveLength(3);
      expect(jobs).not.toHaveBeenCalled();
      expect(data.iterateJobsForEnvironment).not.toHaveBeenCalled();
    }
  );
  it.each(["watch", "pin"] as const)("uses the bulk job selector for %s", async (action) => {
    const { palette, jobs } = fixture();
    expect(await pickBulk(palette, action)).toMatchObject([
      { picked: "job", item: { environment, jobUrl, jobKind: "pipeline" } }
    ]);
    expect(jobs).toHaveBeenCalledTimes(1);
  });
  it.each([404, 403, 500])(
    "only removes user-confirmed missing pins on 404, status %i",
    async (code) => {
      const { palette, data, pins, refreshHost } = fixture();
      pins.listPinnedJobsForEnvironment.mockResolvedValue([
        { jobUrl: jobUrl.slice(environment.url.length) }
      ]);
      data.getJob.mockRejectedValue(new JenkinsRequestError("request failed", code));
      await removeMissingPins(palette.data, palette.pins, refreshHost, undefined, palette);
      expect(data.getJob).toHaveBeenCalledWith(environment, jobUrl);
      expect(pins.removePin).toHaveBeenCalledTimes(code === 404 ? 1 : 0);
      if (code === 404) {
        expect(showWarningMessage).toHaveBeenCalledWith(
          expect.any(String),
          expect.objectContaining({ detail: "sample / feat%2Ftest" }),
          "Remove Pins"
        );
        expect(pins.removePin.mock.calls[0][2]).toBe(jobUrl.slice(environment.url.length));
      }
      expect(showWarningMessage).toHaveBeenCalledTimes(code === 404 ? 1 : 0);
    }
  );
});
