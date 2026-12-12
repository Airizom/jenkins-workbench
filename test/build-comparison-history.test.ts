import { describe, expect, it, vi } from "vitest";
import {
  ComparisonTargetChangedError,
  findComparisonBaselines,
  type ComparisonMode
} from "../src/history/BuildComparisonHistory";
import { HistoryService } from "../src/history/HistoryService";
import type { JenkinsDataService } from "../src/jenkins/JenkinsDataService";
import type { JenkinsBuild } from "../src/jenkins/types";

const environment = {
  scope: "workspace",
  environmentId: "ci",
  url: "https://ci.test/root/"
} as const;
const jobUrl = `${environment.url}job/app/`;
const run = (number: number, changes?: Partial<JenkinsBuild>): JenkinsBuild => ({
  url: `${jobUrl}${number}/`,
  number,
  queueId: 10000 + number,
  building: false,
  result: "SUCCESS",
  ...changes
});
const page = (start: number) => Array.from({ length: 100 }, (_, index) => run(start - index));
const target = run(125);
function fixture(...pages: JenkinsBuild[][]) {
  const getBuildsForJob = vi.fn<JenkinsDataService["getBuildsForJob"]>(
    async () => pages.shift() ?? []
  );
  const getComparisonPredecessor = vi.fn<JenkinsDataService["getComparisonPredecessor"]>(
    async () => target
  );
  const data = { getBuildsForJob, getComparisonPredecessor };
  const history = new HistoryService(data as unknown as JenkinsDataService);
  const observeTarget = vi.fn(() => true);
  const signal = new AbortController().signal;
  const search = (mode: ComparisonMode) =>
    findComparisonBaselines(data, history, {
      environment,
      jobUrl,
      canonicalJobUrl: jobUrl,
      active: () => true,
      signal,
      mode,
      observeTarget,
      targetNumber: target.number,
      targetQueueId: target.queueId,
      targetResult: target.result,
      targetBuildUrl: target.url
    });
  return { getBuildsForJob, getComparisonPredecessor, observeTarget, search, signal };
}

describe("comparison discovery", () => {
  it("can find a verified predecessor beyond 500 summaries without chaining requests", async () => {
    const f = fixture(page(2000));
    f.getComparisonPredecessor.mockResolvedValueOnce({ ...target, previousBuild: run(120) });
    expect((await f.search("previous")).builds).toEqual([run(120)]);
    expect(f.observeTarget).toHaveBeenCalledOnce();
    expect(f.getComparisonPredecessor).toHaveBeenCalledExactlyOnceWith(
      environment,
      target.url,
      f.signal
    );
    expect(f.getBuildsForJob).toHaveBeenCalledOnce();
  });

  it("rejects conflicting target evidence in predecessor metadata", async () => {
    const f = fixture(page(2000));
    f.getComparisonPredecessor.mockResolvedValueOnce({
      ...target,
      queueId: 42,
      previousBuild: run(120)
    });
    await expect(f.search("previous")).rejects.toThrow(ComparisonTargetChangedError);
  });

  it("falls back to bounded summaries when the predecessor projection is unavailable", async () => {
    const f = fixture(page(230), [
      target,
      run(122, { building: true, result: undefined }),
      run(120)
    ]);
    f.getComparisonPredecessor.mockRejectedValueOnce(new Error("unsupported field"));
    expect((await f.search("previous")).builds).toEqual([run(120)]);
    expect(f.getBuildsForJob).toHaveBeenCalledTimes(2);
    expect(f.getComparisonPredecessor).toHaveBeenCalledOnce();
  });

  it("finds the highest earlier failure, skipping unstable, aborted, and running runs", async () => {
    const f = fixture([
      run(126, { result: "FAILURE" }),
      target,
      run(124, { result: "UNSTABLE" }),
      run(123, { result: "ABORTED" }),
      run(122, { building: true, result: "FAILURE" }),
      run(115, { result: "FAILURE" }),
      run(120, { result: "FAILURE" })
    ]);
    expect((await f.search("failed")).builds).toEqual([run(120, { result: "FAILURE" })]);
    expect(f.getComparisonPredecessor).not.toHaveBeenCalled();
  });

  it("never chains running predecessors and respects the summary budget", async () => {
    const f = fixture(...[2000, 1900, 1800, 1700, 1600].map(page));
    f.getComparisonPredecessor.mockResolvedValueOnce({
      ...target,
      previousBuild: run(124, { building: true, result: undefined })
    });
    expect(await f.search("previous")).toMatchObject({
      builds: [],
      bounded: true,
      incomplete: false
    });
    expect(f.getComparisonPredecessor).toHaveBeenCalledOnce();
    expect(f.getBuildsForJob.mock.calls.map((args) => args[3]?.offset)).toEqual([
      0, 100, 200, 300, 400
    ]);
  });

  it("replays the latest state of a run completed across overlapping pages", async () => {
    const older = page(200);
    older[99] = run(101, { building: true, result: undefined });
    const data = {
      getBuildsForJob: vi
        .fn()
        .mockResolvedValueOnce(older)
        .mockResolvedValueOnce([run(101)])
    };
    const history = new HistoryService(data as unknown as JenkinsDataService);
    const cache = { observations: new Map(), pages: new Map() };
    const load = (pageOffset: number, targetNumber?: number) =>
      findComparisonBaselines(data, history, {
        environment,
        jobUrl,
        canonicalJobUrl: jobUrl,
        active: () => true,
        observeTarget: () => true,
        cache,
        pageOffset,
        targetNumber,
        mode: "pick"
      });
    await load(0);
    await load(100);
    expect((await load(0, 102)).builds).toEqual([run(101)]);
    expect(data.getBuildsForJob).toHaveBeenCalledTimes(2);
  });

  it("keeps the strongest identity for a duplicate summary and rejects conflicts", async () => {
    const f = fixture([
      run(120, { queueId: undefined }),
      run(120),
      run(120, { queueId: undefined })
    ]);
    expect((await f.search("pick")).builds).toEqual([run(120)]);
    const changed = fixture([run(120), run(120, { queueId: 99 })]);
    await expect(changed.search("pick")).rejects.toThrow(/changed/);
  });
});
