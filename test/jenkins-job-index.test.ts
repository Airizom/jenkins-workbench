import assert from "node:assert/strict";
import { describe, it, vi } from "vitest";
import { setImmediate } from "node:timers/promises";
import type { JenkinsClient, JenkinsJob, JenkinsJobKind } from "../src/jenkins/JenkinsClient";
import type { JenkinsClientProvider } from "../src/jenkins/JenkinsClientProvider";
import type { JenkinsEnvironmentRef } from "../src/jenkins/JenkinsEnvironmentRef";
import { CancellationError } from "../src/jenkins/errors";
import { JenkinsDataCache } from "../src/jenkins/data/JenkinsDataCache";
import { WatchedJobChanges } from "../src/jenkins/data/WatchedJobChanges";
import { JenkinsJobIndex } from "../src/jenkins/data/JenkinsJobIndex";
import { JenkinsDataService } from "../src/jenkins/JenkinsDataService";

const environment: JenkinsEnvironmentRef = {
  environmentId: "env-1",
  scope: "workspace",
  url: "https://jenkins.example.com/"
};

type TestJob = JenkinsJob & { kind: JenkinsJobKind };

const job = (name: string, url: string, kind: JenkinsJobKind): TestJob => ({
  name,
  url,
  kind
});

describe("JenkinsJobIndex", () => {
  it("patches indexed colors and invalidates affected folders and views without another traversal", async () => {
    const a = "https://jenkins.example.com/job/a/";
    const b = "https://jenkins.example.com/job/b/";
    const jobUrl = new URL("job/leaf/", a).href;
    const getRootJobs = vi.fn(async () => [
      { ...job("leaf", jobUrl, "job"), buildable: false },
      job("other", `${environment.url}job/other/`, "job")
    ]);
    const getFolderJobs = vi.fn(async (_url: string) => []);
    const client = { getRootJobs, getFolderJobs, classifyJob: () => "job" };
    const data = new JenkinsDataService(
      {
        getClient: async () => client,
        getAuthSignature: async () => "auth:signature"
      } as unknown as JenkinsClientProvider,
      {
        cacheTtlMs: 60000,
        buildParameterRequestPreparer: {
          prepareBuildParameters: async () => ({ hasParameters: false })
        }
      }
    );
    const [leaf, other] = await data.getAllJobsForEnvironment(environment);
    assert.equal(leaf.buildable, false);
    assert.ok(!("buildable" in other));
    await data.getJobsForFolder(environment, a);
    await data.getJobsForFolder(environment, b);
    const changes = new WatchedJobChanges(environment, [{ jobUrl, name: "leaf", color: "red" }]);
    assert.ok(changes.matches(`folder-in-view:https://jenkins.example.com/view/one/::${a}`));
    assert.ok(changes.matches(`build-status:${jobUrl}lastBuild/`));
    assert.ok(!changes.matches(`builds-summary-20:${b}`));
    await data.invalidateWatchedJobs(environment, changes);
    assert.equal((await data.getAllJobsForEnvironment(environment))[0].color, "red");
    assert.equal((await data.getAllJobsForEnvironment(environment))[0].buildable, undefined);
    assert.equal(getRootJobs.mock.calls.length, 1);
    await data.getJobsForFolder(environment, a);
    await data.getJobsForFolder(environment, b);
    assert.deepEqual(getFolderJobs.mock.calls, [[a], [b], [a]]);
    await data.invalidateWatchedJobs(environment, new WatchedJobChanges(environment, [{ jobUrl }]));
    await data.getAllJobsForEnvironment(environment);
    assert.equal(getRootJobs.mock.calls.length, 2);
  });

  it.each([true, false])(
    "does not cache an invalidated traversal with empty=%s results",
    async (empty) => {
      const cache = new JenkinsDataCache();
      let release!: (jobs: JenkinsJob[]) => void;
      let started!: () => void;
      const response = new Promise<JenkinsJob[]>((resolve) => {
        release = resolve;
      });
      const requestStarted = new Promise<void>((resolve) => {
        started = resolve;
      });
      const newJobs = [job("new", `${environment.url}job/new/`, "job")];
      const getRootJobs = vi
        .fn(async (): Promise<JenkinsJob[]> => newJobs)
        .mockImplementationOnce(() => {
          started();
          return response;
        });
      const client = {
        getRootJobs,
        classifyJob: (jenkinsJob: JenkinsJob): JenkinsJobKind => (jenkinsJob as TestJob).kind
      } as unknown as JenkinsClient;
      const provider = {
        getClient: async () => client,
        getAuthSignature: async () => "auth"
      } as unknown as JenkinsClientProvider;
      const index = new JenkinsJobIndex(cache, provider);
      const options = { backoffBaseMs: 0, backoffMaxMs: 0 };

      const oldRequest = index.getAllJobsForEnvironment(environment, options);
      await requestStarted;
      cache.clearForEnvironment(environment.environmentId);
      const newEntries = await index.getAllJobsForEnvironment(environment, options);
      release(empty ? [] : [job("old", `${environment.url}job/old/`, "job")]);
      await oldRequest;

      assert.deepEqual(await index.getAllJobsForEnvironment(environment, options), newEntries);
      assert.equal(getRootJobs.mock.calls.length, 2);
    }
  );

  it("uses the configured TTL and reloads jobs when caching is disabled", async () => {
    let now = 1_000;
    let rootJobs: JenkinsJob[] = [job("first", "https://jenkins.example.com/job/first/", "job")];
    let rootRequests = 0;
    const client = {
      getRootJobs: async (): Promise<JenkinsJob[]> => {
        rootRequests += 1;
        return rootJobs;
      },
      classifyJob: (jenkinsJob: JenkinsJob): JenkinsJobKind => (jenkinsJob as TestJob).kind
    } as unknown as JenkinsClient;
    const clientProvider = {
      getClient: async (): Promise<JenkinsClient> => client,
      getAuthSignature: async (): Promise<string> => "auth"
    } as unknown as JenkinsClientProvider;
    const reader = new JenkinsDataService(clientProvider, {
      buildParameterRequestPreparer: {
        prepareBuildParameters: async () => ({ hasParameters: false })
      },
      cacheTtlMs: 100
    });
    const readNames = async (): Promise<string[]> =>
      (await reader.getAllJobsForEnvironment(environment)).map((entry) => entry.name);
    const dateNow = vi.spyOn(Date, "now").mockImplementation(() => now);

    try {
      assert.deepEqual(await readNames(), ["first"]);
      rootJobs = [job("second", "https://jenkins.example.com/job/second/", "job")];
      now = 1_099;
      assert.deepEqual(await readNames(), ["first"]);
      now = 1_100;
      assert.deepEqual(await readNames(), ["second"]);
      assert.equal(rootRequests, 2);

      reader.updateCacheTtlMs(0);
      rootJobs = [job("third", "https://jenkins.example.com/job/third/", "job")];
      assert.deepEqual(await readNames(), ["third"]);
      rootJobs = [job("fourth", "https://jenkins.example.com/job/fourth/", "job")];
      assert.deepEqual(await readNames(), ["fourth"]);
      assert.equal(rootRequests, 4);
    } finally {
      dateNow.mockRestore();
    }
  });

  it.each([true, false])(
    "rejects an already-cancelled search with a %s cache entry",
    async (complete) => {
      const cache = new JenkinsDataCache();
      const entry = {
        name: "cached",
        url: "https://jenkins.example.com/job/cached/",
        kind: "job" as const,
        fullName: "cached",
        path: [
          { name: "cached", url: "https://jenkins.example.com/job/cached/", kind: "job" as const }
        ]
      };
      cache.set(cache.buildKey(environment, "job-index", undefined, "auth"), {
        entries: [entry],
        complete
      });
      const clientProvider = {
        getAuthSignature: async (): Promise<string> => "auth",
        getClient: async (): Promise<never> => {
          throw new Error("Cached search should not request a client");
        }
      } as unknown as JenkinsClientProvider;
      const index = new JenkinsJobIndex(cache, clientProvider);
      const batches: unknown[] = [];

      await assert.rejects(async () => {
        for await (const batch of index.iterateJobsForEnvironment(environment, {
          cancellation: { isCancellationRequested: true },
          maxResults: 1
        })) {
          batches.push(batch);
        }
      }, CancellationError);
      assert.deepEqual(batches, []);
    }
  );

  it("caches a complete empty index when no root jobs can be traversed", async () => {
    const cache = new JenkinsDataCache();
    const client = {
      getRootJobs: async (): Promise<JenkinsJob[]> => [],
      classifyJob: (jenkinsJob: JenkinsJob): JenkinsJobKind => (jenkinsJob as TestJob).kind
    } as unknown as JenkinsClient;
    const clientProvider = {
      getClient: async (): Promise<JenkinsClient> => client,
      getAuthSignature: async (): Promise<string> => "auth"
    } as unknown as JenkinsClientProvider;
    const index = new JenkinsJobIndex(cache, clientProvider);
    const batches: unknown[] = [];

    for await (const batch of index.iterateJobsForEnvironment(environment, {
      backoffBaseMs: 0,
      backoffMaxMs: 0
    })) {
      batches.push(batch);
    }

    assert.deepEqual(batches, []);
    assert.deepEqual(cache.get(cache.buildKey(environment, "job-index", undefined, "auth")), {
      entries: [],
      complete: true
    });
  });

  it("stops queued folder traversal when a streaming consumer returns early", async () => {
    const rootFolderUrl = "https://jenkins.example.com/job/root/";
    const unvisitedFolderUrl = "https://jenkins.example.com/job/root/job/unvisited/";
    const folderRequests: string[] = [];
    const folderJobs = new Map<string, JenkinsJob[]>([
      [
        rootFolderUrl,
        [
          job("leaf", "https://jenkins.example.com/job/root/job/leaf/", "job"),
          job("unvisited", unvisitedFolderUrl, "folder")
        ]
      ],
      [unvisitedFolderUrl, [job("late", `${unvisitedFolderUrl}job/late/`, "job")]]
    ]);

    const client = {
      getRootJobs: async (): Promise<JenkinsJob[]> => [job("root", rootFolderUrl, "folder")],
      getFolderJobs: async (folderUrl: string): Promise<JenkinsJob[]> => {
        folderRequests.push(folderUrl);
        return folderJobs.get(folderUrl) ?? [];
      },
      classifyJob: (jenkinsJob: JenkinsJob): JenkinsJobKind => (jenkinsJob as TestJob).kind
    } as unknown as JenkinsClient;
    const clientProvider = {
      getClient: async (): Promise<JenkinsClient> => client,
      getAuthSignature: async (): Promise<string> => "auth"
    } as unknown as JenkinsClientProvider;
    const index = new JenkinsJobIndex(new JenkinsDataCache(), clientProvider);

    const iterator = index
      .iterateJobsForEnvironment(environment, {
        mode: "refresh",
        batchSize: 1,
        concurrency: 1,
        backoffBaseMs: 0,
        backoffMaxMs: 0,
        maxRetries: 0
      })
      [Symbol.asyncIterator]();

    const first = await iterator.next();
    assert.equal(first.done, false);
    assert.equal(first.value[0]?.name, "leaf");

    await iterator.return?.();
    await setImmediate();

    assert.deepEqual(folderRequests, [rootFolderUrl]);
  });
});

it("consumes leaves before opening additional folders and keeps truncated scans out of search", async () => {
  const folders = Array.from({ length: 300 }, (_, i) =>
    job(String(i), `${environment.url}job/${i}/`, "multibranch")
  );
  const getFolderJobs = vi.fn(async (url: string) =>
    Array.from({ length: 50 }, (_, i) => job(String(i), `${url}job/${i}/`, "job"))
  );
  const client = {
    getRootJobs: async () => folders,
    getFolderJobs,
    classifyJob: (j: TestJob) => j.kind
  };
  const cache = new JenkinsDataCache();
  const index = new JenkinsJobIndex(cache, {
    getAuthSignature: async () => "auth",
    getClient: async () => client
  } as unknown as JenkinsClientProvider);
  const onLimitReached = vi.fn();
  const results = await index.getAllJobsForEnvironment(environment, {
    maxResults: 100,
    maxFolderRequests: 100,
    onLimitReached
  });
  assert.equal(results.length, 100);
  assert.ok(getFolderJobs.mock.calls.length <= 5);
  assert.equal(onLimitReached.mock.calls.length, 1);
  assert.deepEqual(cache.keys(), []);
  getFolderJobs.mockClear();
  const limited = await index.getAllJobsForEnvironment(environment, {
    maxResults: 2000,
    maxFolderRequests: 2,
    onLimitReached
  });
  assert.equal(limited.length, 100);
  assert.equal(getFolderJobs.mock.calls.length, 2);
  assert.equal(onLimitReached.mock.calls.length, 2);
  assert.deepEqual(cache.keys(), []);
});
