import { beforeEach, describe, it, expect, vi } from "vitest";
import type { Choice } from "../src/ui/PickerFlow";
import type { JenkinsEnvironmentRef } from "../src/jenkins/JenkinsEnvironmentRef";
import type { JenkinsBuild } from "../src/jenkins/types";
import type { JenkinsDataService } from "../src/jenkins/JenkinsDataService";
import { HistoryService } from "../src/history/HistoryService";
import { formatWorkbenchDeepLink } from "../src/extension/WorkbenchDeepLinks";
import * as stub from "./helpers/vscodeStub";

const back = {};
class Input {
  items: Choice<unknown>[] = [];
  selectedItems: Choice<unknown>[] = [];
  activeItems: Choice<unknown>[] = [];
  value = "";
  busy = false;
  buttons: unknown[] = [];
  validationMessage?: string;
  readonly accept = new stub.EventEmitter<void>();
  readonly hidden = new stub.EventEmitter<void>();
  readonly button = new stub.EventEmitter<unknown>();
  readonly onDidTriggerButton = this.button.event;
  readonly onDidHide = this.hidden.event;
  readonly onDidAccept = this.accept.event;
  readonly onDidChangeValue = new stub.EventEmitter<string>().event;
  readonly show = vi.fn();
  readonly hide = vi.fn(() => this.hidden.fire());
  readonly dispose = vi.fn();
  choose(...indices: number[]) {
    this.selectedItems = indices.map((index) => this.items[index]);
    this.activeItems = this.selectedItems.slice(-1);
    this.accept.fire();
  }
}
const inputs: Input[] = [];
function make() {
  const input = new Input();
  inputs.push(input);
  return input;
}
const info = vi.fn(async (_message: string, ..._actions: string[]) => undefined);
const error = vi.fn();
vi.doMock("vscode", () => ({
  ...stub,
  env: { uriScheme: "vscode" },
  CancellationError: class extends Error {},
  CancellationTokenSource: class {
    readonly token = { isCancellationRequested: false };
    cancel() {
      this.token.isCancellationRequested = true;
    }
    dispose() {}
  },
  QuickInputButtons: { Back: back },
  QuickPickItemKind: { Separator: -1 },
  Disposable: {
    from: (...items: { dispose(): void }[]) => ({
      dispose: () => {
        for (const item of items) item.dispose();
      }
    })
  },
  window: {
    createQuickPick: make,
    createInputBox: make,
    showInformationMessage: info,
    showErrorMessage: error
  },
  workspace: { getConfiguration: () => ({ get: () => undefined }) }
}));
const { PickerFlow } = await import("../src/ui/PickerFlow");
const { JenkinsRequestError } = await import("../src/jenkins/errors");
const { PaletteTargets } = await import("../src/commands/palette/PaletteTargets");
const { pickBuild } = await import("../src/commands/palette/BuildPicker");
const { buildTarget } = await import("../src/commands/palette/BuildReferences");
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
beforeEach(() => {
  inputs.length = 0;
  vi.clearAllMocks();
});
const rows = () => ["one", "two", "three"].map((value) => ({ label: value, value, id: value }));
describe("native selection flow", () => {
  it("restores checked jobs, active row and filter on Back, validating before acceptance", async () => {
    const flow = new PickerFlow("Jenkins");
    const load = vi.fn(async () => rows());
    const result = flow.run(async (flow) => {
      const env = await flow.pick("env", "Select", load);
      const jobs = await flow.many("jobs", "Select", async (_signal, publish) => {
        publish(rows().slice(0, 1));
        return rows();
      });
      const number = await flow.input("number", "Select", (v) =>
        /^\d+$/.test(v) ? undefined : "Number required"
      );
      return { env, jobs, number };
    });
    await tick();
    inputs[0].choose(0);
    await tick();
    inputs[1].value = "t";
    inputs[1].choose(1, 2);
    await tick();
    expect(inputs[2].buttons).toEqual([back]);
    inputs[2].button.fire(back);
    await tick();
    expect(load).toHaveBeenCalledTimes(1);
    expect(inputs[3].value).toBe("t");
    expect(inputs[3].selectedItems).toEqual(rows().slice(1));
    expect(inputs[3].activeItems).toEqual(rows().slice(2));
    inputs[3].choose(1);
    await tick();
    inputs[4].accept.fire();
    expect(inputs[4].validationMessage).toBe("Number required");
    inputs[4].value = "847";
    inputs[4].accept.fire();
    expect(await result).toEqual({ env: "one", jobs: ["two"], number: "847" });
    for (const input of inputs) expect(input.dispose).toHaveBeenCalledTimes(1);
  });
  it("distinguishes failed and empty loads and retries without accepting the only result", async () => {
    const load = vi
      .fn()
      .mockRejectedValueOnce(new JenkinsRequestError("private", 403))
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(rows().slice(0, 1));
    const result = new PickerFlow("Jenkins").run((f) =>
      f.pick("item", "Select", load, "Nothing here")
    );
    await tick();
    expect(inputs[0].items[0].detail).toMatch(/permission/);
    inputs[0].choose(0);
    await tick();
    expect(inputs[1].items[0].detail).toBe("Nothing here");
    inputs[1].choose(0);
    await tick();
    expect(inputs[2].busy).toBe(false);
    inputs[2].hidden.fire();
    expect(await result).toBeUndefined();
  });
  it("cancels superseded loads without publishing late results or closing the newer picker", async () => {
    const palette = new PaletteTargets({} as ConstructorParameters<typeof PaletteTargets>[0]);
    let finish!: () => void;
    let signal!: AbortSignal;
    const first = palette.run("first", (f) =>
      f.pick<string>("item", "Select", async (s, publish) => {
        signal = s;
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
        publish(rows());
        return rows();
      })
    );
    await tick();
    expect(inputs[0].busy).toBe(true);
    const next = palette.run("next", (f) => f.pick("item", "Select", async () => rows()));
    expect(await first).toBeUndefined();
    expect(signal.aborted).toBe(true);
    finish();
    await tick();
    expect(inputs[0].items).toEqual([]);
    expect(inputs[1].dispose).not.toHaveBeenCalled();
    inputs[1].choose(2);
    expect(await next).toBe("three");
    expect(error).not.toHaveBeenCalled();
  });
});
function setup() {
  const environments = ["workspace", "global", "global"].map((scope, index) => ({
    scope,
    id: String(index),
    name: "East",
    url: `https://ci${index}.test/`
  }));
  const url = (base: string) => `${base}job/team/job/topic%252Fauth/`;
  const current = vi.fn(() => true);
  const iterate = vi.fn(async function* (env: JenkinsEnvironmentRef) {
    const job = {
      name: "topic%2Fauth",
      fullName: "team/topic%2Fauth",
      path: [{ name: "team" }, { name: "topic%2Fauth" }],
      kind: "pipeline",
      url: url(env.url)
    };
    yield [job, job];
  });
  const environment = { ...environments[0], environmentId: "0" };
  const pinned = {
    scope: "global",
    environmentId: "1",
    jobUrl: url(`${environments[1].url}view/all/`)
  };
  const palette = new PaletteTargets({
    tree: { visible: false, selection: [] },
    branch: {
      getCachedState: () => ({ kind: "matched", environment, jobUrl: url(environment.url) })
    },
    store: {
      listEnvironmentsWithScope: async () => environments,
      isCurrentController: current,
      getSignInRequirement: async (_scope: string, id: string) =>
        id === "2" ? "credentials" : "none"
    },
    pins: { listPinnedJobs: async () => [pinned] },
    watches: { listWatchedJobs: async () => [pinned] },
    data: { iterateJobsForEnvironment: iterate }
  } as unknown as ConstructorParameters<typeof PaletteTargets>[0]);
  return { palette, current, iterate, environments, url };
}
describe("palette environment resolution", () => {
  it("omits signed-out controllers and rechecks the selection before use", async () => {
    const { palette, current } = setup();
    const result = palette.run("Open", (flow) => palette.environment(flow));
    await tick();
    expect(inputs[0].items.map((item) => item.description)).toEqual(["workspace", "global"]);
    current.mockReturnValue(false);
    inputs[0].choose(0);
    expect(await result).toBeUndefined();
    expect(error).toHaveBeenCalledWith(expect.stringMatching(/environment changed/));
  });
});

describe("palette job resolution", () => {
  it("keeps hints scoped when controllers share an ID", async () => {
    const { palette, environments } = setup();
    environments[0].id = "1";
    environments.reverse();
    const result = palette.run("Open", (flow) => palette.job(flow));
    await tick();
    const items = inputs[0].items;
    const hinted = items.filter((item) => item.description?.includes("Pinned • Watched"));
    expect(hinted).toHaveLength(1);
    inputs[0].choose(items.indexOf(hinted[0]));
    expect((await result)?.environment.scope).toBe("global");
  });
  it("ranks a selected build and job above the current branch and pinned hints", async () => {
    const { palette, environments, url } = setup();
    const { JobTreeItem, BuildTreeItem } = await import("../src/tree/TreeItems");
    const [workspace, global] = environments.map((env) => ({ ...env, environmentId: env.id }));
    palette.selection = () => [
      Object.assign(Object.create(BuildTreeItem.prototype), {
        environment: workspace,
        buildUrl: `${url(workspace.url)}7/`,
        buildNumber: 7
      }),
      Object.assign(Object.create(JobTreeItem.prototype), {
        environment: global,
        jobUrl: url(global.url)
      })
    ];
    const result = palette.run("Trigger", (flow) => palette.job(flow));
    await tick();
    const items = inputs[0].items;
    expect(items.map((item) => item.label)).toEqual(["Suggested", "topic/auth", "topic/auth"]);
    const build = items.findIndex((item) => item.description?.includes("Selected build"));
    expect(build).toBeGreaterThan(0);
    expect(items.some((item) => item.description?.includes("Selected • Pinned • Watched"))).toBe(
      true
    );
    inputs[0].choose(build);
    expect((await result)?.environment.environmentId).toBe("0");
  });
  it("keeps stored view URLs for idempotent pin additions and distinguishes same-scope names", async () => {
    const { palette, environments } = setup();
    environments[0].scope = "global";
    const { pickBulk } = await import("../src/commands/palette/ActiveBulk");
    const result = pickBulk(palette, "pin");
    await tick();
    expect(inputs[0].items.map((i) => i.detail).join()).toContain("East • global • ci0.test");
    const index = inputs[0].items.findIndex((i) => i.detail?.includes("East • global • ci1.test"));
    expect(index).toBeGreaterThan(-1);
    inputs[0].choose(index);
    expect(await result).toMatchObject([
      {
        picked: "job",
        item: { aliases: expect.arrayContaining([expect.stringContaining("/view/all/")]) }
      }
    ]);
  });
  it("does not label a different repository's cached branch for a file-specific suggestion", async () => {
    const { palette } = setup();
    const result = palette.run("Replay", (flow) =>
      palette.job(flow, { suggestion: Promise.resolve(undefined) })
    );
    await tick();
    expect(inputs[0].items.some((i) => i.description?.includes("Current branch"))).toBe(false);
    inputs[0].hidden.fire();
    expect(await result).toBeUndefined();
  });
  it("requires explicit acceptance even for one repository in a linking flow", async () => {
    const { pickRepository } = await import("../src/commands/currentBranch/CurrentBranchPrompts");
    const flow = new PickerFlow("Link");
    const result = flow.run((f) =>
      pickRepository(
        { listRepositories: () => [{ repositoryLabel: "repo", repositoryPath: "/repo" }] } as never,
        "Choose repository",
        f
      )
    );
    await tick();
    expect(inputs[0].items[0].label).toEqual("repo");
    inputs[0].hidden.fire();
    expect(await result).toBeUndefined();
  });
  it("deduplicates scoped jobs and ranks the linked branch before pins, excluding signed-out environments", async () => {
    const { palette, iterate } = setup();
    const result = palette.run("Trigger", (flow) => palette.job(flow));
    await tick();
    expect(iterate).toHaveBeenCalledTimes(2);
    expect(info).toHaveBeenCalledWith(expect.stringMatching(/Sign in/), "Sign In");
    const items = inputs[0].items;
    expect(items.map((item) => item.label)).toEqual([
      "Suggested",
      "topic/auth",
      "Pinned",
      "topic/auth"
    ]);
    expect(items[1].detail).toContain("team / topic/auth • East • workspace");
    expect(items[1].description).toContain("Current branch");
    expect(items[3].description).toContain("Pinned • Watched");
    inputs[0].choose(3);
    expect((await result)?.environment.environmentId).toBe("1");
  });
  it("rejects a controller replaced while selecting a job", async () => {
    const { palette, current } = setup();
    const result = palette.run("Trigger", (flow) => palette.job(flow));
    await tick();
    current.mockReturnValue(false);
    inputs[0].choose(1);
    expect(await result).toBeUndefined();
    expect(error).toHaveBeenCalledWith(expect.stringMatching(/no longer accessible/));
  });
  it("offers Add Environment without starting discovery when unconfigured", async () => {
    const { palette, iterate, environments } = setup();
    environments.length = 0;
    expect(await palette.run("Trigger", (flow) => palette.job(flow))).toBeUndefined();
    expect(info).toHaveBeenCalledWith(
      expect.stringMatching(/No Jenkins environments/),
      "Add Environment"
    );
    expect(iterate).not.toHaveBeenCalled();
  });
});

describe("interactive comparison selection", () => {
  const environment: JenkinsEnvironmentRef = {
    environmentId: "ci",
    url: "https://ci.test/jenkins/",
    scope: "workspace"
  };
  const jobUrl = `${environment.url}job/team/job/payments/job/topic%252Fone/`;
  const job = { environment, jobUrl, label: "payments / topic/one" };
  const run = (number: number, extra?: Partial<JenkinsBuild>): JenkinsBuild => ({
    number,
    url: `${jobUrl}${number}/`,
    result: "SUCCESS",
    building: false,
    queueId: number + 42,
    ...extra
  });
  const baseline = { comparison: true, running: false, baselineFor: buildTarget(job, run(125)) };
  function fixture() {
    const getBuildsForJob = vi.fn<JenkinsDataService["getBuildsForJob"]>(async () => []);
    const getBuildDetails = vi.fn(async (_env: JenkinsEnvironmentRef, url: string) =>
      run(Number(url.split("/").at(-2)))
    );
    const getBuildPermalink = vi.fn(async () => run(120));
    const data = {
      getBuildsForJob,
      getBuildDetails,
      getBuildPermalink
    } as unknown as JenkinsDataService;
    const history = new HistoryService(data);
    const resolveComparison = vi.fn(async (url: URL) => {
      if (!url.href.startsWith(environment.url)) throw new Error("Another environment.");
      return { environmentUrl: environment.url, environment };
    });
    const palette = new PaletteTargets({
      history,
      data,
      urls: { resolveComparison },
      store: { isCurrentController: () => true },
      tree: { visible: false }
    } as unknown as ConstructorParameters<typeof PaletteTargets>[0]);
    const start = (signal?: AbortSignal) =>
      palette.run("Compare", (flow) => pickBuild(palette, flow, baseline, job), signal);
    return {
      palette,
      start,
      getBuildsForJob,
      getBuildDetails,
      getBuildPermalink,
      resolveComparison
    };
  }
  function choose(index: number, label: RegExp) {
    const row = inputs[index].items.findIndex((item) => label.test(item.label));
    expect(row).toBeGreaterThanOrEqual(0);
    inputs[index].choose(row);
  }
  async function enter(index: number, value: string) {
    inputs[index].value = value;
    inputs[index].accept.fire();
    await tick();
  }

  it.each([false, true])(
    "focuses the first suggestion unless the user moved to a manual option (%s)",
    async (moved) => {
      const { start, getBuildsForJob } = fixture();
      let finish!: (builds: JenkinsBuild[]) => void;
      getBuildsForJob.mockImplementationOnce(
        async () =>
          new Promise((resolve) => {
            finish = resolve;
          })
      );
      const result = start();
      await tick();
      const picker = inputs[0];
      expect(picker.activeItems[0].label).toMatch(/Enter Build Number/);
      if (moved) {
        picker.value = "12";
        picker.activeItems = [picker.items[1]];
      }
      finish(Array.from({ length: 100 }, (_, i) => run(124 - i)));
      await tick();
      expect(picker.activeItems[0].label).toMatch(moved ? /Paste Build URL/ : /#124$/);
      expect(picker.value).toBe(moved ? "12" : "");
      picker.hidden.fire();
      expect(await result).toBeUndefined();
    }
  );

  it("returns to a deliberately selected number option on Back", async () => {
    const { start, getBuildsForJob } = fixture();
    getBuildsForJob.mockResolvedValue([run(124)]);
    const result = start();
    await tick();
    choose(0, /Enter Build Number/);
    await tick();
    inputs[1].button.fire(back);
    await tick();
    expect(inputs[2].activeItems[0].label).toContain("Enter Build Number");
    expect(getBuildsForJob).toHaveBeenCalledOnce();
    inputs[2].hidden.fire();
    expect(await result).toBeUndefined();
  });

  it("merges suggested reasons and keeps search and cached summaries on pagination and Back", async () => {
    const { start, getBuildsForJob, getBuildDetails } = fixture();
    getBuildsForJob
      .mockResolvedValueOnce(
        Array.from({ length: 100 }, (_, i) =>
          run(125 - i, {
            result: i === 0 ? "SUCCESS" : i === 1 ? "FAILURE" : "UNSTABLE",
            displayName: "Release A"
          })
        )
      )
      .mockResolvedValueOnce([run(26, { result: "UNSTABLE" }), run(18)]);
    const result = start();
    await tick();
    expect(inputs[0].items[0].label).toBe("Suggested Baselines");
    expect(inputs[0].items[1].detail).toContain("Previous completed · Last failed");
    expect(inputs[0].items[1].description).toContain("Release A");
    expect(inputs[0].items.filter((row) => row.id === "124")).toHaveLength(1);
    inputs[0].value = "Release";
    choose(0, /Load More/);
    await tick();
    expect(inputs[1].value).toBe("Release");
    expect(inputs[1].items.filter((row) => row.id === "26")).toHaveLength(1);
    expect(inputs[1].items.find((row) => row.id === "18")?.detail).toContain(
      "Last successful (stable)"
    );
    choose(1, /Paste Build/);
    await tick();
    inputs[2].button.fire(back);
    await tick();
    expect(inputs[3].value).toBe("Release");
    expect(inputs[3].activeItems[0].label).toContain("Paste Build");
    choose(3, /#18$/);
    expect(await result).toMatchObject({ buildNumber: 18 });
    expect(getBuildsForJob.mock.calls.map((args) => args[3]?.offset)).toEqual([0, 100]);
    expect(getBuildDetails).not.toHaveBeenCalled();
  });

  it("lets a failed lookup be corrected without leaving the baseline input", async () => {
    const { start, getBuildsForJob, getBuildDetails } = fixture();
    getBuildsForJob.mockRejectedValue(new Error("Missing allBuilds"));
    getBuildDetails
      .mockRejectedValueOnce(new JenkinsRequestError("deleted", 404))
      .mockResolvedValueOnce(run(118, { building: true }))
      .mockResolvedValueOnce(run(117, { url: run(116).url }));
    const result = start();
    await tick();
    expect(inputs[0].items.at(-1)?.detail).toContain("Missing allBuilds");
    choose(0, /Enter Build Number/);
    await tick();
    for (const [value, reason] of [
      ["0", /positive/],
      ["#bad", /positive/],
      ["#125", /same build/],
      ["126", /earlier/],
      ["121", /missing/],
      ["118", /running/],
      ["117", /identity/]
    ] as const) {
      await enter(1, value);
      expect(inputs[1].validationMessage).toMatch(reason);
      expect(inputs[1].busy).toBe(false);
    }
    await enter(1, "#120");
    expect(await result).toMatchObject({ buildNumber: 120, queueId: 162 });
    expect(getBuildsForJob).toHaveBeenCalledOnce();
    expect(getBuildDetails.mock.calls.map((args) => args[1])).toEqual(
      [121, 118, 117, 120].map((n) => run(n).url)
    );
  });

  it("drops contradicted summaries when a repeated number was restarted on a later page", async () => {
    const { start, getBuildsForJob } = fixture();
    getBuildsForJob
      .mockResolvedValueOnce(Array.from({ length: 100 }, (_, index) => run(124 - index)))
      .mockResolvedValueOnce([run(25, { building: true, result: undefined })])
      .mockResolvedValueOnce([run(24)]);
    const result = start();
    await tick();
    choose(0, /Load More/);
    await tick();
    expect(inputs[1].items.some((row) => row.id === "25")).toBe(false);
    expect(inputs[1].items.some((row) => row.label.includes("Enter Build Number"))).toBe(true);
    expect(inputs[1].items.at(-1)?.detail).toContain("changed");
    inputs[1].button.fire(back);
    await tick();
    expect(inputs[2].items.some((row) => row.id === "25")).toBe(false);
    choose(2, /#24$/);
    expect(await result).toMatchObject({ buildNumber: 24 });
    expect(getBuildsForJob).toHaveBeenCalledTimes(3);
  });

  it.each([
    run(120).url,
    `${run(120).url}console?tab=1#section`,
    `${environment.url}view/all/job/team/job/payments/job/topic%252Fone/120/`,
    `${environment.url}blue/organizations/jenkins/team%2Fpayments/detail/topic%252Fone/120/pipeline`,
    formatWorkbenchDeepLink("cursor", "build", run(120).url) as string
  ])("pins a recognized URL to the selected controller and job (%s)", async (url) => {
    const { start, getBuildDetails } = fixture();
    const result = start();
    await tick();
    choose(0, /Paste Build URL/);
    await tick();
    await enter(1, url);
    expect(inputs[1].validationMessage).toBeUndefined();
    expect(await result).toMatchObject({ buildNumber: 120, buildUrl: run(120).url });
    expect(getBuildDetails).toHaveBeenCalledExactlyOnceWith(environment, run(120).url, {
      statusOnly: true,
      bypassCache: true
    });
  });

  it("rejects incompatible references before touching Jenkins and catches changed permalinks", async () => {
    const { start, getBuildDetails, getBuildPermalink } = fixture();
    const result = start();
    await tick();
    choose(0, /Paste Build URL/);
    await tick();
    for (const input of [
      "file:///tmp/demo",
      formatWorkbenchDeepLink("javascript", "build", run(120).url) as string,
      "https://other.test/job/wrong/120/",
      `${environment.url}job/wrong/120/`,
      jobUrl,
      run(125).url,
      run(128).url
    ]) {
      await enter(1, input);
      expect(inputs[1].validationMessage).toBeTruthy();
    }
    expect(getBuildDetails).not.toHaveBeenCalled();
    expect(getBuildPermalink).not.toHaveBeenCalled();
    getBuildDetails.mockResolvedValueOnce(run(120, { queueId: 999 }));
    await enter(1, `${jobUrl}lastSuccessfulBuild/`);
    expect(inputs[1].validationMessage).toMatch(/changed/);
    inputs[1].hidden.fire();
    expect(await result).toBeUndefined();
  });

  it("ends the selection when history contradicts the accepted target", async () => {
    const { start, getBuildsForJob } = fixture();
    getBuildsForJob.mockResolvedValue([run(125, { queueId: 999 }), run(118)]);
    expect(await start()).toBeUndefined();
    expect(error).toHaveBeenCalledWith(expect.stringMatching(/Reopen the build/));
    expect(inputs).toHaveLength(1);
    expect(inputs[0].items.some((item) => item.label.includes("Refresh"))).toBe(false);
  });

  it("does not return a contradicted target after correcting a pasted permalink", async () => {
    const { BuildComparisonSelection } = await import(
      "../src/commands/build/BuildComparisonWorkflow"
    );
    const { comparisonPair } = await import("../src/commands/build/BuildComparisonPair");
    const { palette, getBuildPermalink } = fixture();
    const pair = comparisonPair(buildTarget(job, run(120)), buildTarget(job, run(125)));
    const selection = new BuildComparisonSelection(palette);
    getBuildPermalink.mockResolvedValue(run(125, { queueId: 999 }));
    const result = selection.change(pair, "baseline", new AbortController().signal);
    await tick();
    choose(0, /Paste Build URL/);
    await tick();
    await enter(1, `${jobUrl}lastBuild/`);
    expect(inputs[1].validationMessage).toMatch(/changed/);
    await enter(1, run(118).url);
    expect(await result).toBeUndefined();
    expect(error).toHaveBeenCalledWith(expect.stringMatching(/changed/));
  });

  it("reuses the concrete numbered target when Back revisits a moving permalink", async () => {
    const { palette, getBuildPermalink, getBuildDetails } = fixture();
    getBuildPermalink.mockResolvedValueOnce(run(120)).mockResolvedValue(run(111));
    const result = palette.run("Compare", async (flow) => {
      const target = await pickBuild(palette, flow, { comparison: true, running: false }, job);
      const earlier = await pickBuild(palette, flow, { ...baseline, baselineFor: target }, job);
      return { target, earlier };
    });
    await tick();
    choose(0, /Paste Build URL/);
    await tick();
    await enter(1, `${jobUrl}lastStableBuild/`);
    inputs[2].button.fire(back);
    await tick();
    expect(inputs[3].value).toBe(`${jobUrl}lastStableBuild/`);
    inputs[3].accept.fire();
    await tick();
    choose(4, /Enter Build Number/);
    await tick();
    await enter(5, "15");
    expect(await result).toMatchObject({
      target: { buildNumber: 120 },
      earlier: { buildNumber: 15 }
    });
    expect(getBuildPermalink).toHaveBeenCalledOnce();
    expect(getBuildDetails).toHaveBeenCalledTimes(2);
  });

  it("keeps manual entry usable during discovery and cancels stale reads", async () => {
    const { start, getBuildsForJob, getBuildDetails } = fixture();
    const abort = new AbortController();
    let signal: AbortSignal | undefined;
    getBuildsForJob.mockImplementation(async (_env, _job, _limit, options) => {
      signal = options?.signal;
      return new Promise((resolve) => signal?.addEventListener("abort", () => resolve([run(119)])));
    });
    let finish!: (build: JenkinsBuild) => void;
    getBuildDetails.mockImplementation(
      async () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    const result = start(abort.signal);
    await tick();
    expect(inputs[0].busy).toBe(true);
    choose(0, /Enter Build Number/);
    await tick();
    expect(signal?.aborted).toBe(true);
    await enter(1, "120");
    expect(inputs[1].busy).toBe(true);
    inputs[1].accept.fire();
    abort.abort();
    expect(await result).toBeUndefined();
    finish(run(120));
    await tick();
    expect(getBuildDetails).toHaveBeenCalledOnce();
    expect(error).not.toHaveBeenCalled();
  });
});
