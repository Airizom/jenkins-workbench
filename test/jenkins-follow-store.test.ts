import { describe, it, expect, vi } from "vitest";
import { JenkinsFollowStore, type SavedFollow } from "../src/storage/JenkinsFollowStore";
import { createExtensionContext } from "./helpers/storageMocks";

const url = "https://jenkins.example/ci/";
const environment = { scope: "global" as const, environmentId: "env", url };
const jobUrl = `${url}job/pipeline/job/feature%252Fx/`;
const queue: SavedFollow = { id: "a", environment, jobUrl, queueId: 44 };
const build: SavedFollow = { ...queue, buildUrl: `${jobUrl}5/`, buildNumber: 5, timestamp: 123 };
const target = { scope: "workspace" as const, environmentId: "settings:ci" };

function setup() {
  const context = createExtensionContext();
  return { context, store: new JenkinsFollowStore(context.workspaceState) };
}

describe("workspace follow store", () => {
  it("keeps only the target when two timestamp follows have equivalent matrix URLs", async () => {
    const { store } = setup();
    const run = {
      ...build,
      queueId: undefined,
      jobUrl: undefined,
      buildUrl: `${url}job/matrix/os=%6Cinux/5/`
    };
    const existing = {
      ...run,
      id: "other",
      environment: { ...target, url },
      buildUrl: `${url}job/matrix/os=linux/5/`
    };
    expect(await store.replace([], run)).toBe(true);
    expect(await store.replace([], existing)).toBe(true);
    expect((await store.copyEnvironmentRecords(environment, target)).copied).toBe(0);
    await store.removeEnvironmentRecords(environment);
    expect(await store.replace([existing])).toBe(true);
    expect(store.list()).toHaveLength(0);
  });
  it("stores only identity data, survives restart and clears on opt-out", async () => {
    const { context, store } = setup();
    const unsafe = {
      ...build,
      environment: { ...environment, username: "sensitive", allowInsecureTls: true },
      label: "sensitive",
      parameters: { password: "sensitive" },
      console: "sensitive"
    };
    expect(await store.replace([], unsafe)).toBe(true);
    expect(context.globalState.keys()).toEqual([]);
    const [key] = context.workspaceState.keys();
    expect(context.workspaceState.get(key)).toEqual([build]);
    const restored = new JenkinsFollowStore(context.workspaceState);
    expect(restored.list()).toEqual([build]);
    expect(await restored.replace([unsafe], build)).toBe(true);
    await store.clear();
    expect(restored.list()).toEqual([]);
  });
  it.each([
    { ...build, environment: { ...environment, url: "https://name:secret@jenkins.example/ci/" } },
    { ...build, jobUrl: "https://jenkins.example/ci-other/job/wrong/" },
    { ...build, buildUrl: `${jobUrl}5/?token=secret` },
    { ...build, buildUrl: "https://other.example/ci/job/pipeline/5/" },
    { ...build, buildNumber: 6 },
    { ...build, queueId: undefined, timestamp: undefined },
    { ...queue, queueId: -1 },
    { ...queue, queueId: undefined },
    { ...queue, controllerChanged: "invalid" }
  ])("rejects unsafe or incomplete stored data %#", async (record) => {
    const { context, store } = setup();
    expect(await store.replace([], record as SavedFollow)).toBe(false);
    await context.workspaceState.update("jenkinsWorkbench.followedBuilds.v1", [
      null,
      record,
      build,
      build
    ]);
    expect(store.list()).toEqual([build]);
  });
  it("serializes add, handoff and removal, rejecting stale writes and partial merges", async () => {
    const { store } = setup();
    const other = { ...queue, id: "b", queueId: 45, jobUrl: undefined };
    expect(
      await Promise.all([
        store.replace([], queue),
        store.replace([], other),
        store.replace([queue], build),
        store.replace([queue])
      ])
    ).toEqual([true, true, true, false]);
    expect(await store.replace([other, queue], build)).toBe(false);
    expect(store.list()).toEqual([{ id: "b", environment, queueId: 45 }, build]);
    expect(
      await Promise.all([
        store.replace([build]),
        store.replace([build]),
        store.replace([build], queue)
      ])
    ).toEqual([true, false, false]);
  });
  it("preserves literal matrix and plugin endpoints across nested controller moves", async () => {
    const { store } = setup();
    const listener = vi.fn();
    const sub = store.onDidChangeEnvironmentRecords(listener);
    const plugin = {
      ...build,
      id: "b",
      buildUrl: `${url}custom/run/5/`,
      jobUrl: undefined,
      queueId: undefined
    };
    const matrix = {
      ...build,
      buildUrl: `${url}job/demo/os=linux/5/`,
      jobUrl: `${url}job/demo/os=linux/`
    };
    await store.replace([], plugin);
    await store.replace([], matrix);
    expect(listener).not.toHaveBeenCalled();
    const next = `${url}custom/`;
    expect(await store.rebaseFollowUrls("global", "env", [url], next)).toBe(2);
    expect(store.list()).toMatchObject([
      { environment: { url: next }, buildUrl: `${next}custom/run/5/`, controllerChanged: true },
      {
        environment: { url: next },
        jobUrl: `${next}job/demo/os=linux/`,
        buildUrl: `${next}job/demo/os=linux/5/`,
        controllerChanged: true
      }
    ]);
    expect(await store.rebaseFollowUrls("global", "env", [url], next)).toBe(0);
    expect(await store.replace([plugin])).toBe(false);
    expect(listener).toHaveBeenCalledOnce();
    sub.dispose();
    await store.removeEnvironmentRecords(environment);
    expect(store.list()).toEqual([]);
    expect(listener).toHaveBeenCalledOnce();
  });
  it.each([{ timestamp: 456 }, { queueId: 99 }])(
    "keeps distinct runs at the same URL during same-scope adoption %j",
    async (change) => {
      const { store } = setup();
      const shared = { ...environment, environmentId: "settings:ci" };
      const old = { ...build, id: "stale", environment: shared };
      const replacement = { ...build, ...change };
      await store.replace([], old);
      await store.replace([], replacement);
      expect((await store.copyEnvironmentRecords(environment, shared)).copied).toBe(1);
      await store.removeEnvironmentRecords(environment);
      expect(store.list()).toEqual([old, { ...replacement, environment: shared }]);
    }
  );

  it.each([true, false])(
    "compares queue tasks with canonical build parents when linking (same=%s)",
    async (same) => {
      const { store } = setup();
      const shared = { ...environment, environmentId: "settings:ci" };
      const old = { ...queue, id: "old", environment: shared };
      const replacement = {
        ...build,
        jobUrl: undefined,
        buildUrl: same ? build.buildUrl : `${url}job/other/5/`
      };
      await store.replace([], old);
      await store.replace([], replacement);
      expect((await store.copyEnvironmentRecords(environment, shared)).copied).toBe(same ? 0 : 1);
      await store.removeEnvironmentRecords(environment);
      expect(store.list().map((item) => item.id)).toEqual(same ? ["old"] : ["old", "a"]);
    }
  );

  it("re-points only new records, leaves target entries intact, and undoes only its own writes", async () => {
    const { store } = setup();
    const duplicate = { ...queue, id: "b", environment: { ...environment, ...target } };
    const pending = { ...queue, id: "c", queueId: 46 };
    const other = { ...queue, id: "d", queueId: 47 };
    for (const record of [queue, duplicate, pending, other]) await store.replace([], record);
    const copy = await store.copyEnvironmentRecords(environment, target);
    expect(copy.copied).toBe(2);
    expect((await store.copyEnvironmentRecords(environment, target)).copied).toBe(0);
    expect(await store.replace([pending])).toBe(false);
    const current = store.list().find((item) => item.id === "c");
    expect(current).toBeDefined();
    if (!current) return;
    const started = { ...current, buildNumber: 5, buildUrl: build.buildUrl };
    await store.replace([current], started);
    await copy.undo();
    expect(store.list()).toEqual([queue, duplicate, other, started]);
  });
});
