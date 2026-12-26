import { describe, expect, it, vi } from "vitest";
import { HistoryService, type HistoryRequest } from "../src/history/HistoryService";
import type { JenkinsDataService } from "../src/jenkins/JenkinsDataService";
import type { JenkinsBuild } from "../src/jenkins/types";

const environment = {
  environmentId: "e",
  scope: "workspace" as const,
  url: "https://jenkins.test/"
};
const build = (number: number): JenkinsBuild => ({
  number,
  url: `${environment.url}job/a/${number}/`,
  result: "SUCCESS",
  timestamp: number * 100,
  duration: 50
});
const request = (options: Partial<HistoryRequest> = {}): HistoryRequest => ({
  environment,
  jobUrl: `${environment.url}job/a/`,
  count: 20,
  active: () => true,
  ...options
});
const dataService = (methods: object) => methods as JenkinsDataService;
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("bounded history service", () => {
  it("pages for old anchors, deduplicates shifting pages and excludes overlapping builds", async () => {
    const getBuildsForJob = vi.fn(async (_environment, _url, _count, options) =>
      options.offset === 0
        ? Array.from({ length: 100 }, (_, index) => build(210 - index))
        : [build(111), ...Array.from({ length: 99 }, (_, index) => build(110 - index))]
    );
    const service = new HistoryService(dataService({ getBuildsForJob }));
    const result = await service.summaries(request({ anchor: build(100) }));
    expect(getBuildsForJob).toHaveBeenCalledTimes(2);
    expect(result.builds[0].number).toBe(99);
    expect(new Set(result.builds.map((item) => item.number)).size).toBe(result.builds.length);
  });
  it("stops at 500 summaries and never substitutes newer builds", async () => {
    const getBuildsForJob = vi.fn(async (_environment, _url, _count, options) =>
      Array.from({ length: 100 }, (_, index) => build(1000 - options.offset - index))
    );
    const service = new HistoryService(dataService({ getBuildsForJob }));
    const result = await service.summaries(request({ anchor: build(10) }));
    expect(result).toEqual({ builds: [], truncated: true });
    expect(getBuildsForJob).toHaveBeenCalledTimes(5);
  });
  it("deduplicates shared reports and bypasses completed cache entries on refresh", async () => {
    const gate = deferred<undefined>();
    const getTestReport = vi.fn(() => gate.promise);
    const service = new HistoryService(dataService({ getTestReport }));
    let firstActive = true;
    const first = service.report(request({ active: () => firstActive }), build(1));
    firstActive = false;
    const second = service.report(request(), build(1));
    gate.resolve(undefined);
    await Promise.all([first, second]);
    expect(getTestReport).toHaveBeenCalledTimes(1);
    await service.report(request(), build(1));
    expect(getTestReport).toHaveBeenCalledTimes(1);
    await service.report(request({ refresh: true }), build(1));
    expect(getTestReport).toHaveBeenCalledTimes(2);
  });
  it("fetches for an active subscriber joining an immediately cancelled report", async () => {
    const getTestReport = vi.fn().mockResolvedValue({ suites: [] });
    const service = new HistoryService(dataService({ getTestReport }));
    const cancelled = service.report(request({ active: () => false }), build(1));
    const active = service.report(request(), build(1));

    expect(await cancelled).toEqual({ status: "unavailable", cases: [] });
    expect(await active).toEqual({ status: "available", cases: [] });
    expect(await service.report(request(), build(1))).toEqual({
      status: "available",
      cases: []
    });
    expect(getTestReport).toHaveBeenCalledTimes(1);
  });
  it("retries for an active subscriber joining after queued cancellation", async () => {
    const gate = deferred<void>();
    const cancelledAtDispatch = deferred<void>();
    const getTestReport = vi.fn().mockResolvedValue({ suites: [] });
    const service = new HistoryService(dataService({ getTestReport }));
    const blockers = Array.from({ length: 3 }, () => service.run(request(), () => gate.promise));
    let active = true;
    const cancelled = service.report(
      request({
        active: () => {
          if (!active) cancelledAtDispatch.resolve();
          return active;
        }
      }),
      build(1)
    );
    active = false;
    gate.resolve();
    await cancelledAtDispatch.promise;
    const joined = service.report(request(), build(1));

    expect(await cancelled).toEqual({ status: "unavailable", cases: [] });
    expect(await joined).toEqual({ status: "available", cases: [] });
    await Promise.all(blockers);
    expect(await service.report(request(), build(1))).toEqual({
      status: "available",
      cases: []
    });
    expect(getTestReport).toHaveBeenCalledTimes(1);
  });
  it("caps requests at three and skips queued requests whose subscribers closed", async () => {
    const gate = deferred<undefined>();
    const getTestReport = vi.fn(() => gate.promise);
    const service = new HistoryService(dataService({ getTestReport }));
    const blockers = [1, 2, 3].map((number) => service.report(request(), build(number)));
    let active = true;
    const queued = service.report(request({ active: () => active }), build(4));
    expect(getTestReport).toHaveBeenCalledTimes(3);
    active = false;
    gate.resolve(undefined);
    await Promise.all([...blockers, queued]);
    expect(getTestReport).toHaveBeenCalledTimes(3);
  });
  it("rejects a summary fetch invalidated in flight", async () => {
    const gate = deferred<JenkinsBuild[]>();
    const service = new HistoryService(dataService({ getBuildsForJob: () => gate.promise }));
    const pending = service.summaries(request());
    service.invalidate();
    gate.resolve([build(1)]);
    await expect(pending).rejects.toThrow("cancelled");
  });
  it("stops fetching reports for a load invalidated in flight", async () => {
    const gate = deferred<undefined>();
    const getBuildsForJob = vi.fn(async () => [1, 2, 3, 4, 5].map(build));
    const getTestReport = vi.fn(() => gate.promise);
    const service = new HistoryService(dataService({ getBuildsForJob, getTestReport }));
    const pending = service.load(request({ count: 10 }));
    await vi.waitFor(() => expect(getTestReport).toHaveBeenCalledTimes(3));
    service.invalidate();
    gate.resolve(undefined);
    await pending;
    expect(getTestReport).toHaveBeenCalledTimes(3);
  });
  it("does not cache errors and expires successful report entries", async () => {
    vi.useFakeTimers();
    try {
      const getTestReport = vi
        .fn()
        .mockRejectedValueOnce(new Error("403"))
        .mockResolvedValue({ suites: [] });
      const service = new HistoryService(dataService({ getTestReport }));
      expect((await service.report(request(), build(1))).status).toBe("error");
      await service.report(request(), build(1));
      await service.report(request(), build(1));
      expect(getTestReport).toHaveBeenCalledTimes(2);
      vi.advanceTimersByTime(300_001);
      await service.report(request(), build(1));
      expect(getTestReport).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });
  it("reuses bounded history without serving a partial report for a baseline", async () => {
    const cases = Array.from({ length: 1100 }, (_, i) => ({
      name: String(i),
      className: "A",
      status: "PASSED"
    }));
    const getTestReport = vi.fn(async () => ({ suites: [{ cases }] }));
    const service = new HistoryService(
      dataService({ getTestReport, getBuildsForJob: async () => [build(1)] })
    );
    const input = request({ count: 50 });
    const first = await service.load(input);
    expect(first.builds[0].report.cases).toHaveLength(1000);
    expect((await service.load(input)).builds[0].report.truncated).toBe(true);
    expect(getTestReport).toHaveBeenCalledTimes(1);
    expect((await service.report(input, build(1))).cases).toHaveLength(1100);
    expect(getTestReport).toHaveBeenCalledTimes(2);
  });
  it("evicts oldest reports after the 200-report bound", async () => {
    const getTestReport = vi.fn().mockResolvedValue({ suites: [] });
    const service = new HistoryService(dataService({ getTestReport }));
    for (let number = 1; number <= 201; number++) await service.report(request(), build(number));
    await service.report(request(), build(1));
    expect(getTestReport).toHaveBeenCalledTimes(202);
  });
});

it("aborts test report IO only when the final history consumer leaves", async () => {
  const getTestReport = vi.fn(
    (_env, _url, { signal }) =>
      new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)))
  );
  const service = new HistoryService(dataService({ getTestReport }));
  const a = new AbortController();
  const b = new AbortController();

  const shared = service.report(service.guard(request({ signal: b.signal })), build(2));
  const other = service.report(service.guard(request({ signal: a.signal })), build(2));
  const signal = getTestReport.mock.calls[0][2].signal;
  a.abort();
  expect(signal.aborted).toBe(false);
  b.abort();
  expect(signal.aborted).toBe(true);
  await Promise.all([shared, other]);
});
