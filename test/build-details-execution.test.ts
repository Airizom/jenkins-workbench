import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, expect, vi } from "vitest";
import { toPipelineRun } from "../src/jenkins/pipeline/JenkinsPipelineAdapter";
import type { JenkinsBuildDetails, JenkinsNode } from "../src/jenkins/types";
import { formatBuildDetailsHeaderLabels } from "../src/panels/buildDetails/BuildDetailsFormatters";
import { buildTiming } from "../src/panels/buildDetails/inspection/BuildTiming";
import type { InspectionContext } from "../src/panels/buildDetails/inspection/InspectionContext";
import {
  elapsedTimes,
  isExecutionModel,
  isExecutionRequest
} from "../src/panels/buildDetails/shared/Execution";
import { Execution } from "../src/panels/buildDetails/webview/components/Execution";
import * as stub from "./helpers/vscodeStub";

const executeCommand = vi.fn();
const openExternal = vi.fn();
vi.doMock("vscode", () => ({ ...stub, commands: { executeCommand }, env: { openExternal } }));
const { ExecutionSection } = await import("../src/panels/buildDetails/inspection/Execution");

const url = "https://jenkins.test/root/job/branch/42/";
const run: JenkinsBuildDetails = {
  number: 42,
  url,
  building: false,
  timestamp: 1000,
  queueId: 123
};
const signal = new AbortController().signal;
function context(details: JenkinsBuildDetails = run) {
  return {
    details,
    environment: { environmentId: "dev", scope: "workspace", url: "https://jenkins.test/root/" },
    buildUrl: url,
    jobUrl: "https://jenkins.test/root/job/branch/",
    assertCurrent: vi.fn(),
    data: { getNodes: vi.fn(), getQueueItem: vi.fn() }
  } as unknown as InspectionContext;
}
const agent: JenkinsNode & { nodeUrl: string } = {
  name: "linux",
  displayName: "linux",
  assignedLabels: [{ name: "docker" }],
  offline: false,
  temporarilyOffline: false,
  nodeUrl: "https://jenkins.test/root/computer/linux/"
};

describe("Build timing", () => {
  it("checks the verified scheduling timestamp even when the last response omits it", async () => {
    const ctx = context({ ...run, timestamp: undefined, endTimeMillis: 2000 });
    ctx.selectedTimestamp = 3000;
    const model = await new ExecutionSection(ctx).handle({ kind: "load" }, signal);
    expect(model?.timing.scheduled).toBe(3000);
    expect(model?.timing.completed).toBeUndefined();
  });
  it("withholds execution and estimate deltas disproven by terminal timing", () => {
    for (const duration of [5000, 20000]) {
      const details = {
        ...run,
        timestamp: 10000,
        endTimeMillis: 12000,
        estimatedDuration: 3000,
        duration
      };
      const timing = buildTiming(details);
      expect(timing.duration).toBeUndefined();
      expect(elapsedTimes(timing, 15000).difference).toBeUndefined();
      expect(formatBuildDetailsHeaderLabels(details).durationLabel).toBe("Unknown");
    }
  });
  it("rejects queue metrics longer than the entire build even without an execution start", () => {
    for (const inQueueSince of [undefined, 1000]) {
      expect(
        buildTiming({ ...run, inQueueSince, endTimeMillis: 3000, queueDurationMillis: 5000 })
          .queueDuration
      ).toBeUndefined();
    }
  });
  it("rejects completion before queue entry without a reported execution start", () => {
    const timing = buildTiming({ ...run, inQueueSince: 3000, endTimeMillis: 2000 });
    expect(timing.completed).toBeUndefined();
    expect(elapsedTimes(timing, 5000).total).toBeUndefined();
  });
  it("reports scheduling, queue, executor and final wall time separately", () => {
    const timing = buildTiming({
      ...run,
      estimatedDuration: 3000,
      duration: 4000,
      inQueueSince: 1100,
      startTimeInMillis: 2000
    });
    expect(timing).toMatchObject({
      scheduled: 1000,
      queued: 1100,
      queueDuration: 900,
      started: 2000,
      completed: 6000,
      duration: 4000
    });
    expect(elapsedTimes(timing, 10000)).toEqual({ total: 5000, duration: 4000, difference: 1000 });
  });
  it("uses positive TimeInQueueAction durations and ignores unrelated plugin fields", () => {
    const actions = [
      { _class: "other", queuingDurationMillis: 999 },
      { _class: "jenkins.metrics.impl.TimeInQueueAction", queuingDurationMillis: 800 }
    ];
    expect(buildTiming({ ...run, actions }).queueDuration).toBe(800);
    expect(buildTiming({ ...run, actions: actions.slice(0, 1) }).queueDuration).toBeUndefined();
  });
  it("uses a live clock only for running builds and handles workflow timing without stages", () => {
    const workflow = toPipelineRun({
      status: "IN_PROGRESS",
      stages: [],
      startTimeMillis: 3000,
      endTimeMillis: 7000,
      durationMillis: 4000,
      queueDurationMillis: 2000
    });
    const timing = buildTiming({ ...run, estimatedDuration: 8000, building: true }, workflow);
    expect(timing.completed).toBeUndefined();
    expect(elapsedTimes(timing, 8000)).toEqual({ duration: 5000, difference: -3000, total: 7000 });
    expect(elapsedTimes(timing, 1000).duration).toBeUndefined();
    const final = buildTiming({ ...run, duration: 6000, result: "ABORTED" }, workflow);
    expect(final.completed).toBe(9000);
    expect(elapsedTimes(final, 100000).duration).toBe(6000);
  });
  it("never promotes schedule time to execution start and omits placeholder durations", () => {
    expect(
      buildTiming({ ...run, duration: 0, estimatedDuration: -1, result: "ABORTED" }).duration
    ).toBeUndefined();
    expect(
      buildTiming({ ...run, duration: 0, result: "NOT_BUILT", startTimeMillis: 2000 }).started
    ).toBeUndefined();
    expect(
      buildTiming({ ...run, duration: 100, endTimeMillis: 500, startTimeMillis: 3000 }).completed
    ).toBeUndefined();
    expect(buildTiming({ ...run, duration: Number.NaN }).started).toBeUndefined();
    expect(formatBuildDetailsHeaderLabels({ ...run, building: true }).durationLabel).toContain(
      "since scheduling"
    );
    expect(
      formatBuildDetailsHeaderLabels({ ...run, result: "NOT_BUILT", duration: 0 }).durationLabel
    ).toBe("Unknown");
  });
});

describe("Execution inspector", () => {
  it("discards stale node reads, handles an offline agent and marks bounded results", async () => {
    const ctx = context({ ...run, builtOn: "linux", building: true });
    const section = new ExecutionSection(ctx);
    const controller = new AbortController();
    vi.mocked(ctx.data.getNodes).mockResolvedValue([
      { ...agent, offline: true, executors: [{ number: 0, currentExecutable: run }] }
    ]);
    const pending = section.handle({ kind: "inventory" }, controller.signal);
    controller.abort();
    await expect(pending).rejects.toThrow();
    expect((await section.handle({ kind: "load" }, signal))?.inventory).toBe("idle");
    const model = await section.handle({ kind: "inventory" }, signal);
    expect(model?.allocations[0]).toMatchObject({ name: "linux", offline: true, executors: [] });
    ctx.pipeline = toPipelineRun({
      stages: Array.from({ length: 120 }, (_, i) => ({ name: "run", execNode: `worker${i}` }))
    });
    const large = await section.handle({ kind: "load" }, signal);
    expect(large?.pages).toBe(2);
    const last = await section.handle({ kind: "page", page: 1 }, signal);
    expect(last?.allocations.at(-1)?.name).toBe("worker119");
    expect(last?.allocations.length).toBe(20);
    ctx.pipeline = toPipelineRun({
      stages: Array.from({ length: 68 }, (_, i) => ({ name: `step${i}`, execNode: "linux" }))
    });
    const grouped = await section.handle({ kind: "load" }, signal);
    expect(grouped?.allocations.flatMap((node) => node.stages)).toHaveLength(68);
    expect(large?.allocations.length).toBe(100);
  });
  it("retains parallel and step allocations without making an inventory request until requested", async () => {
    const ctx = context({
      ...run,
      builtOn: "stale",
      _class: "org.jenkinsci.plugins.workflow.job.WorkflowRun"
    });
    ctx.pipeline = toPipelineRun({
      stages: [
        { name: "Prepare", execNode: "linux" },
        {
          name: "Tests",
          branches: [
            { name: "Unit", execNode: "linux" },
            { name: "Browser", steps: [{ name: "Chrome", execNode: "desktop" }] },
            { name: "Ignored", execNode: "stale", status: "NOT_EXECUTED" }
          ]
        }
      ]
    });
    const section = new ExecutionSection(ctx);
    const initial = await section.handle({ kind: "load" }, signal);
    expect(initial?.allocations).toEqual([
      { name: "linux", controller: false, stages: ["Prepare", "Tests › Unit"] },
      { name: "desktop", controller: false, stages: ["Tests › Browser"] }
    ]);
    expect(ctx.data.getNodes).not.toHaveBeenCalled();
    vi.mocked(ctx.data.getNodes).mockResolvedValue([agent]);
    const loaded = await section.handle({ kind: "inventory" }, signal);
    expect(isExecutionModel(loaded)).toBe(true);
    expect(loaded?.allocations[0]?.labels).toEqual(["docker"]);
    const targetId = loaded?.allocations[0]?.targetId ?? "";
    expect(isExecutionRequest({ kind: "node", targetId })).toBe(true);
    expect(JSON.stringify(loaded)).not.toContain(agent.nodeUrl);
    await section.handle({ kind: "node", targetId: "invalid" }, signal);
    expect(executeCommand).not.toHaveBeenCalled();
    await section.handle({ kind: "node", targetId }, signal);
    expect(executeCommand).toHaveBeenCalledWith(
      "jenkinsWorkbench.showNodeDetails",
      expect.objectContaining({ nodeUrl: agent.nodeUrl })
    );
    await section.handle({ kind: "jenkins", targetId }, signal);
    expect(openExternal).toHaveBeenCalledOnce();
    await section.handle({ kind: "capacity" }, signal);
    expect(executeCommand).toHaveBeenCalledWith(
      "jenkinsWorkbench.showNodeCapacity",
      ctx.environment
    );
    expect((await section.handle({ kind: "load" }, signal))?.allocations[0]?.targetId).toBe(
      targetId
    );
    expect(ctx.data.getNodes).toHaveBeenCalledOnce();
  });

  it("handles classic controller records and restricts navigation to the current job workspace", async () => {
    const ctx = context({
      ...run,
      _class: "hudson.model.FreeStyleBuild",
      builtOn: "",
      workspace: "/var/lib/jenkins/workspace/branch",
      executor: { number: 0 },
      assignedLabels: [{ name: "builder" }]
    });
    const section = new ExecutionSection(ctx);
    const model = await section.handle({ kind: "load" }, signal);
    expect(model).toMatchObject({
      allocations: [{ controller: true }],
      workspace: ctx.details.workspace,
      executor: 0,
      assignedLabels: ["builder"],
      canBrowseWorkspace: true
    });
    await section.handle({ kind: "workspace" }, signal);
    expect(openExternal).toHaveBeenCalledWith(stub.Uri.parse(`${ctx.jobUrl}ws/`));
    ctx.details.workspace = "/tmp/foo@tmp/secretFiles/token";
    expect((await section.handle({ kind: "load" }, signal))?.workspace).toBeUndefined();
    expect(isExecutionRequest({ kind: "workspace", path: "/tmp" })).toBe(false);
    expect(isExecutionRequest({ kind: "node", targetId: agent.nodeUrl })).toBe(false);
    expect(isExecutionModel({ ...model, timing: { running: false, estimate: "oops" } })).toBe(
      false
    );
    expect(isExecutionModel({ ...model, allocations: [{ name: "x" }] })).toBe(false);
  });

  it("verifies both executor kinds against the retained queue when the summary omits it", async () => {
    const ctx = context({ ...run, building: true, queueId: undefined });
    ctx.selectedQueueId = 123;
    const section = new ExecutionSection(ctx);
    vi.mocked(ctx.data.getNodes).mockResolvedValue([
      {
        ...agent,
        executors: [{ number: 1, currentExecutable: { ...run, queueId: 124 } }],
        oneOffExecutors: [
          { number: 2, currentExecutable: run },
          { currentExecutable: run },
          { number: 3, currentExecutable: { ...run, queueId: 777 } }
        ]
      }
    ]);
    const result = await section.handle({ kind: "inventory" }, signal);
    expect(isExecutionModel(result)).toBe(true);
    expect(result?.allocations).toMatchObject([
      { name: "linux", executors: [], oneOffExecutors: [2, null] }
    ]);
  });
  it("rejects cached executor timestamps that contradict selected or retained evidence", async () => {
    for (const timestamp of [undefined, 1000]) {
      const ctx = context({ ...run, timestamp, queueId: undefined, building: true });
      if (!timestamp) ctx.selectedTimestamp = 1000;
      const section = new ExecutionSection(ctx);
      vi.mocked(ctx.data.getNodes).mockResolvedValue([
        {
          ...agent,
          executors: [
            { number: 1, currentExecutable: { ...run, queueId: undefined, timestamp: 900 } }
          ]
        }
      ]);
      expect((await section.handle({ kind: "inventory" }, signal))?.allocations).toEqual([]);
    }
  });
  it("matches active executors using build identity and prevents cross-controller node links", async () => {
    const ctx = context({ ...run, building: true });
    const section = new ExecutionSection(ctx);
    vi.mocked(ctx.data.getNodes).mockResolvedValue([
      {
        ...agent,
        nodeUrl: "https://other.test/computer/linux/",
        executors: [
          { number: 1, currentExecutable: { ...run, queueId: 777 } },
          { number: 2, currentExecutable: run },
          { number: 3, currentExecutable: { ...run, url: "https://other.test/job/branch/42/" } }
        ]
      }
    ]);
    const model = await section.handle({ kind: "inventory" }, signal);
    expect(model?.allocations[0]?.executors).toEqual([2]);
    expect(model?.allocations[0]?.targetId).toBeUndefined();
    ctx.details.building = false;
    expect((await section.handle({ kind: "load" }, signal))?.allocations).toEqual([]);
  });

  it("keeps allocations when inventory is denied, and guards queue lookups by executable", async () => {
    const ctx = context({ ...run, builtOn: "linux", duration: 2000, estimatedDuration: 3000 });
    vi.mocked(ctx.data.getNodes).mockRejectedValue(new Error("403"));
    const section = new ExecutionSection(ctx);
    const model = await section.handle({ kind: "inventory" }, signal);
    expect(model).toMatchObject({ inventory: "unavailable", allocations: [{ name: "linux" }] });
    vi.mocked(ctx.data.getQueueItem).mockResolvedValueOnce({
      id: 123,
      executable: { number: 41, url },
      inQueueSince: 2000
    });
    expect((await section.handle({ kind: "queue" }, signal))?.queue).toBe("unavailable");
    vi.mocked(ctx.data.getQueueItem).mockResolvedValueOnce({
      id: 123,
      executable: run,
      inQueueSince: 2000
    });
    expect((await section.handle({ kind: "queue" }, signal))?.timing.queued).toBe(2000);
    const html = renderToStaticMarkup(
      createElement(Execution, {
        model,
        loading: false,
        active: true,
        request: vi.fn(),
        actions: [],
        runAction: vi.fn()
      })
    );
    expect(html).toContain("Estimated duration");
    expect(html).toContain("1s under");
    expect(html).toContain("Agents and executors");
    const cancelled = AbortSignal.abort();
    await expect(section.handle({ kind: "inventory" }, cancelled)).rejects.toThrow();
    expect(ctx.data.getNodes).toHaveBeenCalledOnce();
  });
});

it("accepts only bounded integer allocation pages without extra fields", () => {
  for (const page of [0, 1_000_000]) expect(isExecutionRequest({ kind: "page", page })).toBe(true);
  for (const page of [-1, 0.5, 1_000_001, "1", NaN])
    expect(isExecutionRequest({ kind: "page", page })).toBe(false);
  expect(isExecutionRequest({ kind: "page", page: 1, targetId: "extra" })).toBe(false);
});
