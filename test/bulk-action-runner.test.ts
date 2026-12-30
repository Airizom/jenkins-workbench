import assert from "node:assert/strict";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { JenkinsEnvironmentRef } from "../src/jenkins/JenkinsEnvironmentRef";
import type { WorkbenchTreeElement } from "../src/tree/TreeItems";
import * as vscodeStub from "./helpers/vscodeStub";

const lines: string[] = [];
const token = { isCancellationRequested: false };
const progress = vi.fn();
const show = vi.fn();
const dispose = vi.fn();
const information = vi.fn(
  async (_message: string, ..._choices: unknown[]) => undefined as string | undefined
);
const warning = vi.fn(async (_message: string, options?: unknown, choice?: string) =>
  typeof options === "object" ? choice : undefined
);
const error = vi.fn(
  async (_message: string, ..._choices: unknown[]) => undefined as string | undefined
);
const withProgress = vi.fn(
  async (
    _options: unknown,
    callback: (reporter: { report: typeof progress }, cancellation: typeof token) => Promise<void>
  ) => callback({ report: progress }, token)
);
const createOutputChannel = vi.fn(() => ({
  appendLine: (line: string) => lines.push(line),
  show,
  dispose
}));

vi.doMock("vscode", () => ({
  ...vscodeStub,
  ProgressLocation: { Notification: 15 },
  window: {
    showInformationMessage: information,
    showInputBox: async () => "app-copy",
    showWarningMessage: warning,
    showErrorMessage: error,
    withProgress,
    createOutputChannel
  }
}));

const { copyJob } = await import("../src/commands/job/JobActionHandlers");
const { BulkActionService } = await import("../src/commands/bulk/BulkActionService");
const { resolveBulkActionTargets, isBulkActionEligible } = await import(
  "../src/commands/bulk/BulkActionTargets"
);
const { BuildTreeItem, JobTreeItem, QueueItemTreeItem, StalePinnedJobTreeItem } = await import(
  "../src/tree/TreeItems"
);

const environment: JenkinsEnvironmentRef = {
  environmentId: "one",
  name: "First Jenkins",
  scope: "workspace",
  url: "https://ci.example/"
};
function build(
  number: number,
  env = environment,
  url = `${env.url}job/demo/${number}/`
): WorkbenchTreeElement {
  return Object.assign(Object.create(BuildTreeItem.prototype), {
    environment: env,
    buildUrl: url,
    buildNumber: number,
    isBuilding: true,
    label: `#${number}`
  });
}
function job(
  name: string,
  env = environment,
  url = `${env.url}job/${name}/`
): WorkbenchTreeElement {
  return Object.assign(Object.create(JobTreeItem.prototype), {
    environment: env,
    jobUrl: url,
    presentation: "job",
    label: name
  });
}
function queue(id: number, env = environment): WorkbenchTreeElement {
  return Object.assign(Object.create(QueueItemTreeItem.prototype), {
    environment: env,
    queueId: id,
    label: `queued-${id}`
  });
}
function harness(isCurrentController?: () => boolean) {
  const dataService = {
    getBuildStopState: vi.fn(
      async (
        _env: unknown,
        url: string
      ): Promise<{ building: boolean; number?: number; queueId?: number }> => ({
        building: true,
        number: Number(url.split("/").filter(Boolean).at(-1))
      })
    ),
    stopBuild: vi.fn(async (_environment: unknown, _url: string, _active: () => boolean) => {}),
    escalateBuildStop: vi.fn(
      async (_environment: unknown, _url: string, _step: string, _active: () => boolean) =>
        ({ sent: true }) as
          | { sent: true; queueId?: number }
          | "not-running"
          | "unsupported"
          | "cancelled"
    ),
    getQueueItem: vi.fn(async (_env: unknown, id: number) => ({ id })),
    cancelQueueItem: vi.fn(async () => {})
  };
  const escalation = {
    followUp: vi.fn(async (_stage: string, _items: readonly WorkbenchTreeElement[]) => {}),
    dispose: vi.fn()
  };
  let escalationDependencies:
    | {
        runAction(
          action: string,
          items: readonly WorkbenchTreeElement[],
          options: { confirmed?: boolean }
        ): Promise<void>;
      }
    | undefined;
  const watchStore = {
    isWatched: vi.fn(async () => false),
    addWatch: vi.fn(async () => {}),
    removeWatch: vi.fn(async () => false)
  };
  const pinStore = {
    isPinned: vi.fn(async () => false),
    addPin: vi.fn(async () => {}),
    removePin: vi.fn(async () => false)
  };
  const refreshHost = { fullEnvironmentRefresh: vi.fn(() => ({ executed: true })) };
  const service = new BulkActionService({
    isCurrentController,
    dataService,
    watchStore,
    pinStore,
    refreshHost,
    createStopEscalation: (dependencies: NonNullable<typeof escalationDependencies>) => {
      escalationDependencies = dependencies;
      return escalation;
    }
  } as unknown as ConstructorParameters<typeof BulkActionService>[0]);
  return {
    service,
    dataService,
    watchStore,
    pinStore,
    refreshHost,
    escalation,
    escalationRun: (
      action: string,
      items: readonly WorkbenchTreeElement[],
      options: { confirmed?: boolean } = {}
    ) => escalationDependencies?.runAction(action, items, options)
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  lines.length = 0;
  token.isCancellationRequested = false;
  warning.mockImplementation(async (_message, options, choice) =>
    typeof options === "object" ? choice : undefined
  );
  information.mockResolvedValue(undefined);
});

describe("bulk target resolution", () => {
  it("deduplicates canonical resources but keeps environments and scopes distinct", () => {
    const anotherEnvironment = { ...environment, environmentId: "two" };
    const globalEnvironment = { ...environment, scope: "global" as const };
    const completed = Object.assign(build(2), { isBuilding: false });
    const resolution = resolveBulkActionTargets("stop", [
      build(1),
      build(1, environment, "https://legacy.example/view/main/job/demo/1/"),
      build(1, anotherEnvironment),
      build(1, globalEnvironment),
      completed,
      job("demo")
    ]);
    assert.equal(resolution.targets.length, 3);
    assert.equal(resolution.duplicates.length, 1);
    assert.equal(resolution.incompatible.length, 2);
    assert.equal(
      resolveBulkActionTargets("cancel", [queue(7), queue(7), queue(7, anotherEnvironment)]).targets
        .length,
      2
    );
  });

  it.each([true, false])(
    "revalidates a queue found on either selected alias (known first: %s)",
    async (knownFirst) => {
      const h = harness();
      const identified = Object.assign(
        build(9, environment, "https://legacy.example/view/all/job/demo/9/"),
        { queueId: 34 }
      );
      const selected = knownFirst ? [identified, build(9)] : [build(9), identified];
      const { targets, duplicates } = resolveBulkActionTargets("stop", selected);
      assert.equal(duplicates.length, 1);
      assert.equal(targets.length, 1);
      assert.equal(targets[0].kind === "build" && targets[0].item.queueId, 34);
      h.dataService.getBuildStopState.mockResolvedValue({ number: 9, queueId: 99, building: true });
      await h.service.run("stop", selected);
      expect(h.dataService.getBuildStopState).toHaveBeenCalledOnce();
      expect(h.dataService.stopBuild).not.toHaveBeenCalled();
    }
  );

  it.each(["stop", "terminate", "kill"] as const)(
    "excludes conflicting %s aliases even when selected again",
    (action) => {
      const { targets, incompatible, duplicates } = resolveBulkActionTargets(action, [
        Object.assign(build(9), { queueId: 34 }),
        Object.assign(build(9, environment, "https://legacy.example/view/all/job/demo/9/"), {
          queueId: 99
        }),
        build(9),
        build(10)
      ]);
      assert.equal(targets.length, 1);
      assert.equal(targets[0].kind === "build" && targets[0].item.buildNumber, 10);
      assert.equal(incompatible.length, 1);
      assert.equal(duplicates.length, 2);
    }
  );

  it("keeps overlapping job aliases once in first-seen order", () => {
    const jobUrl = "https://ci.example/job/demo/";
    const item = { environment, jobUrl, label: "demo" };
    const first = "https://legacy.example/job/demo/";
    const second = "https://ci.example/view/main/job/demo/";
    const { targets } = resolveBulkActionTargets("unpin", [
      { picked: "job", item: { ...item, aliases: [first, jobUrl] } },
      { picked: "job", item: { ...item, aliases: [second, first] } },
      { picked: "job", item: { ...item, aliases: [first, second] } }
    ]);
    assert.equal(targets.length, 1);
    assert.equal(targets[0].kind, "job");
    assert.deepEqual(targets[0].aliases, [jobUrl, first, second]);
  });

  it("merges every raw alias and permits stale pins only for unpinning", () => {
    const stale = Object.assign(Object.create(StalePinnedJobTreeItem.prototype), {
      environment,
      jobUrl: "https://legacy.example/job/demo/",
      label: "demo"
    }) as WorkbenchTreeElement;
    const resolution = resolveBulkActionTargets("unpin", [
      job("demo"),
      job("demo", environment, "https://ci.example/view/main/job/demo/"),
      stale
    ]);
    assert.equal(resolution.targets.length, 1);
    const target = resolution.targets[0];
    assert.equal(target.kind, "job");
    if (target.kind === "job") {
      assert.deepEqual(target.aliases, [
        "https://ci.example/job/demo/",
        "https://ci.example/view/main/job/demo/",
        "https://legacy.example/job/demo/"
      ]);
    }
    assert.equal(isBulkActionEligible("watch", stale), false);
    assert.equal(isBulkActionEligible("unpin", stale), true);
  });
});

it("copies an advertised job under its original servlet parent", async () => {
  const copy = vi.fn(async () => ({}));
  await copyJob(
    {
      dataService: { copyJob: copy },
      refreshHost: { fullEnvironmentRefresh: vi.fn() }
    } as unknown as Parameters<typeof copyJob>[0],
    job("app", environment, `${environment.url}jenkins/job/app/`) as InstanceType<
      typeof JobTreeItem
    >
  );
  assert.deepEqual(copy.mock.calls, [
    [environment, `${environment.url}jenkins/`, "app", "app-copy"]
  ]);
});

describe("BulkActionService", () => {
  it.each(["stop", "terminate", "kill"] as const)(
    "sends %s to each selected run and keeps public plugin endpoints separate from classic aliases",
    async (action) => {
      const h = harness();
      const targets = [
        build(42, environment, `${environment.url}jenkins/job/app/42/`),
        build(8, environment, `${environment.url}view/job/view/All/job/app/8/`),
        build(9, environment, "http://internal/view/job/job/app/9/"),
        build(42, environment, `${environment.url}view/team/custom-runs/job/app/42/`),
        build(42, environment, `${environment.url}job/app/42/`),
        build(42, environment, `${environment.url}view/All/job/app/42/`),
        build(42, environment, `${environment.url}job/folder/view/team/custom-runs/job/app/42/`),
        build(10, environment, "http://internal/job/matrix/os=linux/10/")
      ];
      const urls = [
        `${environment.url}jenkins/job/app/42/`,
        `${environment.url}job/app/8/`,
        `${environment.url}job/app/9/`,
        `${environment.url}view/team/custom-runs/job/app/42/`,
        `${environment.url}job/app/42/`,
        `${environment.url}job/folder/view/team/custom-runs/job/app/42/`,
        `${environment.url}job/matrix/os=linux/10/`
      ];
      await h.service.run(action, targets);
      if (action === "stop") {
        expect(h.dataService.stopBuild.mock.calls).toEqual(
          urls.map((url) => [environment, url, expect.any(Function)])
        );
      } else {
        expect(h.dataService.escalateBuildStop.mock.calls).toEqual(
          urls.map((url) => [
            environment,
            url,
            action === "terminate" ? "term" : "kill",
            expect.any(Function),
            { buildNumber: Number(url.split("/").at(-2)), queueId: undefined }
          ])
        );
      }
      h.service.dispose();
    }
  );

  it.each(["stop", "terminate", "kill"] as const)(
    "targets the selected folder run for %s across proxy and public aliases",
    async (action) => {
      const h = harness();
      const env = { ...environment, url: "https://public/job/" };
      const nested = `${env.url}job/team/job/app/7/`;
      const sibling = `${env.url}job/app/7/`;
      await h.service.run(action, [
        build(7, env, "http://internal/job/team/job/app/7/"),
        build(7, env, "/job/team/job/app/7/"),
        build(7, env, "job/team/job/app/7/"),
        build(7, env, nested),
        build(7, env, sibling)
      ]);
      if (action === "stop") {
        expect(h.dataService.stopBuild.mock.calls).toEqual([
          [env, nested, expect.any(Function)],
          [env, sibling, expect.any(Function)]
        ]);
      } else {
        const step = action === "terminate" ? "term" : "kill";
        expect(h.dataService.escalateBuildStop.mock.calls).toEqual([
          [env, nested, step, expect.any(Function), { buildNumber: 7, queueId: undefined }],
          [env, sibling, step, expect.any(Function), { buildNumber: 7, queueId: undefined }]
        ]);
      }
      h.service.dispose();
    }
  );

  it.each(["stop", "terminate", "kill"] as const)(
    "declines %s when a public endpoint and proxy interpretation name different runs",
    async (action) => {
      const h = harness();
      const env = { ...environment, url: "https://public/job/" };
      await h.service.run(action, [
        build(42, env, `${env.url}custom-runs/42/`),
        build(42, env, "/job/custom-runs/42/"),
        build(42, env, "//public/job/custom-runs/job/app/42/"),
        build(7, env, "/job/team/job/app/7/"),
        build(0, env, `${env.url}custom-runs/0/`)
      ]);
      assert.equal(h.dataService.stopBuild.mock.calls.length, 0);
      assert.equal(h.dataService.escalateBuildStop.mock.calls.length, 0);
      h.service.dispose();
    }
  );

  it.each(["stop", "terminate", "kill"] as const)(
    "sends %s once through a selected view alias and preserves explicit base-relative actions",
    async (action) => {
      const h = harness();
      const env = { ...environment, url: "https://public/job/" };
      const view = "view/All/job/app/7/";
      const plugin = "custom-runs/42/";
      const namedJob = "job/custom-runs/42/";
      await h.service.run(action, [
        build(7, env, view),
        build(7, env, `${env.url}job/app/7/`),
        build(7, env, `${env.url}view/Other/job/app/7/`),
        build(42, env, plugin),
        build(42, env, namedJob)
      ]);
      const urls = [view, plugin, namedJob].map((path) => env.url + path);
      if (action === "stop") {
        expect(h.dataService.stopBuild.mock.calls).toEqual(
          urls.map((url) => [env, url, expect.any(Function)])
        );
      } else {
        const step = action === "terminate" ? "term" : "kill";
        expect(h.dataService.escalateBuildStop.mock.calls).toEqual(
          urls.map((url) => [
            env,
            url,
            step,
            expect.any(Function),
            { buildNumber: Number(url.split("/").at(-2)), queueId: undefined }
          ])
        );
      }
      h.service.dispose();
    }
  );

  it.each(["stop", "terminate", "kill"] as const)(
    "skips %s for ambiguous foreign roots, plugin routes or mismatched run numbers",
    async (action) => {
      const h = harness();
      const env = { ...environment, url: `${environment.url}job/team/` };
      await h.service.run(action, [
        build(7, env, "http://internal/job/team/job/app/7/"),
        build(7, environment, "http://internal/view/job/view/job/b/7/"),
        build(7, environment, "http://internal/plugin/custom/job/app/7/"),
        build(7, environment, "http://internal/custom-run/7/"),
        build(7, environment, "http://internal/job/app/8/")
      ]);
      assert.equal(h.dataService.stopBuild.mock.calls.length, 0);
      assert.equal(h.dataService.escalateBuildStop.mock.calls.length, 0);
      h.service.dispose();
    }
  );

  it("does nothing when confirmation is declined and keeps output lazy", async () => {
    const h = harness();
    warning.mockResolvedValueOnce(undefined);
    await h.service.run("stop", [build(1)]);
    assert.equal(warning.mock.calls.length, 1);
    assert.equal(h.dataService.stopBuild.mock.calls.length, 0);
    assert.equal(withProgress.mock.calls.length, 0);
    assert.equal(createOutputChannel.mock.calls.length, 0);
    h.service.dispose();
    assert.equal(dispose.mock.calls.length, 0);
  });

  it("confirms once, bounds the preview, and reports skipped selections", async () => {
    const h = harness();
    const second = { ...environment, environmentId: "two", name: "Second Jenkins" };
    await h.service.run("cancel", [
      ...Array.from({ length: 22 }, (_, index) => queue(index, index === 0 ? second : environment)),
      job("demo"),
      queue(1)
    ]);
    assert.equal(warning.mock.calls.length, 1);
    const options = warning.mock.calls[0][1] as { modal: boolean; detail: string };
    assert.equal(options.modal, true);
    assert.match(options.detail, /Second Jenkins/);
    assert.match(options.detail, /First Jenkins/);
    assert.match(options.detail, /and 2 more/);
    assert.match(options.detail, /2 incompatible or duplicate/);
    assert.equal(h.dataService.cancelQueueItem.mock.calls.length, 22);
    assert.equal(h.refreshHost.fullEnvironmentRefresh.mock.calls.length, 2);
    assert.match(lines.join("\n"), /1 incompatible, 1 duplicate, 22 succeeded/);
  });

  it("limits remote concurrency and continues after failures", async () => {
    const h = harness();
    const releases: (() => void)[] = [];
    let active = 0;
    let maximum = 0;
    let calls = 0;
    h.dataService.stopBuild.mockImplementation(async () => {
      const call = ++calls;
      active++;
      maximum = Math.max(maximum, active);
      if (call <= 3) {
        await new Promise<void>((resolve) => releases.push(resolve));
      }
      active--;
      if (call === 2) {
        throw new Error("permission denied");
      }
    });
    const running = h.service.run(
      "stop",
      Array.from({ length: 5 }, (_, index) => build(index + 1))
    );
    await vi.waitFor(() => assert.equal(releases.length, 3));
    assert.equal(calls, 3);
    releases.forEach((release) => {
      release();
    });
    await running;
    assert.equal(maximum, 3);
    assert.equal(calls, 5);
    assert.equal(h.refreshHost.fullEnvironmentRefresh.mock.calls.length, 1);
    assert.equal(warning.mock.calls.length, 2);
    assert.match(lines.join("\n"), /permission denied/);
    assert.match(lines.join("\n"), /4 succeeded/);
  });

  it("cancels unsent work, awaits in-flight requests, and reports the remainder", async () => {
    const h = harness();
    const releases: (() => void)[] = [];
    h.dataService.stopBuild.mockImplementation(
      async () => new Promise<void>((resolve) => releases.push(resolve))
    );
    const running = h.service.run(
      "stop",
      Array.from({ length: 5 }, (_, index) => build(index))
    );
    await vi.waitFor(() => assert.equal(releases.length, 3));
    token.isCancellationRequested = true;
    assert.equal(h.refreshHost.fullEnvironmentRefresh.mock.calls.length, 0);
    releases.forEach((release) => {
      release();
    });
    await running;
    assert.equal(h.dataService.stopBuild.mock.calls.length, 3);
    assert.match(lines.join("\n"), /3 succeeded, 2 unattempted/);
    assert.equal(h.refreshHost.fullEnvironmentRefresh.mock.calls.length, 1);
  });

  it("does not refresh unchanged or ineligible targets and offers result details", async () => {
    const h = harness();
    h.watchStore.isWatched.mockResolvedValue(true);
    information.mockResolvedValue("Show Details");
    await h.service.run("watch", [job("demo"), queue(1)]);
    assert.equal(h.watchStore.addWatch.mock.calls.length, 0);
    assert.equal(h.refreshHost.fullEnvironmentRefresh.mock.calls.length, 0);
    assert.equal(show.mock.calls.length, 1);
    assert.match(lines.join("\n"), /unchanged/);
    await h.service.run("pin", [queue(1)]);
    assert.equal(withProgress.mock.calls.length, 1);
    assert.match(lines.join("\n"), /No eligible items selected/);
    h.service.dispose();
    assert.equal(dispose.mock.calls.length, 1);
  });

  it("stores canonical URLs sequentially and checks all aliases", async () => {
    const h = harness();
    const watched = [job("first", environment, "https://legacy.example/job/first/"), job("second")];
    let finishFirst: (() => void) | undefined;
    h.watchStore.addWatch.mockImplementationOnce(
      async () =>
        new Promise<void>((resolve) => {
          finishFirst = resolve;
        })
    );
    const running = h.service.run("watch", watched);
    await vi.waitFor(() => assert.equal(h.watchStore.addWatch.mock.calls.length, 1));
    assert.equal(h.watchStore.isWatched.mock.calls.length, 2);
    finishFirst?.();
    await running;
    assert.equal(h.watchStore.isWatched.mock.calls.length, 3);
    assert.equal(h.watchStore.addWatch.mock.calls.length, 2);
    assert.deepEqual((h.watchStore.addWatch.mock.calls as unknown[][])[0].slice(0, 2), [
      "workspace",
      {
        environmentId: "one",
        jobUrl: "https://ci.example/job/first/",
        jobName: "first",
        jobKind: "job"
      }
    ]);
    assert.equal(h.refreshHost.fullEnvironmentRefresh.mock.calls.length, 1);
    await h.service.run("pin", [job("third")]);
    assert.equal(h.pinStore.addPin.mock.calls.length, 1);
  });

  it("cancels before a store write when cancellation arrives during its state check", async () => {
    const h = harness();
    let finishCheck: ((present: boolean) => void) | undefined;
    h.pinStore.isPinned.mockImplementationOnce(
      async () =>
        new Promise<boolean>((resolve) => {
          finishCheck = resolve;
        })
    );
    const running = h.service.run("pin", [job("first"), job("second")]);
    await vi.waitFor(() => assert.equal(h.pinStore.isPinned.mock.calls.length, 1));
    token.isCancellationRequested = true;
    finishCheck?.(false);
    await running;
    assert.equal(h.pinStore.addPin.mock.calls.length, 0);
    assert.equal(h.pinStore.isPinned.mock.calls.length, 1);
    assert.equal(h.refreshHost.fullEnvironmentRefresh.mock.calls.length, 0);
    assert.match(lines.join("\n"), /2 unattempted/);
  });

  it.each(["unwatch", "unpin"] as const)("does not refresh missing %s state", async (action) => {
    const h = harness();
    await h.service.run(action, [job("missing")]);
    assert.equal(h.refreshHost.fullEnvironmentRefresh.mock.calls.length, 0);
    assert.match(lines.join("\n"), /1 unchanged/);
  });

  it.each(["unwatch", "unpin"] as const)(
    "settles all %s aliases, preserves partial changes, and continues",
    async (action) => {
      const h = harness();
      const remove = action === "unwatch" ? h.watchStore.removeWatch : h.pinStore.removePin;
      remove.mockImplementation(async (...args: unknown[]) => {
        if (String(args[2]).includes("legacy")) {
          throw new Error("alias denied");
        }
        return true;
      });
      await h.service.run(action, [
        job("first", environment, "https://legacy.example/job/first/"),
        job("second")
      ]);
      assert.equal(remove.mock.calls.length, 3);
      assert.equal(h.refreshHost.fullEnvironmentRefresh.mock.calls.length, 1);
      assert.match(lines.join("\n"), /alias denied/);
      assert.match(lines.join("\n"), /1 failed, 1 succeeded/);
    }
  );

  it("refreshes failed remote mutations even with no successful requests", async () => {
    const h = harness();
    h.dataService.cancelQueueItem.mockRejectedValue(new Error("timed out"));
    await h.service.run("cancel", [queue(1)]);
    assert.equal(h.refreshHost.fullEnvironmentRefresh.mock.calls.length, 1);
    assert.equal(error.mock.calls.length, 1);
    assert.match(lines.join("\n"), /timed out/);
  });

  it.each(["unwatch", "unpin"] as const)(
    "awaits every %s alias before reporting a partial failure",
    async (action) => {
      const h = harness();
      const remove = action === "unwatch" ? h.watchStore.removeWatch : h.pinStore.removePin;
      let resolveRaw: ((removed: boolean) => void) | undefined;
      const rawRemoval = new Promise<boolean>((resolve) => {
        resolveRaw = resolve;
      });
      remove.mockImplementation(async (...args: unknown[]) => {
        if (String(args[2]).includes("legacy")) {
          return rawRemoval;
        }
        throw new Error("canonical alias denied");
      });
      let settled = false;
      const running = h.service
        .run(action, [job("demo", environment, "https://legacy.example/job/demo/")])
        .finally(() => {
          settled = true;
        });
      await vi.waitFor(() => assert.equal(remove.mock.calls.length, 2));
      assert.equal(settled, false);
      assert.equal(information.mock.calls.length, 0);
      assert.equal(error.mock.calls.length, 0);
      assert.equal(h.refreshHost.fullEnvironmentRefresh.mock.calls.length, 0);
      resolveRaw?.(true);
      await running;
      assert.equal(h.refreshHost.fullEnvironmentRefresh.mock.calls.length, 1);
      assert.match(lines.join("\n"), /canonical alias denied/);
      assert.match(lines.join("\n"), /1 failed/);
      assert.equal(information.mock.calls.length, 0);
    }
  );

  it("treats terminate and kill like stop for eligibility", () => {
    const completed = Object.assign(build(2), { isBuilding: false });
    for (const action of ["terminate", "kill"] as const) {
      assert.equal(isBulkActionEligible(action, build(1)), true);
      assert.equal(isBulkActionEligible(action, completed), false);
      assert.equal(isBulkActionEligible(action, job("demo")), false);
    }
  });
});

describe("Build Details stop actions", () => {
  const item = {
    environment,
    buildUrl: `${environment.url}job/demo/1/`,
    buildNumber: 1,
    isBuilding: true,
    label: "demo #1",
    sourceUrlKind: "configured" as const
  };
  it.each(["stop", "terminate", "kill"] as const)(
    "confirms and executes %s for the captured target only",
    async (action) => {
      const h = harness();
      const current = () => true;
      assert.equal(await h.service.runForBuild(action, item, current), true);
      assert.equal(warning.mock.calls.length, 1);
      const options = warning.mock.calls[0][1] as { modal: boolean; detail: string };
      assert.equal(options.modal, true);
      assert.ok(options.detail.includes(item.buildUrl));
      if (action === "kill") assert.match(options.detail, /post and finally blocks will not run/);
      if (action === "stop") {
        expect(h.dataService.stopBuild.mock.calls).toEqual([
          [environment, item.buildUrl, expect.any(Function)]
        ]);
      } else {
        expect(h.dataService.escalateBuildStop.mock.calls).toEqual([
          [
            environment,
            item.buildUrl,
            action === "terminate" ? "term" : "kill",
            expect.any(Function),
            { buildNumber: 1, queueId: undefined }
          ]
        ]);
      }
      assert.deepEqual(
        h.escalation.followUp.mock.calls,
        action === "kill" ? [] : [[action, [item]]]
      );
      assert.deepEqual(h.refreshHost.fullEnvironmentRefresh.mock.calls, [
        [{ environmentId: "one" }]
      ]);
      h.service.dispose();
    }
  );

  it.each([
    { number: 1, queueId: 55, building: true },
    { number: 2, queueId: 54, building: true },
    { number: 1, queueId: 54, building: false }
  ])("checks the confirmed Stop against fresh run state %o", async (state) => {
    const h = harness();
    h.dataService.getBuildStopState.mockResolvedValueOnce(state);
    assert.equal(await h.service.runForBuild("stop", { ...item, queueId: 54 }, () => true), false);
    expect(h.dataService.stopBuild).not.toHaveBeenCalled();
    expect(h.escalation.followUp).not.toHaveBeenCalled();
  });

  it.each(["stop", "terminate"] as const)(
    "pins the queue learned during %s for escalation",
    async (action) => {
      const h = harness();
      h.dataService.getBuildStopState.mockResolvedValueOnce({
        building: true,
        number: 1,
        queueId: 54
      });
      h.dataService.escalateBuildStop.mockResolvedValueOnce({ sent: true, queueId: 54 });
      assert.equal(await h.service.runForBuild(action, item, () => true), true);
      assert.deepEqual(h.escalation.followUp.mock.calls, [[action, [{ ...item, queueId: 54 }]]]);
    }
  );

  it.each(["stop", "terminate"] as const)(
    "retains the panel queue after a queue-less %s response",
    async (action) => {
      const h = harness();
      const active = Object.assign(() => true, { evidence: { buildNumber: 1, queueId: 54 } });
      assert.equal(await h.service.runForBuild(action, item, active), true);
      assert.deepEqual(h.escalation.followUp.mock.calls, [[action, [{ ...item, queueId: 54 }]]]);
    }
  );
  it.each([true, false])(
    "claims escalation before awaiting the post-stop panel refresh (running=%s)",
    async (isBuilding) => {
      const h = harness();
      const active = Object.assign(() => true, {
        evidence: { buildNumber: 1, isBuilding: true, queueId: undefined as number | undefined }
      });
      const refresh = vi.fn(async () => {
        expect(h.escalation.followUp).toHaveBeenCalledOnce();
        active.evidence = { buildNumber: 1, isBuilding, queueId: 54 };
      });
      await h.service.runForBuild("stop", item, active, refresh);
      expect(refresh).toHaveBeenCalledOnce();
      const [, , refreshed] = h.escalation.followUp.mock.calls[0] as unknown[];
      assert.deepEqual(await refreshed, active.evidence);
    }
  );
  it("does not escalate if polling observes completion during Stop", async () => {
    const h = harness();
    const active = Object.assign(() => true, { evidence: { buildNumber: 1, isBuilding: true } });
    h.dataService.stopBuild.mockImplementationOnce(async () => {
      active.evidence.isBuilding = false;
    });
    await h.service.runForBuild("stop", item, active);
    expect(h.escalation.followUp).not.toHaveBeenCalled();
    expect(h.refreshHost.fullEnvironmentRefresh).toHaveBeenCalledOnce();
  });
  it("reports the uncached identity to the panel before sending Stop", async () => {
    const h = harness();
    const state = { building: true, number: 1, queueId: 54 };
    h.dataService.getBuildStopState.mockResolvedValueOnce(state);
    let pinned = false;
    h.dataService.stopBuild.mockImplementationOnce(async () => {
      assert.ok(pinned);
    });
    assert.equal(
      await h.service.runForBuild("stop", item, (observed) => {
        if (observed?.queueId === 54 && observed.number === 1) pinned = true;
        return true;
      }),
      true
    );
    expect(h.dataService.stopBuild).toHaveBeenCalledOnce();
  });
  it("sends Stop to the configured panel route without interpreting it as an internal URL", async () => {
    const h = harness();
    const env = { ...environment, url: "https://public/job/" };
    const buildUrl = `${env.url}custom-runs/job/demo/1/`;
    const target = { ...item, environment: env, buildUrl };
    const current = () => true;
    assert.equal(await h.service.runForBuild("stop", target, current), true);
    expect(h.dataService.stopBuild.mock.calls).toEqual([[env, buildUrl, expect.any(Function)]]);
    assert.deepEqual(h.escalation.followUp.mock.calls, [["stop", [target]]]);
  });

  it.each(["terminate", "kill"] as const)(
    "honors progress cancellation during %s preflight",
    async (action) => {
      const h = harness();
      let sent = false;
      h.dataService.escalateBuildStop.mockImplementationOnce(async (_env, _url, _step, active) => {
        token.isCancellationRequested = true;
        if (!active()) return "cancelled";
        sent = true;
        return { sent: true as const };
      });
      assert.equal(await h.service.runForBuild(action, item, () => true), false);
      assert.equal(sent, false);
      assert.equal(h.escalation.followUp.mock.calls.length, 0);
    }
  );

  it("stops before submission if the build changes during confirmation", async () => {
    const h = harness();
    let current = true;
    warning.mockImplementationOnce(async (_message, _options, choice) => {
      current = false;
      return choice;
    });
    assert.equal(await h.service.runForBuild("stop", item, () => current), false);
    assert.equal(h.dataService.stopBuild.mock.calls.length, 0);
    assert.equal(h.refreshHost.fullEnvironmentRefresh.mock.calls.length, 0);
    assert.equal(h.escalation.followUp.mock.calls.length, 0);
  });

  it("rejects known non-Pipeline escalation, completed builds and mismatched numbers", async () => {
    const h = harness();
    assert.equal(
      await h.service.runForBuild("kill", { ...item, pipeline: false }, () => true),
      false
    );
    assert.equal(
      await h.service.runForBuild("stop", { ...item, isBuilding: false }, () => true),
      false
    );
    assert.equal(
      await h.service.runForBuild("terminate", { ...item, buildNumber: 2 }, () => true),
      false
    );
    assert.equal(warning.mock.calls.length, 0);
  });
});

describe("BulkActionService stop escalation", () => {
  it("terminates Pipeline runs after a modal and starts the next follow-up", async () => {
    const h = harness();
    await h.service.run("terminate", [build(1)]);
    assert.equal(warning.mock.calls.length, 1);
    const [message, options, label] = warning.mock.calls[0];
    assert.match(message, /Terminate Builds: 1 eligible/);
    assert.equal((options as { modal: boolean }).modal, true);
    assert.equal(label, "Terminate Builds");
    expect(h.dataService.escalateBuildStop.mock.calls[0]).toEqual([
      environment,
      "https://ci.example/job/demo/1/",
      "term",
      expect.any(Function),
      { buildNumber: 1, queueId: undefined }
    ]);
    assert.equal(h.dataService.stopBuild.mock.calls.length, 0);
    assert.equal(h.refreshHost.fullEnvironmentRefresh.mock.calls.length, 1);
    assert.equal(h.escalation.followUp.mock.calls.length, 1);
    assert.equal(h.escalation.followUp.mock.calls[0][0], "terminate");
  });

  it("skips the Terminate modal when the follow-up prompt already confirmed it", async () => {
    const h = harness();
    await h.escalationRun("terminate", [build(1)], { confirmed: true });
    assert.equal(warning.mock.calls.length, 0);
    assert.equal(h.dataService.escalateBuildStop.mock.calls.length, 1);
  });

  it("always shows the Kill modal with the hard-kill consequences", async () => {
    const h = harness();
    warning.mockResolvedValueOnce(undefined);
    await h.escalationRun("kill", [build(1)], { confirmed: true });
    assert.equal(warning.mock.calls.length, 1);
    const [, options, label] = warning.mock.calls[0];
    assert.equal(label, "Kill Builds");
    assert.match((options as { detail: string }).detail, /post and finally blocks will not run/);
    assert.match((options as { detail: string }).detail, /locks, or workspaces/);
    assert.equal(h.dataService.escalateBuildStop.mock.calls.length, 0);

    await h.service.run("kill", [build(1)]);
    assert.deepEqual(h.dataService.escalateBuildStop.mock.calls[0]?.[2], "kill");
    assert.equal(h.escalation.followUp.mock.calls.length, 0);
  });

  it("reports unsupported and finished builds without following up", async () => {
    const h = harness();
    h.dataService.escalateBuildStop.mockResolvedValueOnce("unsupported");
    await h.service.run("terminate", [build(1)]);
    h.dataService.escalateBuildStop.mockResolvedValueOnce("unsupported");
    await h.service.run("kill", [build(2)]);
    h.dataService.escalateBuildStop.mockResolvedValueOnce("not-running");
    await h.service.run("terminate", [build(3)]);
    assert.match(lines.join("\n"), /Terminate builds: 1 unsupported/);
    assert.match(lines.join("\n"), /Kill builds: 1 unsupported/);
    assert.match(lines.join("\n"), /Terminate builds: 1 unchanged/);
    assert.equal(h.escalation.followUp.mock.calls.length, 0);
    assert.equal(error.mock.calls.length, 0);
  });

  it("follows up only on builds whose Stop request succeeded", async () => {
    const h = harness();
    h.dataService.stopBuild.mockImplementation(async (...args: unknown[]) => {
      if (String(args[1]).endsWith("/2/")) {
        throw new Error("permission denied");
      }
    });
    await h.service.run("stop", [build(1), build(2), job("demo")]);
    assert.equal(h.escalation.followUp.mock.calls.length, 1);
    const [stage, items] = h.escalation.followUp.mock.calls[0];
    assert.equal(stage, "stop");
    assert.deepEqual(
      items.map((item) => (item as { buildNumber: number }).buildNumber),
      [1]
    );
  });

  it("does not follow up when nothing was stopped and disposes the follow-up", async () => {
    const h = harness();
    h.dataService.stopBuild.mockRejectedValue(new Error("timed out"));
    await h.service.run("stop", [build(1)]);
    await h.service.run("cancel", [queue(1)]);
    assert.equal(h.escalation.followUp.mock.calls.length, 0);
    h.service.dispose();
    assert.equal(h.escalation.dispose.mock.calls.length, 1);
  });
});

describe("palette bulk target revalidation", () => {
  it("does not write obsolete URLs after an asynchronous presence check", async () => {
    let current = true;
    const h = harness(() => current);
    h.pinStore.isPinned.mockImplementationOnce(async () => {
      current = false;
      return false;
    });
    await h.service.run("pin", [job("demo")]);
    await h.service.run("unwatch", [job("demo")]);
    expect(h.pinStore.addPin).not.toHaveBeenCalled();
    expect(h.watchStore.removeWatch).not.toHaveBeenCalled();
  });
  it("preserves cancellation through the queue service adapter", async () => {
    const { JenkinsQueueAndJobManagementOperations } = await import(
      "../src/jenkins/data/JenkinsQueueAndJobManagementOperations"
    );
    const { CancellationError } = await import("../src/jenkins/errors");
    const client = {
      cancelQueueItem: vi.fn(async (_id: number, guard: () => boolean) => {
        token.isCancellationRequested = true;
        if (!guard()) throw new CancellationError();
      })
    };
    const operations = new JenkinsQueueAndJobManagementOperations({
      getClient: async () => client
    } as never);
    const h = harness();
    h.dataService.cancelQueueItem.mockImplementation(
      operations.cancelQueueItem.bind(operations) as never
    );
    await h.service.run("cancel", [queue(4)]);
    expect(client.cancelQueueItem).toHaveBeenCalledOnce();
    expect(h.refreshHost.fullEnvironmentRefresh).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });
  it("also checks explicit tree and inline work before stopping or cancelling", async () => {
    const h = harness();
    h.dataService.getBuildStopState.mockResolvedValueOnce({
      number: 7,
      queueId: 12,
      building: true
    });
    await h.service.run("stop", [Object.assign(build(7), { queueId: 10 })]);
    expect(h.dataService.getBuildStopState).toHaveBeenCalledOnce();
    expect(h.dataService.stopBuild).not.toHaveBeenCalled();
    h.dataService.getQueueItem.mockResolvedValueOnce({ id: 9 });
    await h.service.run("cancel", [queue(7)]);
    expect(h.dataService.getQueueItem).toHaveBeenCalledOnce();
    expect(h.dataService.cancelQueueItem).not.toHaveBeenCalled();
  });
  const selected = {
    picked: "queue" as const,
    item: {
      environment,
      queueId: 7,
      inQueueSince: 8,
      taskUrl: `${environment.url}job/demo/`,
      label: "demo"
    }
  };
  const queued = { id: 7, inQueueSince: 8, task: { url: selected.item.taskUrl } };
  it.each([
    { id: 8 },
    { cancelled: true },
    { executable: { number: 2 } },
    { inQueueSince: 98 },
    { task: { url: "https://different.example/job/demo/" } }
  ])("rejects a changed queue item %o", async (change) => {
    const h = harness();
    h.dataService.getQueueItem.mockResolvedValue({ ...queued, ...change });
    await h.service.run("cancel", [selected]);
    expect(h.dataService.getQueueItem).toHaveBeenCalledWith(environment, 7);
    expect(h.dataService.cancelQueueItem).not.toHaveBeenCalled();
    expect(lines.join("\n")).toContain("no longer queued");
  });
  it("confirms and checks the exact queue entry before cancelling", async () => {
    const h = harness();
    h.dataService.getQueueItem.mockResolvedValue(queued);
    await h.service.run("cancel", [selected, selected]);
    expect(h.dataService.cancelQueueItem).toHaveBeenCalledExactlyOnceWith(
      environment,
      7,
      expect.any(Function)
    );
    expect(warning.mock.invocationCallOrder[0]).toBeLessThan(
      h.dataService.getQueueItem.mock.invocationCallOrder[0]
    );
  });
  it.each([
    { number: 9, queueId: 7, building: false },
    { number: 9, queueId: 10, building: true }
  ])("rejects a completed or replaced palette stop %o", async (status) => {
    const h = harness();
    h.dataService.getBuildStopState.mockResolvedValue(status);
    await h.service.run("stop", [
      {
        picked: "build",
        item: {
          environment,
          buildNumber: 9,
          buildUrl: `${environment.url}job/demo/9/`,
          label: "demo #9",
          isBuilding: true,
          queueId: 7
        }
      }
    ]);
    expect(h.dataService.getBuildStopState).toHaveBeenCalledWith(
      environment,
      `${environment.url}job/demo/9/`
    );
    expect(h.dataService.stopBuild).not.toHaveBeenCalled();
    expect(h.escalation.followUp).not.toHaveBeenCalled();
  });
});
