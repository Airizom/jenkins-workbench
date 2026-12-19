import assert from "node:assert/strict";
import { setImmediate, setTimeout as delay } from "node:timers/promises";
import { it, vi } from "vitest";
import type * as vscode from "vscode";
import { JenkinsRequestError } from "../src/jenkins/errors";
import type { JenkinsDataService, JobSearchEntry } from "../src/jenkins/JenkinsDataService";
import type {
  PendingInputSummaryListener,
  PendingInputRefreshCoordinator
} from "../src/services/PendingInputRefreshCoordinator";
import type { JenkinsEnvironmentStore } from "../src/storage/JenkinsEnvironmentStore";
import type { JenkinsWatchStore } from "../src/storage/JenkinsWatchStore";
import type { JenkinsPinStore } from "../src/storage/JenkinsPinStore";
import { JenkinsWorkbenchTreeDataProvider } from "../src/tree/TreeDataProvider";
import { TreeExpansionState } from "../src/tree/TreeExpansionState";
import type { JenkinsTreeFilter } from "../src/tree/TreeFilter";
import {
  ActivityFolderTreeItem,
  BuildTreeItem,
  JobsFolderTreeItem,
  PinnedJobsFolderTreeItem,
  type WorkbenchTreeElement
} from "../src/tree/TreeItems";

const environment = {
  scope: "workspace" as const,
  environmentId: "test",
  url: "https://jenkins.example/"
};
const jobs = Array.from(
  { length: 100 },
  (_, i): JobSearchEntry => ({
    name: String(i),
    fullName: String(i),
    path: [],
    kind: "pipeline",
    url: `${environment.url}job/${i}/`,
    color: "blue_anime"
  })
);

async function fixture() {
  const roots = vi.fn(async () => [{ ...environment, id: environment.environmentId }]);
  const pins = vi.fn(async () => jobs.slice(0, 2).map((job) => ({ jobUrl: `${job.url}job/pin/` })));
  const getJobInfo = vi.fn(async (_env: unknown, url: string) => {
    if (url.startsWith(jobs[0].url)) throw new JenkinsRequestError("Unauthorized", 401);
    throw Object.assign(new Error("Offline"), { code: "ECONNREFUSED" });
  });
  const builds = vi.fn(async (_env: unknown, url: string) =>
    [2, 1].map((number) => ({
      number,
      url: `${url}${number}/`,
      building: true,
      description: "<b>hello</b>"
    }))
  );
  let listener!: PendingInputSummaryListener;
  const tree = new JenkinsWorkbenchTreeDataProvider(
    {
      listEnvironmentsWithScope: roots,
      getSignInRequirement: async () => "none"
    } as unknown as JenkinsEnvironmentStore,
    {
      getJobInfo,
      getBuildsForJob: builds,
      getJobCollection: async () => jobs,
      async *iterateJobsForEnvironment() {
        yield jobs;
      }
    } as unknown as JenkinsDataService,
    { getWatchedJobUrls: async () => new Set() } as unknown as JenkinsWatchStore,
    { listPinnedJobsForEnvironment: pins } as unknown as JenkinsPinStore,
    {
      getJobFilterMode: () => "all",
      filterJobs: (_env: unknown, items: unknown[]) => items
    } as unknown as JenkinsTreeFilter,
    {},
    {},
    { excludedNames: [] },
    {
      maxItemsPerGroup: 50,
      collection: {
        maxFolderRequests: 100,
        maxScanResults: 2000,
        jobSearchBatchSize: 50,
        pendingInputCandidateLimit: 100,
        pendingInputLookupConcurrency: 4,
        pendingInputBuildLookupLimit: 5,
        refreshMinIntervalMs: 60000
      }
    },
    {
      getSummaries: async () => new Map(),
      onSummaryChange: (fn: PendingInputSummaryListener) => {
        listener = fn;
        return () => {};
      }
    } as unknown as PendingInputRefreshCoordinator
  );
  const events: Array<WorkbenchTreeElement | undefined> = [];
  tree.onDidChangeTreeData((item) => events.push(item));
  const [root] = await tree.getChildren();
  const folders = await tree.getChildren(root);
  const load = async (item: WorkbenchTreeElement) => {
    await tree.getChildren(item);
    await setImmediate();
    return tree.getChildren(item);
  };
  const change = (buildUrl: string, awaitingInput: boolean) =>
    listener({
      environment,
      buildUrl,
      summary: { awaitingInput, count: Number(awaitingInput), fetchedAt: Date.now() }
    });
  return {
    tree,
    root,
    roots,
    pins,
    builds,
    change,
    events,
    load,
    getJobInfo,
    activity: folders.find(
      (item) => item instanceof ActivityFolderTreeItem
    ) as ActivityFolderTreeItem,
    jobsFolder: folders.find((item) => item instanceof JobsFolderTreeItem) as JobsFolderTreeItem,
    pinned: folders.find(
      (item) => item instanceof PinnedJobsFolderTreeItem
    ) as PinnedJobsFolderTreeItem
  };
}

it("stabilizes the environment badge when two cached pins have different errors", async () => {
  const { tree, events, load, pinned, getJobInfo } = await fixture();
  await load(pinned);
  const [root] = await tree.getChildren();
  assert.match(String(root.description), /Sign-in failed/);
  events.length = 0;
  for (let i = 0; i < 5; i++) await tree.getChildren(pinned);
  assert.equal(getJobInfo.mock.calls.length, 2);
  assert.deepEqual(events, []);
  tree.dispose();
});

it("regroups concurrent approvals without repeating enrichment or refreshing unrelated jobs", async () => {
  const { tree, events, load, activity, builds, change, jobsFolder } = await fixture();
  const [running] = await load(activity);
  assert.equal(running.label, "Running");
  assert.equal(builds.mock.calls.length, 100);
  const [job, other] = await load(jobsFolder);
  const [first, second] = await load(job);
  const [unrelated] = await load(other);
  assert.ok(first instanceof BuildTreeItem && second instanceof BuildTreeItem);
  assert.equal(first.tooltip, undefined);
  const resolved = tree.resolveTreeItem(tree.getTreeItem(first), first);
  assert.match(String((resolved.tooltip as vscode.MarkdownString).value), /hello/);
  builds.mockClear();
  events.length = 0;
  change(first.buildUrl, true);
  change(second.buildUrl, true);
  await delay(5);
  assert.deepEqual(events, [first, second, activity]);
  assert.ok(first.awaitingInput && second.awaitingInput);
  assert.deepEqual(
    (await tree.getChildren(activity)).map((row) => row.label),
    ["Awaiting Input", "Running"]
  );
  change(first.buildUrl, false);
  await delay(5);
  assert.equal((await tree.getChildren(activity))[0].label, "Awaiting Input");
  change(second.buildUrl, false);
  await delay(5);
  assert.equal((await tree.getChildren(activity))[0].label, "Running");
  assert.equal((await tree.getChildren(other))[0], unrelated);
  assert.equal(builds.mock.calls.length, 0);
  tree.dispose();
});

it("keeps a cached build current when input changes before its first render", async () => {
  const { tree, load, jobsFolder, change, builds } = await fixture();
  const [job] = await load(jobsFolder);
  await tree.getChildren(job); // Cold read returns the loading placeholder.
  await setImmediate();
  change(`${jobs[0].url}2/`, true);
  await delay(5);
  const [row] = await tree.getChildren(job);
  assert.ok(row instanceof BuildTreeItem && row.awaitingInput);
  assert.equal(builds.mock.calls.length, 1);
  tree.dispose();
});

it("shares an Activity scan on a tick and stops scheduling work after invalidation", async () => {
  const { tree, activity, builds, events } = await fixture();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  builds.mockImplementation(async () => {
    await gate;
    return [];
  });
  await tree.getChildren(activity);
  await setImmediate();
  assert.equal(builds.mock.calls.length, 4);
  tree.refreshActivity(environment);
  await tree.getChildren(activity);
  assert.equal(events.length, 0);
  tree.refreshViewOnly();
  release();
  await setImmediate();
  assert.equal(builds.mock.calls.length, 4);
  assert.equal(events.length, 0);
  tree.dispose();
});

it("shares ancestor reads across sibling expansion paths only within one restore", async () => {
  const { tree, load, jobsFolder, roots, pins } = await fixture();
  const rows = await load(jobsFolder);
  const paths = await Promise.all(rows.map((row) => tree.buildExpansionPath(row)));
  const reveal = vi.fn();
  const expansion = new TreeExpansionState(
    {
      onDidExpandElement: () => ({ dispose() {} }),
      onDidCollapseElement: () => ({ dispose() {} }),
      reveal
    } as unknown as vscode.TreeView<WorkbenchTreeElement>,
    tree
  );
  roots.mockClear();
  pins.mockClear();
  await expansion.restore(
    paths.map((path) => {
      assert.ok(path);
      return path;
    })
  );
  assert.equal(reveal.mock.calls.length, 100);
  assert.equal(roots.mock.calls.length, 1);
  assert.equal(pins.mock.calls.length, 1);
  await expansion.restore(expansion.snapshot());
  assert.equal(roots.mock.calls.length, 2);
  expansion.dispose();
  tree.dispose();
});
