import assert from "node:assert/strict";
import { describe, it, vi } from "vitest";
import type { JobSearchEntry } from "../src/jenkins/JenkinsDataService";
import { ACTIVITY_GROUP_ORDER } from "../src/tree/ActivityTypes";
import type { ActivityGroups } from "../src/tree/activity/ActivityCollectionModel";
import {
  createActivityGroups,
  promoteAwaitingInputJobs
} from "../src/tree/activity/ActivityCollectionPolicy";

function createEntry(name: string, color?: string): JobSearchEntry {
  return {
    name,
    url: `https://jenkins.example/job/${name}/`,
    color,
    kind: "job",
    fullName: name,
    path: []
  };
}

describe("createActivityGroups", () => {
  it("creates an empty entry list for every activity group", () => {
    const groups = createActivityGroups();

    assert.equal(groups.size, ACTIVITY_GROUP_ORDER.length);
    for (const kind of ACTIVITY_GROUP_ORDER) {
      assert.deepEqual(groups.get(kind), []);
    }
  });
});

function assertPromotesNothing(
  selectAwaiting: (running: JobSearchEntry) => Set<string>,
  maxItems: number
): void {
  const groups = createActivityGroups();
  const running = createEntry("running-job", "red_anime");
  groups.get("running")?.push(running);

  promoteAwaitingInputJobs(groups, [running], selectAwaiting(running), maxItems);

  assert.deepEqual(groups.get("awaitingInput"), []);
  assert.equal(groups.get("running")?.length, 1);
}

function promoteTwoRunningJobs(
  selectAwaiting: (first: JobSearchEntry, second: JobSearchEntry) => Set<string>,
  maxItems: number
): { groups: ActivityGroups; first: JobSearchEntry; second: JobSearchEntry } {
  const groups = createActivityGroups();
  const first = createEntry("first", "red_anime");
  const second = createEntry("second", "blue_anime");
  groups.get("running")?.push(first);
  groups.get("running")?.push(second);

  promoteAwaitingInputJobs(groups, [first, second], selectAwaiting(first, second), maxItems);

  return { groups, first, second };
}

describe("promoteAwaitingInputJobs", () => {
  it("does nothing when no job urls are awaiting input", () => {
    assertPromotesNothing(() => new Set(), 5);
  });

  it("does nothing when the item limit is zero or negative", () => {
    assertPromotesNothing((running) => new Set([running.url]), 0);
  });

  it("promotes awaiting-input candidates out of the running group", () => {
    const groups = createActivityGroups();
    const awaitingJob = createEntry("deploy", "red_anime");
    const otherRunning = createEntry("build", "blue_anime");
    groups.get("running")?.push(awaitingJob);
    groups.get("running")?.push(otherRunning);

    promoteAwaitingInputJobs(groups, [awaitingJob, otherRunning], new Set([awaitingJob.url]), 5);

    assert.deepEqual(groups.get("awaitingInput"), [awaitingJob]);
    assert.deepEqual(groups.get("running"), [otherRunning]);
  });

  it("skips candidates that are not awaiting input", () => {
    const { groups, first, second } = promoteTwoRunningJobs((_, b) => new Set([b.url]), 5);

    assert.deepEqual(groups.get("awaitingInput"), [second]);
    assert.deepEqual(groups.get("running"), [first]);
  });

  it("excludes awaiting-input jobs beyond the awaiting group item limit", () => {
    const groups = createActivityGroups();
    const first = createEntry("first", "red_anime");
    const second = createEntry("second", "blue_anime");
    const running = createEntry("running", "blue_anime");
    groups.get("running")?.push(first, second);

    promoteAwaitingInputJobs(groups, [first, second, running], new Set([first.url, second.url]), 1);

    assert.deepEqual(groups.get("awaitingInput"), [first]);
    assert.deepEqual(groups.get("running"), [running]);
  });

  it("backfills the running group from later unpromoted candidates", () => {
    const groups = createActivityGroups();
    const awaitingFirst = createEntry("awaiting-first", "red_anime");
    const awaitingSecond = createEntry("awaiting-second", "red_anime");
    const running = createEntry("still-running", "blue_anime");
    groups.get("running")?.push(awaitingFirst, awaitingSecond);

    promoteAwaitingInputJobs(
      groups,
      [awaitingFirst, awaitingSecond, running],
      new Set([awaitingFirst.url, awaitingSecond.url]),
      2
    );

    assert.deepEqual(groups.get("awaitingInput"), [awaitingFirst, awaitingSecond]);
    assert.deepEqual(groups.get("running"), [running]);
  });

  it("checks interleaved candidates once in order until both groups are full", () => {
    const groups = createActivityGroups();
    const awaiting = createEntry("awaiting", "red_anime");
    const first = createEntry("first", "blue_anime");
    const second = createEntry("second", "blue_anime");
    const third = createEntry("third", "blue_anime");
    const later = createEntry("later", "blue_anime");
    const candidates = [first, awaiting, second, third, later, createEntry("unused")];
    const urls = new Set([awaiting.url, later.url]);
    const has = vi.spyOn(urls, "has");
    groups.set("running", candidates);

    promoteAwaitingInputJobs(groups, candidates, urls, 2);

    assert.deepEqual(groups.get("awaitingInput"), [awaiting, later]);
    assert.deepEqual(groups.get("running"), [first, second]);
    assert.deepEqual(
      has.mock.calls,
      candidates.slice(0, 5).map((entry) => [entry.url])
    );
  });

  it("removes confirmed awaiting-input jobs when the awaiting group is already full", () => {
    const groups = createActivityGroups();
    const existing = createEntry("existing", "red_anime");
    const candidate = createEntry("candidate", "blue_anime");
    groups.get("awaitingInput")?.push(existing);
    groups.get("running")?.push(candidate);

    promoteAwaitingInputJobs(groups, [candidate], new Set([candidate.url]), 1);

    assert.deepEqual(groups.get("awaitingInput"), [existing]);
    assert.deepEqual(groups.get("running"), []);
  });
});
