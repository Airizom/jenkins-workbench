import { describe, expect, it } from "vitest";
import type { JenkinsJob } from "../src/jenkins/types";
import { watchBuildContext } from "../src/watch/WatchNotificationTarget";

const environment = { scope: "global" as const, environmentId: "env", url: "https://host/ci/" };
const entry = { ...environment, jobUrl: "job/demo/", jobKind: "job" as const };
const completed = {
  number: 7,
  result: "SUCCESS",
  building: false,
  timestamp: 100,
  url: "job/demo/7/"
};
const job = { name: "demo", url: entry.jobUrl, lastCompletedBuild: completed };
function resolve(overrides: Partial<JenkinsJob> = {}) {
  return watchBuildContext(environment, entry, { ...job, ...overrides }, "recovery");
}

describe("watch notification targets", () => {
  it("excludes the older queue when a newer finished lastBuild is selected", () => {
    const { target } = resolve({
      lastCompletedBuild: { ...completed, queueId: 17 },
      lastBuild: { number: 8, result: "SUCCESS", timestamp: 200, building: false }
    });
    expect(target).toMatchObject({ buildNumber: 8, excludedQueueId: 17, requireTimestamp: true });
  });
  it("pins an inferred yellow completion to the run", () => {
    const target = watchBuildContext(
      environment,
      entry,
      { ...job, color: "yellow", lastCompletedBuild: { number: 7, queueId: 108 } },
      "unstable"
    ).target;
    expect(target).toMatchObject({ queueId: 108, completion: { result: "UNSTABLE" } });
  });
  it("requires the unstable result on the original run", () => {
    const context = (result: string) =>
      watchBuildContext(
        environment,
        entry,
        { ...job, lastCompletedBuild: { ...completed, result } },
        "unstable"
      );
    expect(context("UNSTABLE").target?.completion?.result).toBe("UNSTABLE");
    expect(context("FAILURE").target).toBeUndefined();
  });

  it("requires the queue ID from either corroborating summary", () => {
    expect(resolve({ lastBuild: { ...completed, queueId: 17 } }).target).toEqual({
      buildNumber: 7,
      buildUrl: "https://host/ci/job/demo/7/",
      reportedJobUrl: "https://host/ci/job/demo/",
      timestamp: 100,
      queueId: 17,
      requireQueueId: true,
      completion: { result: "SUCCESS" }
    });
    expect(
      resolve({ lastBuild: { ...completed, queueId: 17, timestamp: 101 } }).target
    ).toBeUndefined();
  });
  it("keeps a running build separate from the earlier completed build", () => {
    expect(
      resolve({ lastBuild: { number: 8, url: "job/demo/8/", queueId: 17, building: true } }).target
    ).toEqual({
      buildNumber: 7,
      buildUrl: "https://host/ci/job/demo/7/",
      reportedJobUrl: "https://host/ci/job/demo/",
      timestamp: 100,
      requireTimestamp: true,
      excludedQueueId: 17,
      completion: { result: "SUCCESS" }
    });
  });
  it.each([undefined, 100])(
    "does not label an input with a contradictory build number (timestamp %s)",
    (timestamp) => {
      const result = watchBuildContext(
        environment,
        entry,
        { ...job, lastBuild: { number: 8, building: true, url: "job/demo/9/", timestamp } },
        "pendingInput"
      );
      expect(result.buildNumber).toBeUndefined();
      expect(result.target).toBeUndefined();
    }
  );
  it("allows a reliable build number without actions", () => {
    const result = resolve({
      lastCompletedBuild: { ...completed, timestamp: undefined, queueId: -1 }
    });
    expect(result.buildNumber).toBe(7);
    expect(result.target).toBeUndefined();
  });
  it.each([
    "https://host/other/job/demo/7/",
    "job/demo/%6Aob/other/7/",
    "job/demo/%6CastBuild/7/",
    "job/demo/8/",
    "job/other/7/",
    "job/demo/lastBuild/",
    "job/demo/lastCompletedBuild/",
    "job/demo/6/artifact/job/demo/7/",
    "job/demo/7/?token=secret",
    "https://other/ci/job/demo/7/",
    "https://foo:bar@host/ci/job/demo/7/",
    "file:///job/demo/7/",
    "job/%FF/7/"
  ])("rejects %s", (url) => {
    expect(resolve({ lastCompletedBuild: { ...completed, url } }).target).toBeUndefined();
  });
  it.each([
    "job/demo/",
    "job/team/job/feature%252Fwork/",
    "job/demo/os=linux/",
    "job/demo/group$module/"
  ])("resolves %s under the configured proxy root", (path) => {
    const reported = `http://internal:8080/jenkins/${path}`;
    const context = watchBuildContext(
      environment,
      { ...entry, jobUrl: path },
      { ...job, url: reported, lastCompletedBuild: { ...completed, url: `${reported}7/` } },
      "recovery"
    );
    expect(context.target?.buildUrl).toBe(`${environment.url}${path}7/`);
  });
  it("rejects a pending prompt on a different controller mount", () => {
    const lastBuild = {
      number: 8,
      url: "https://host/other/job/demo/8/",
      queueId: 18,
      building: true
    };
    expect(
      watchBuildContext(environment, entry, { ...job, lastBuild }, "pendingInput").target
    ).toBeUndefined();
  });
  it.each(["completion", "pendingInput"] as const)(
    "omits %s actions when two numbered builds claim one queue ID",
    (kind) => {
      const overlap = {
        ...job,
        lastCompletedBuild: { ...completed, queueId: 17 },
        lastBuild: { number: 8, url: "job/demo/8/", building: true, queueId: 17 }
      };
      expect(watchBuildContext(environment, entry, overlap, kind).target).toBeUndefined();
      overlap.lastBuild.queueId = 18;
      expect(watchBuildContext(environment, entry, overlap, kind).target).toBeDefined();
    }
  );
  it("rejects overlapping summaries that both claim one endpoint", () => {
    const lastBuild = { number: 8, url: completed.url, building: true, queueId: 18 };
    expect(resolve({ lastBuild }).target).toBeUndefined();
    expect(
      watchBuildContext(
        environment,
        entry,
        {
          ...job,
          lastCompletedBuild: { ...completed, url: "job/demo/8/" },
          lastBuild: { ...lastBuild, url: "job/demo/8/" }
        },
        "pendingInput"
      ).target
    ).toBeUndefined();
  });
  it("requires both legacy zero reports to identify the watched job", () => {
    const zero = { number: 0, building: false, result: "SUCCESS", url: "job/demo/0/" };
    const same = { ...zero, queueId: 17 };
    expect(resolve({ lastCompletedBuild: zero, lastBuild: same }).target?.queueId).toBe(17);
    expect(
      resolve({ lastCompletedBuild: zero, lastBuild: { ...same, url: "job/other/0/" } }).target
    ).toBeUndefined();
  });
  it("checks the reconciled result against the completion color", () => {
    const lastCompletedBuild = { ...completed, result: undefined };
    const context = watchBuildContext(
      environment,
      entry,
      { ...job, lastCompletedBuild, lastBuild: completed, color: "red" },
      "completion"
    );
    expect(context.target).toBeUndefined();
  });
  it("rejects same-number conflicting results and reports", () => {
    for (const lastBuild of [
      { ...completed, result: "FAILURE" },
      { ...completed, building: true },
      { ...completed, url: "job/other/7/" }
    ]) {
      expect(resolve({ lastBuild }).target).toBeUndefined();
    }
  });
});
