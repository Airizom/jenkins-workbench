import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GitComparison } from "../src/git/GitComparisonTypes";
import { LIMITS } from "../src/git/GitLimits";
import type { JenkinsBuildDetails } from "../src/jenkins/types";
import type { BuildInspectionBackend } from "../src/panels/shared/backend/BuildInspectionBackend";
import {
  isSourceAction,
  isSourceModel,
  type SourceChangesModel,
  type SourceRequest
} from "../src/panels/buildCompare/shared/SourceChanges";
import { EventEmitter, Uri } from "./helpers/vscodeStub";

const app = "github.com/team/app";
const library = "github.com/team/utils";
const baseline = "a".repeat(40);
const target = "b".repeat(40);
const pull = "c".repeat(40);
const appPair = { repository: app, baseline, target };
const environment = {
  scope: "workspace" as const,
  environmentId: "local",
  url: "https://ci.test/"
};
const url = `${environment.url}job/feature/3/`;
const checkout = {
  remoteUrls: ["https://user:secret@github.com/team/app.git"],
  lastBuiltRevision: { SHA1: target }
};
const scm = { _class: "jenkins.scm.api.SCMRevisionAction" };
const details = {
  url,
  number: 3,
  queueId: 17,
  timestamp: 120,
  building: false,
  result: "SUCCESS",
  actions: [checkout, scm]
};
const revision = {
  _class: "org.jenkinsci.plugins.github_branch_source.PullRequestSCMRevision",
  head: { checkoutStrategy: "MERGE", sourceOwner: "fork", sourceRepo: "app" },
  pullHash: pull,
  mergeHash: target
};
const response = { ...details, actions: [checkout, { ...scm, revision }] };
const changes = new EventEmitter<void>();
const opened = new EventEmitter<void>();
const closed = new EventEmitter<void>();
const repo = (identity: string) => ({
  rootUri: Uri.file(resolve("/local", identity)),
  state: { onDidChange: changes.event, remotes: [{ fetchUrl: `https://user:secret@${identity}` }] }
});
const api = {
  onDidOpenRepository: opened.event,
  onDidCloseRepository: closed.event,
  git: { path: resolve("/usr/bin/git") },
  repositories: [repo(app)]
};
const writeText = vi.fn();
const openExternal = vi.fn();
const showInformationMessage = vi.fn();
const compare = vi.fn<() => Promise<GitComparison>>();
const open = vi.fn();
vi.doMock("vscode", () => ({
  Uri,
  workspace: { isTrusted: true },
  env: { clipboard: { writeText }, openExternal },
  window: { showInformationMessage }
}));
vi.doMock("../src/git/GitExtensionApi", () => ({ getGitApi: async () => api }));
vi.doMock("../src/git/GitComparison", () => ({ compareRevisions: compare }));
vi.doMock("../src/git/HistoricalDiff", () => ({
  openHistoricalDiff: open,
  HistoricalDiffError: class extends Error {}
}));
const { SourceChangesCoordinator } = await import(
  "../src/panels/buildCompare/SourceChangesCoordinator"
);
const { sourceRun, sourceRuns } = await import("../src/panels/buildCompare/BuildCompareSourceRuns");
const { LocalGitError } = await import("../src/git/LocalGit");
const result: GitComparison = {
  commitCount: 1,
  fileCount: 1,
  additions: 1,
  deletions: 0,
  ancestor: true,
  notices: [],
  commits: [{ sha: target, author: "Author", timestamp: 500, message: "Change" }],
  files: [{ status: "added", path: "file.txt", after: { oid: pull, mode: "100644" } }]
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function fixture(pairs = [appPair]) {
  const models: SourceChangesModel[] = [];
  const runs = vi.fn(async (_signal: AbortSignal) => ({ pairs, notices: [] as string[] }));
  const coordinator = new SourceChangesCoordinator(
    2,
    runs,
    () => true,
    ({ source }) => models.push(source)
  );
  const last = () => models[models.length - 1];
  const send = (request: SourceRequest, generation = last().generation, revision = 2) => {
    const message = { type: "sourceAction" as const, revision, generation, request };
    expect(isSourceAction(message)).toBe(true);
    coordinator.handle(message);
  };
  coordinator.ready();
  return { models, runs, coordinator, last, send };
}
const flush = () => new Promise<void>((done) => setImmediate(done));

beforeEach(() => {
  changes.dispose();
  opened.dispose();
  closed.dispose();
  vi.clearAllMocks();
  compare.mockResolvedValue(result);
  api.repositories = [repo(app)];
});
afterEach(() => vi.useRealTimers());

describe("source actions", () => {
  it("keeps only host-issued row actions for the selected repository and revision", async () => {
    const { models, runs, coordinator, last, send } = fixture();
    await flush();
    expect(models.every(isSourceModel)).toBe(true);
    const { selectedId, files, commits, generation } = last();
    expect(selectedId).toBeDefined();
    expect(JSON.stringify(models)).not.toMatch(/secret|\/local|oid|100644/);
    const file = {
      kind: "diff" as const,
      repositoryId: selectedId as string,
      targetId: files[0].id
    };
    send(file, generation - 1);
    send(file, generation, 1);
    send({ ...file, repositoryId: randomUUID() });
    send({ ...file, targetId: commits[0].id });
    send({ ...file, kind: "openCommit" });
    expect(open).not.toHaveBeenCalled();
    expect(openExternal).not.toHaveBeenCalled();
    send(file);
    expect(open).toHaveBeenCalledWith(expect.anything(), result.files[0], baseline, target);
    send({ ...file, kind: "copyPath" });
    send({ ...file, kind: "copySha", targetId: commits[0].id });
    send({ ...file, kind: "openCommit", targetId: commits[0].id });
    expect(writeText.mock.calls).toEqual([["file.txt"], [target]]);
    expect(openExternal.mock.calls[0][0].toString()).toBe(`https://${app}/commit/${target}`);
    coordinator.ready();
    expect(last().generation).toBe(generation);
    expect(runs).toHaveBeenCalledOnce();
    api.repositories = [];
    send(file);
    expect(open).toHaveBeenCalledOnce();
    expect(last().status).toBe("unavailable");
    api.repositories = [repo(app)];
    send({ kind: "retry" });
    await flush();
    expect(last().status).toBe("available");
    send(file);
    expect(open).toHaveBeenCalledOnce();
    send({ ...file, repositoryId: last().selectedId as string, targetId: last().files[0].id });
    expect(open).toHaveBeenCalledTimes(2);
    coordinator.dispose();
  });

  it("invalidates identical results on membership changes but ignores ordinary edits", async () => {
    const { coordinator, last, runs } = fixture([{ ...appPair, target: baseline }]);
    await flush();
    expect(last().status).toBe("identical");
    changes.fire();
    expect(runs).toHaveBeenCalledOnce();
    api.repositories.push({ ...repo(app), rootUri: Uri.file(resolve("/other")) });
    opened.fire();
    await flush();
    expect(last().selectedId).toBeUndefined();
    expect(last().repositories[0].multipleClones).toBe(true);
    api.repositories.pop();
    closed.fire();
    await flush();
    expect(last().status).toBe("identical");
    api.repositories[0].state.remotes = [];
    changes.fire();
    await flush();
    expect(last().status).toBe("unavailable");
    api.repositories = [repo(app)];
    coordinator.ready();
    await flush();
    expect(last().status).toBe("identical");
    api.repositories = [];
    closed.fire();
    await flush();
    expect(last().status).toBe("unavailable");
    const final = last();
    coordinator.dispose();
    api.repositories = [repo(app)];
    opened.fire();
    await flush();
    expect(last()).toBe(final);
  });

  it("retains a safe unavailable marker until the file can be opened", async () => {
    const { last, send, coordinator } = fixture();
    await flush();
    const request = {
      kind: "diff" as const,
      repositoryId: last().selectedId as string,
      targetId: last().files[0].id
    };
    open.mockRejectedValueOnce(new LocalGitError("missing", "Missing object."));
    send(request);
    await flush();
    expect(last().files[0].unavailable).toBe("Missing object.");
    expect(isSourceModel(last())).toBe(true);
    send(request);
    await flush();
    expect(last().files[0].unavailable).toBeUndefined();
    const model = last();
    open.mockRejectedValueOnce(new Error("secret"));
    send(request);
    coordinator.dispose();
    await flush();
    expect(last()).toBe(model);
  });

  it("rejects path, URL, SHA, generation and ID injection", () => {
    const message = {
      type: "sourceAction",
      revision: 1,
      generation: 3,
      request: { kind: "diff", repositoryId: randomUUID(), targetId: randomUUID() }
    };
    for (const fields of [
      { path: "../x" },
      { url: "file:///tmp" },
      { sha: target },
      { kind: "unknown" },
      { targetId: "--help" },
      { repositoryId: app }
    ])
      expect(isSourceAction({ ...message, request: { ...message.request, ...fields } })).toBe(
        false
      );
    for (const fields of [
      { generation: 0 },
      { revision: NaN },
      { extra: true },
      { generation: 2.5 }
    ])
      expect(isSourceAction({ ...message, ...fields })).toBe(false);
  });

  it("waits for selection, cancels old reads and ignores racing results and actions", async () => {
    api.repositories.push(repo(library));
    const { coordinator, last, send, runs } = fixture([
      appPair,
      { ...appPair, repository: library }
    ]);
    await flush();
    expect(compare).not.toHaveBeenCalled();
    const [one, two] = last().repositories;
    const slow = deferred<GitComparison>();
    compare.mockReturnValueOnce(slow.promise);
    send({ kind: "select", repositoryId: one.id });
    await flush();
    expect(runs.mock.calls[0][0].aborted).toBe(true);
    send({ kind: "select", repositoryId: two.id });
    await flush();
    const model = last();
    expect(model.selectedId).toBe(two.id);
    slow.resolve({ ...result, commitCount: 91 });
    await flush();
    expect(last()).toBe(model);
    const pending = deferred<void>();
    open.mockReturnValueOnce(pending.promise);
    send({ kind: "diff", repositoryId: two.id, targetId: model.files[0].id });
    const reader = open.mock.calls[0][0];
    reader.check();
    coordinator.dispose();
    expect(() => reader.check()).toThrow();
    pending.resolve();
  });

  it("recovers from missing objects without trusting raw failure messages", async () => {
    compare
      .mockRejectedValueOnce(new LocalGitError("missing", "Missing objects"))
      .mockRejectedValueOnce(new Error("secret"));
    const { last, send } = fixture();
    await flush();
    expect(last().status).toBe("unavailable");
    send({ kind: "retry" });
    await flush();
    expect(last().status).toBe("error");
    expect(JSON.stringify(last())).not.toContain("secret");
    send({ kind: "retry" });
    await flush();
    expect(last().status).toBe("available");
  });

  it("stops on deadline without allowing a late result to override it", async () => {
    vi.useFakeTimers();
    const slow = deferred<GitComparison>();
    compare.mockReturnValueOnce(slow.promise);
    const { last, runs } = fixture();
    await vi.advanceTimersByTimeAsync(LIMITS.deadline);
    expect(runs.mock.calls[0][0].aborted).toBe(true);
    slow.resolve(result);
    await vi.advanceTimersByTimeAsync(1);
    expect(last().summaryLabel).toMatch(/timed out/);
  });

  it("shows verified pairs even when none has a matching local checkout", async () => {
    api.repositories = [];
    const { last } = fixture();
    await flush();
    expect(last().repositories[0]).toMatchObject({ ...appPair, local: false });
    expect(last().status).toBe("unavailable");
    expect(compare).not.toHaveBeenCalled();
  });
});

describe("supplemental SCM requests", () => {
  function read(patch: Partial<JenkinsBuildDetails>) {
    const getBuildDetails = vi.fn(async () => ({ ...response, ...patch }));
    const backend = { status: { getBuildDetails } } as unknown as BuildInspectionBackend;
    const original = {
      ...details,
      number: 1,
      url: `${environment.url}job/main/1/`,
      actions: [{ ...checkout, lastBuiltRevision: { SHA1: baseline } }]
    };
    return {
      getBuildDetails,
      run: sourceRuns(
        sourceRun(backend, environment, original.url, original),
        sourceRun(backend, environment, url, details)
      )
    };
  }
  it.each([{ queueId: 999 }, { result: "FAILURE" }, { timestamp: 999 }])(
    "corroborates selected values omitted from partial details %o",
    async (patch) => {
      const backend = {
        status: { getBuildDetails: async () => ({ ...response, ...patch }) }
      } as unknown as BuildInspectionBackend;
      const run = sourceRun(
        backend,
        environment,
        url,
        { ...details, queueId: undefined, result: undefined, timestamp: undefined },
        { buildNumber: 3, queueId: 17, timestamp: 120, completion: { result: "SUCCESS" } }
      );
      await expect(run(new AbortController().signal)).rejects.toThrow("Unverified");
    }
  );
  it("keeps a numbered comparison link’s timestamp through partial details and SCM verification", async () => {
    const { verifyComparisonNumber } = await import("../src/commands/palette/BuildReferences");
    const { comparisonPair, comparisonSides } = await import(
      "../src/commands/build/BuildComparisonPair"
    );
    const job = { environment, jobUrl: `${environment.url}job/feature/`, label: "Feature" };
    const getBuildDetails = async () => ({ ...details, queueId: undefined });
    const selected = await verifyComparisonNumber({ getBuildDetails }, job, 3);
    const pair = comparisonPair(
      { ...selected, buildNumber: 2, buildUrl: `${job.jobUrl}2/` },
      selected
    );
    const { baseline, target } = comparisonSides(pair);
    const expected = comparisonPair(baseline, target).expectedRuns?.get(url);
    const backend = {
      status: { getBuildDetails: async () => ({ ...response, queueId: undefined, timestamp: 999 }) }
    } as unknown as BuildInspectionBackend;
    const run = sourceRun(
      backend,
      environment,
      url,
      { ...details, queueId: undefined, timestamp: undefined },
      expected
    );
    await expect(run(new AbortController().signal)).rejects.toThrow("Unverified");
  });
  it("accepts an already observed internal controller alias", async () => {
    const alias = "https://internal.test/jenkins/job/feature/3/";
    const backend = {
      status: { getBuildDetails: async () => ({ ...response, url: alias }) }
    } as unknown as BuildInspectionBackend;
    const run = sourceRun(backend, environment, url, { ...details, url: alias });
    expect((await run(new AbortController().signal)).checkouts.get(app)?.sha).toBe(target);
  });
  it("reads only the PR projection and compares tested revisions across branches", async () => {
    const { getBuildDetails, run } = read({});
    const { signal } = new AbortController();
    expect((await run(signal)).pairs).toEqual([{ ...appPair, targetPull: pull }]);
    expect(getBuildDetails).toHaveBeenCalledExactlyOnceWith(environment, url, {
      signal,
      revisionsOnly: true,
      bypassCache: true
    });
  });
  it.each([
    { url: `${environment.url}job/other/3/` },
    { url: "https://other.example/job/feature/3/" },
    { url: "https://ci.test/another/job/feature/3/" },
    { number: 4 },
    { timestamp: 999 },
    { queueId: 2 },
    { result: "FAILURE" },
    { building: true }
  ])("rejects a replaced run %o", async (patch) => {
    await expect(read(patch).run(new AbortController().signal)).rejects.toThrow("Unverified");
  });
});
