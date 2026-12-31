import * as http from "node:http";
import { searchCommits } from "../src/commitSearch/CommitSearch";
import { HistoryService } from "../src/history/HistoryService";
import { JenkinsClient } from "../src/jenkins/JenkinsClient";
import assert from "node:assert/strict";
import { describe, it, vi } from "vitest";
import type { JenkinsClientProvider } from "../src/jenkins/JenkinsClientProvider";
import { JenkinsDataService } from "../src/jenkins/JenkinsDataService";
import { JenkinsBuildsApi } from "../src/jenkins/client/JenkinsBuildsApi";
import { JenkinsJobsApi } from "../src/jenkins/client/JenkinsJobsApi";
import { CancellationError, JenkinsRequestError } from "../src/jenkins/errors";
import { createJenkinsClientContext } from "./helpers/jenkinsClientContext";

const environment = {
  scope: "workspace" as const,
  environmentId: "ci",
  url: "https://jenkins.example.com/"
};
const root = environment.url;
const folder = { name: "folder", url: `${root}job/folder/` };
const jobs = [{ name: "direct", url: `${root}job/direct/` }, folder];

function dataFor(read: (url: string, signal?: AbortSignal) => Promise<unknown>) {
  const context = createJenkinsClientContext({
    requestJson: async <T>(
      url: string,
      options?: { signal?: AbortSignal; beforeRequest?: () => void }
    ) => {
      options?.beforeRequest?.();
      return (await read(url, options?.signal)) as T;
    }
  });
  const buildsApi = new JenkinsBuildsApi(context);
  const jobsApi = new JenkinsJobsApi(context);
  const client = {
    getBuilds: buildsApi.getBuilds.bind(buildsApi),
    getRootJobs: jobsApi.getRootJobs.bind(jobsApi),
    getFolderJobs: jobsApi.getFolderJobs.bind(jobsApi),
    classifyJob: ({ name }: { name: string }) => (name === "folder" ? "folder" : "job")
  };
  return new JenkinsDataService(
    {
      getClient: async () => client,
      getAuthSignature: async () => "auth"
    } as unknown as JenkinsClientProvider,
    {
      buildParameterRequestPreparer: {
        prepareBuildParameters: async () => ({ hasParameters: false })
      }
    }
  );
}

describe("commit search projection", () => {
  it("pages strict history directly, with bounded changelog hashes and no details or parameters", async () => {
    const controller = new AbortController();
    const calls: string[] = [];
    const builds = [{ number: 3, url: `${folder.url}3/` }];
    const data = dataFor(async (url, signal) => {
      assert.equal(signal, controller.signal);
      const tree = new URL(url).searchParams.get("tree");
      assert.ok(tree);
      calls.push(tree);
      return { allBuilds: builds };
    });
    for (const offset of [undefined, 100, 100]) {
      const result = await data.getBuildsForJob(environment, folder.url, 100, {
        signal: controller.signal,
        offset,
        detailLevel: "commitSearch",
        includeParameters: true,
        includeDescription: true
      });
      assert.deepEqual(result, builds);
    }
    assert.equal(calls.length, 3);
    assert.match(calls[0], /^allBuilds\[.*\]\{0,100\}$/);
    assert.match(calls[1], /\]\{100,200\}$/);
    assert.match(calls[1], /lastBuiltRevision\[SHA1/);
    assert.match(calls[1], /pullHash,mergeHash/);
    assert.match(
      calls[1],
      /changeSet\[kind,repositoryUrl,remoteUrls,truncated,items\[commitId,id,repositoryUrl,remoteUrls\]\{0,101\}/
    );
    assert.match(calls[1], /changeSets\[.*\]\{0,11\}/);
    assert.doesNotMatch(
      calls[1],
      /description|causes|parameters|msg|author|comment|paths|artifacts|console/i
    );
    controller.abort();
    await assert.rejects(
      data.getBuildsForJob(environment, folder.url, 100, {
        signal: controller.signal,
        detailLevel: "commitSearch"
      }),
      { name: "AbortError" }
    );
    assert.equal(calls.length, 3);
  });
  it("rejects a missing history page instead of reporting no matches", async () => {
    const data = dataFor(async () => ({ builds: [] }));
    await assert.rejects(
      data.getBuildsForJob(environment, folder.url, 100, { detailLevel: "commitSearch" }),
      /missing allBuilds/
    );
  });
});

describe("budgeted job discovery", () => {
  it.each([0, 1, 2, 3, 4])(
    "counts root and folder attempts including retries with budget %i",
    async (budget) => {
      const { signal } = new AbortController();
      let attempts = 0;
      let remaining = budget;
      const onLimitReached = vi.fn();
      const data = dataFor(async (url, received) => {
        attempts++;
        assert.equal(signal, received);
        if (attempts === 1 || attempts === 3) throw new JenkinsRequestError("busy", 503);
        return {
          jobs: url.startsWith(folder.url)
            ? [{ name: "child", url: `${folder.url}job/child/` }]
            : jobs
        };
      });
      const entries = await data.getAllJobsForEnvironment(environment, {
        signal,
        reserveRequest: () => remaining-- > 0,
        onLimitReached,
        backoffBaseMs: 0
      });
      assert.equal(attempts, budget);
      assert.equal(entries.length, budget < 2 ? 0 : budget < 4 ? 1 : 2);
      assert.equal(onLimitReached.mock.calls.length, budget < 4 ? 1 : 0);
      const before = attempts;
      await data.getAllJobsForEnvironment(environment, { signal, backoffBaseMs: 0 });
      assert.equal(attempts === before, budget === 4);
    }
  );
  it("revalidates permissive cached discovery before using it in commit search", async () => {
    const data = dataFor(async () => ({}));
    assert.deepEqual(await data.getJobsForFolder(environment, folder.url), []);
    assert.deepEqual(await data.getAllJobsForEnvironment(environment), []);
    await assert.rejects(
      data.getJobsForFolder(environment, folder.url, { beforeRequest: () => {} }),
      /incomplete job list/
    );
    await assert.rejects(
      data.getAllJobsForEnvironment(environment, { reserveRequest: () => true }),
      /incomplete job list/
    );
  });
  it("reports a missing job array, keeps valid siblings and permits recovery", async () => {
    let omit = true;
    const data = dataFor(async (url) =>
      url.startsWith(folder.url)
        ? omit
          ? {}
          : { jobs: [{ name: "child", url: `${folder.url}job/child/` }] }
        : { jobs }
    );
    const onFolderError = vi.fn();
    const options = { reserveRequest: () => true, onFolderError };
    assert.equal((await data.getAllJobsForEnvironment(environment, options)).length, 1);
    assert.equal(onFolderError.mock.calls.length, 1);
    omit = false;
    assert.equal((await data.getAllJobsForEnvironment(environment, options)).length, 2);
  });
  it("keeps other results after an opted-in folder failure and never caches partial results", async () => {
    let denied = true;
    const data = dataFor(async (url) => {
      if (!url.startsWith(folder.url)) return { jobs };
      if (denied) throw new JenkinsRequestError("denied", 403);
      return { jobs: [{ name: "recovered", url: `${folder.url}job/recovered/` }] };
    });
    const onFolderError = vi.fn();
    const entries = await data.getAllJobsForEnvironment(environment, { onFolderError });
    assert.deepEqual(
      entries.map((j) => j.name),
      ["direct"]
    );
    assert.equal(onFolderError.mock.calls.length, 1);
    await assert.rejects(data.getAllJobsForEnvironment(environment), /denied/);
    denied = false;
    assert.equal((await data.getAllJobsForEnvironment(environment)).length, 2);
  });
  it.each(["root", "folder"])(
    "aborts an in-flight %s read without treating it as a partial result",
    async (where) => {
      const controller = new AbortController();
      const onFolderError = vi.fn();
      const data = dataFor(async (url, signal) => {
        if (where === "folder" && !url.startsWith(folder.url)) return { jobs };
        assert.equal(signal, controller.signal);
        controller.abort();
        signal?.throwIfAborted();
        return { jobs: [] };
      });
      await assert.rejects(
        data.getAllJobsForEnvironment(environment, { signal: controller.signal, onFolderError }),
        where === "root" ? { name: "AbortError" } : CancellationError
      );
      assert.equal(onFolderError.mock.calls.length, 0);
    }
  );
});

describe("commit search transport", () => {
  it.each(["environment", "job", "multibranch"] as const)(
    "counts redirects and suppresses browser authentication for %s searches",
    async (kind) => {
      let attempts = 0;
      const server = http.createServer((req, res) => {
        attempts++;
        if (req.url?.startsWith("/redirected")) {
          res.writeHead(403, { "www-authenticate": "LocalSSO" });
          res.end("Local SSO session required");
        } else {
          res.writeHead(302, { location: "/redirected" });
          res.end();
        }
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      try {
        const address = server.address();
        assert.ok(address && typeof address !== "string");
        const url = `http://127.0.0.1:${address.port}/`;
        const refreshAuthConfig = vi.fn(async () => undefined);
        const client = new JenkinsClient({
          baseUrl: url,
          authConfig: {
            type: "sso",
            loginUrl: `${url}__sso/login`,
            headers: { Cookie: "session=stale" }
          },
          refreshAuthConfig
        });
        const data = new JenkinsDataService(
          {
            getClient: async () => client,
            getAuthSignature: async () => "auth"
          } as unknown as JenkinsClientProvider,
          {
            buildParameterRequestPreparer: {
              prepareBuildParameters: async () => ({ hasParameters: false })
            }
          }
        );
        const history = new HistoryService(data);
        for (const maxRequests of [1, 2]) {
          attempts = 0;
          const result = await searchCommits(
            {
              environment: { ...environment, url },
              scope: { kind, url: `${url}job/team/` },
              sha: "abcdef1",
              limits: { maxJobs: 1, maxRequests, maxBuildsPerJob: 1, timeoutSeconds: 3 },
              signal: new AbortController().signal
            },
            { data, history }
          );
          assert.equal(attempts, maxRequests);
          assert.equal(result.requests, attempts);
          assert.ok(result.issues.length > 0);
          assert.equal(refreshAuthConfig.mock.calls.length, 0);
        }
        history.dispose();
      } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    }
  );
});
