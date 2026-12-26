import { describe, expect, it, vi } from "vitest";
import { HistoryService, type StageWindow } from "../src/history/HistoryService";
import { BuildActionError } from "../src/jenkins/errors";
import type { JenkinsDataService } from "../src/jenkins/JenkinsDataService";
import type { JenkinsBuild, JenkinsWorkflowRun } from "../src/jenkins/types";

const environment = {
  environmentId: "e",
  scope: "workspace" as const,
  url: "https://jenkins.test/"
};
const jobUrl = `${environment.url}job/project/`;
const build = (number: number): JenkinsBuild => ({
  number,
  url: `${jobUrl}${number}/`,
  queueId: number + 1000,
  result: "SUCCESS",
  building: false
});
const workflow = { stages: [{ name: "Compile", status: "SUCCESS", id: "17" }] };
const request = (controller = new AbortController()) => ({
  environment,
  jobUrl,
  count: 10 as const,
  signal: controller.signal,
  active: () => true
});
const service = (methods: object) => new HistoryService(methods as JenkinsDataService);

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("stage history", () => {
  it("only reads selected completed builds and posts stable newest-first progress in batches", async () => {
    const rows = Array.from({ length: 12 }, (_, i) => build(i + 1));
    const getBuildsForJob = vi.fn(async () => [...rows, { ...build(13), building: true }]);
    const gate = deferred<JenkinsWorkflowRun>();
    const getWorkflowRun = vi.fn(async (_env, _url, build: JenkinsBuild) =>
      build.number === 12 ? gate.promise : workflow
    );
    const getTestReport = vi.fn();
    const history = service({ getBuildsForJob, getWorkflowRun, getTestReport });
    const progress: StageWindow[] = [];
    const load = history.loadStages(request(), (value) => progress.push(value));
    await vi.waitFor(() => expect(getWorkflowRun).toHaveBeenCalledTimes(10));
    expect(progress.length).toBeLessThanOrEqual(4);
    expect(progress[0].builds.every((item) => item.workflow.status === "loading")).toBe(true);
    expect(progress[1].builds.slice(0, 2).map((item) => item.workflow.status)).toEqual([
      "loading",
      "available"
    ]);
    gate.resolve(workflow);
    const result = await load;
    expect(result.builds.map((item) => item.build.number)).toEqual([
      12, 11, 10, 9, 8, 7, 6, 5, 4, 3
    ]);
    expect(result.builds.every((item) => item.workflow.status === "available")).toBe(true);
    expect(getTestReport).not.toHaveBeenCalled();
  });

  it("does not reuse missing or replaced queue evidence and bypasses caches on refresh", async () => {
    const row = build(1);
    const getBuildsForJob = vi.fn(async () => [row]);
    const getWorkflowRun = vi.fn().mockResolvedValue(workflow);
    const history = service({ getBuildsForJob, getWorkflowRun });
    const load = (refresh = false) => history.loadStages({ ...request(), refresh }, vi.fn());
    await load();
    await load();
    expect(getWorkflowRun).toHaveBeenCalledTimes(1);
    await load(true);
    expect(getBuildsForJob).toHaveBeenLastCalledWith(
      environment,
      jobUrl,
      100,
      expect.objectContaining({ bypassCache: true })
    );
    expect(getWorkflowRun).toHaveBeenLastCalledWith(
      environment,
      row.url,
      row,
      expect.objectContaining({ bypassCache: true })
    );
    row.timestamp = 100;
    await load();
    row.timestamp = 101;
    await load();
    row.queueId = 19;
    await load();
    row.queueId = undefined;
    await load();
    await load();
    expect(getWorkflowRun).toHaveBeenCalledTimes(7);
  });

  it("evicts oldest runs, expires entries, and clears cache on invalidation", async () => {
    const getWorkflowRun = vi.fn().mockResolvedValue(workflow);
    let row = build(1);
    const history = service({ getBuildsForJob: async () => [row], getWorkflowRun });
    const load = (number: number) => {
      row = build(number);
      return history.loadStages(request(), vi.fn());
    };
    for (let i = 1; i <= 200; i++) await load(i);
    await load(1);
    await load(201);
    await load(1);
    expect(getWorkflowRun).toHaveBeenCalledTimes(201);
    await load(2);
    expect(getWorkflowRun).toHaveBeenCalledTimes(202);
    vi.useFakeTimers();
    try {
      vi.advanceTimersByTime(300_001);
      await load(2);
      history.invalidate();
      await load(2);
      expect(getWorkflowRun).toHaveBeenCalledTimes(204);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([1001, undefined])(
    "keeps a shared workflow alive until its last subscriber leaves (queue %s)",
    async (queueId) => {
      const gate = deferred<JenkinsWorkflowRun>();
      const getWorkflowRun = vi.fn().mockReturnValue(gate.promise);
      const history = service({
        getBuildsForJob: async () => [{ ...build(1), timestamp: 100, queueId }],
        getWorkflowRun
      });
      const a = new AbortController();
      const b = new AbortController();
      const first = history.loadStages(request(a), vi.fn());
      const second = history.loadStages(request(b), vi.fn());
      await vi.waitFor(() => expect(getWorkflowRun).toHaveBeenCalledTimes(1));
      const { signal } = getWorkflowRun.mock.calls[0][3];
      a.abort();
      expect(signal.aborted).toBe(false);
      b.abort();
      expect(signal.aborted).toBe(true);
      gate.resolve(workflow);
      await Promise.all([first, second]);
      await history.loadStages(request(), vi.fn());
      expect(getWorkflowRun).toHaveBeenCalledTimes(2);
    }
  );

  it("shares scheduler slots with reports, aborts stale reads and stops enqueuing", async () => {
    const gate = deferred<JenkinsWorkflowRun>();
    const getWorkflowRun = vi.fn().mockReturnValue(gate.promise);
    const history = service({
      getBuildsForJob: async () => [1, 2, 3, 4, 5].map(build),
      getWorkflowRun,
      getTestReport: async () => {
        await gate.promise;
        return { suites: [] };
      }
    });
    const report = history.report(request(), build(7));
    const progress = vi.fn();
    const pending = history.loadStages(request(), progress);
    await vi.waitFor(() => expect(getWorkflowRun).toHaveBeenCalledTimes(2));
    history.invalidate();
    expect(getWorkflowRun.mock.calls.every((call) => call[3].signal.aborted)).toBe(true);
    gate.resolve(workflow);
    await Promise.all([report, pending]);
    expect(getWorkflowRun).toHaveBeenCalledTimes(2);
    expect(progress).toHaveBeenCalledTimes(1);
    await history.loadStages(request(), vi.fn());
    expect(getWorkflowRun).toHaveBeenCalledTimes(7);
  });

  it("removes a cancelled summary from a saturated environment queue immediately", async () => {
    const gate = deferred<void>();
    const getBuildsForJob = vi.fn();
    const history = service({ getBuildsForJob });
    const blockers = Array.from({ length: 3 }, () => history.run(request(), () => gate.promise));
    const controller = new AbortController();
    const load = history.loadStages(request(controller), vi.fn());
    controller.abort();
    await expect(load).rejects.toThrow("cancelled");
    gate.resolve();
    await Promise.all(blockers);
    expect(getBuildsForJob).not.toHaveBeenCalled();
  });

  it("isolates missing, denied, failed and mismatched workflow responses, rejecting wrong jobs", async () => {
    const getBuildsForJob = async () => [
      { ...build(6), url: `${environment.url}job/unrelated/6/` },
      ...[5, 4, 3, 2, 1].map(build)
    ];
    const getWorkflowRun = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new BuildActionError("private", "forbidden", 403))
      .mockRejectedValueOnce(new Error("private"))
      .mockResolvedValueOnce({ ...workflow, id: "99" })
      .mockResolvedValue(workflow);
    const history = service({ getBuildsForJob, getWorkflowRun });
    const { builds } = await history.loadStages(request(), vi.fn());
    expect(getWorkflowRun).toHaveBeenCalledTimes(5);
    expect(builds.map((item) => item.workflow.status)).toEqual([
      "unavailable",
      "unavailable",
      "error",
      "error",
      "unavailable",
      "available"
    ]);
    expect(builds[2].workflow.message).toMatch(/permissions/);
    expect(JSON.stringify(builds)).not.toContain("private");
    await history.loadStages(request(), vi.fn());
    expect(getWorkflowRun).toHaveBeenCalledTimes(9);
  });
});

it("a refresh bypasses an ordinary pending read and wins the cache race", async () => {
  const gate = deferred<JenkinsWorkflowRun>();
  const getWorkflowRun = vi.fn().mockReturnValueOnce(gate.promise).mockResolvedValue(workflow);
  const history = service({ getBuildsForJob: async () => [build(1)], getWorkflowRun });
  const first = history.loadStages(request(), vi.fn());
  await vi.waitFor(() => expect(getWorkflowRun).toHaveBeenCalledTimes(1));
  await history.loadStages({ ...request(), refresh: true }, vi.fn());
  expect(getWorkflowRun.mock.calls[1][3].bypassCache).toBe(true);
  gate.resolve({ stages: [{ name: "Stale", status: "SUCCESS" }] });
  await first;
  const result = await history.loadStages(request(), vi.fn());
  expect(result.builds[0].workflow.stages[0].name).toBe("Compile");
});
