import { beforeEach, describe, it, expect, vi } from "vitest";
import type { Choice } from "../src/ui/PickerFlow";
import type { JenkinsEnvironmentRef } from "../src/jenkins/JenkinsEnvironmentRef";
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
