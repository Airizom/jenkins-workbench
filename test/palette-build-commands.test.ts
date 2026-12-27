import type * as vscode from "vscode";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PaletteTargets } from "../src/commands/palette/PaletteTargets";
import { HistoryService } from "../src/history/HistoryService";
import { browserSignInAllowed } from "../src/jenkins/client/JenkinsAuthenticationScope";
import type { JenkinsDataService, JobSearchEntry } from "../src/jenkins/JenkinsDataService";
import type { JenkinsEnvironmentRef } from "../src/jenkins/JenkinsEnvironmentRef";
import type { JenkinsBuild } from "../src/jenkins/types";
import type { Choice, PickerFlow } from "../src/ui/PickerFlow";
import * as shim from "./helpers/vscodeStub";

const handlers = new Map<string, (item?: unknown) => Promise<void>>();
const showErrorMessage = vi.fn();
const writeText = vi.fn();
const openExternal = vi.fn();
const promptForBuildParameters = vi.fn();
const promptRebuildParameterChanges = vi.fn();
const showInputBox = vi.fn();

vi.doMock("vscode", () => ({
  ...shim,
  QuickPickItemKind: { Separator: -1 },
  env: { openExternal, clipboard: { writeText, readText: async () => "" }, uriScheme: "vscode" },
  window: {
    showInformationMessage: vi.fn(),
    showErrorMessage,
    setStatusBarMessage: vi.fn(),
    showInputBox
  },
  commands: {
    registerCommand: (id: string, handler: (item?: unknown) => Promise<void>) => {
      handlers.set(id, handler);
      return { dispose: () => handlers.delete(id) };
    }
  }
}));
vi.doMock("../src/ui/BuildParameterPrompts", () => ({ promptForBuildParameters }));
vi.doMock("../src/ui/buildParameterPrompts/RebuildParameterEditor", () => ({
  promptRebuildParameterChanges
}));

const { registerBuildCommands } = await import("../src/commands/BuildCommands");
const { registerBuildLinkCommands } = await import("../src/commands/BuildLinkCommands");
const { pickBuild, pickBuildJob } = await import("../src/commands/palette/BuildPicker");
const { buildTarget } = await import("../src/commands/palette/BuildReferences");
const { BuildComparisonWorkflow, BuildComparisonSelection } = await import(
  "../src/commands/build/BuildComparisonWorkflow"
);
const { comparisonPair } = await import("../src/commands/build/BuildComparisonPair");

const environment: JenkinsEnvironmentRef = {
  scope: "workspace",
  environmentId: "ci",
  name: "CI",
  url: "https://ci.example/mount/"
};
const jobUrl = `${environment.url}job/folder/job/topic%252Fone/`;
const job = { environment, jobUrl, label: "folder / topic/one" };
const entry: JobSearchEntry = {
  name: "topic%2Fone",
  fullName: "folder / topic%2Fone",
  url: jobUrl,
  path: [],
  kind: "pipeline",
  color: "blue"
};
const run = (number: number, changes: Partial<JenkinsBuild> = {}): JenkinsBuild => ({
  number,
  url: `${jobUrl}${number}/`,
  building: false,
  queueId: number + 2000,
  result: "SUCCESS",
  keepLog: false,
  ...changes
});
const invoke = async (id: string, item?: unknown) => {
  const action = handlers.get(`jenkinsWorkbench.${id}`);
  expect(action).toBeDefined();
  await action?.(item);
};

function setup(...steps: RegExp[]) {
  const rows: Choice<unknown>[][] = [];
  const input = vi.fn();
  const controller = new AbortController();
  const flow = {
    signal: controller.signal,
    title: "Jenkins",
    pick: async (
      _key: string,
      _prompt: string,
      load: (signal: AbortSignal) => Promise<Choice<unknown>[]>
    ) => {
      const items = await load(controller.signal);
      rows.push(items);
      const next = steps.shift();
      const selected = items.find((item) => next?.test(item.label));
      if (!selected?.value)
        throw new Error(`No match for ${next}: ${items.map((i) => i.label).join(", ")}`);
      return selected.value;
    },
    input: async (...args: unknown[]) => {
      const text = await input(...args);
      return typeof args[4] === "function" ? args[4](text, controller.signal) : text;
    }
  } as unknown as PickerFlow;
  const getBuildsForJob = vi.fn<JenkinsDataService["getBuildsForJob"]>(async () => [
    run(10, { building: true, result: undefined }),
    run(9, { result: "FAILURE" }),
    run(8, { keepLog: true }),
    run(7)
  ]);
  const getBuildDetails = vi.fn(async (_env: JenkinsEnvironmentRef, url: string) =>
    run(Number(url.split("/").at(-2)))
  );
  const getBuildPermalink = vi.fn(async () => run(9));
  const getBuildArtifacts = vi.fn(async () => [
    { fileName: "one.log", relativePath: "nested/one.log" }
  ]);
  const getJobParameters = vi.fn<JenkinsDataService["getJobParameters"]>(async () => []);
  const triggerBuild = vi.fn(async () => ({}));
  const triggerBuildWithParameters = vi.fn(async () => ({}));
  const rebuildBuild = vi.fn();
  const quickReplayBuild = vi.fn();
  const data = {
    getBuildsForJob,
    getBuildDetails,
    getBuildPermalink,
    getBuildArtifacts,
    getJobParameters,
    triggerBuild,
    triggerBuildWithParameters,
    rebuildBuild,
    quickReplayBuild,
    getJob: vi.fn(async () => ({ ...entry, _class: "WorkflowJob" }))
  } as unknown as JenkinsDataService;
  const current = vi.fn(() => true);
  const history = new HistoryService(data);
  const activeBuild = vi.fn<PaletteTargets["activeBuild"]>();
  const jobPicker = vi.fn(async () => ({ environment, entry }));
  const tailer = { open: vi.fn() };
  const choose = vi.fn(async (_title: string, select: (flow: PickerFlow) => Promise<unknown>) =>
    select(flow)
  );
  const urls = {
    resolveComparison: vi.fn(async () => ({ environment, environmentUrl: environment.url })),
    resolve: vi.fn(async () => ({ environment, environmentUrl: environment.url }))
  };
  const palette = {
    data,
    history,
    activeBuild,
    current,
    job: jobPicker,
    selection: () => [],
    run: choose,
    tailer,
    urls,
    branch: { listRepositories: () => [] }
  } as unknown as PaletteTargets;
  const context = { subscriptions: [] } as unknown as vscode.ExtensionContext;
  const management = {
    deleteBuild: vi.fn(),
    setKeepForever: vi.fn(),
    editDisplayName: vi.fn(),
    editDescription: vi.fn()
  };
  const follow = { prepare: vi.fn(async () => ({})), announceAndFollow: vi.fn() };
  const compare = { show: vi.fn(), beginSelection: () => new AbortController() };
  const details = { show: vi.fn() };
  const replay = { openReplay: vi.fn() };
  const sourceUri = shim.Uri.file("/repo/Jenkinsfile");
  const local = {
    run: vi.fn(),
    runFromPalette: vi.fn(async (_host: unknown, select: (source: unknown) => Promise<unknown>) =>
      select({ resolve: async () => sourceUri })
    )
  };
  const artifacts = { handle: vi.fn() };
  const logs = { preview: vi.fn(async () => ({ truncated: false, maxChars: 2000 })) };
  registerBuildCommands(
    context,
    data,
    {} as never,
    artifacts,
    logs as never,
    new BuildComparisonWorkflow(new BuildComparisonSelection(palette), compare),
    details as never,
    follow as never,
    replay as never,
    local as never,
    {} as never,
    {
      workflow: management as never,
      descriptionDraftManager: { onDidRequestSubmit: () => ({ dispose: vi.fn() }) } as never
    },
    {} as never,
    palette
  );
  const currentBuild = { getCurrentBuild: vi.fn() };
  registerBuildLinkCommands(
    context,
    {
      currentBuild,
      currentBranchWorkflowService: { getCachedState: () => ({ kind: "unlinked" }) } as never,
      dataService: data,
      buildDetailsPanelLauncher: details,
      environmentUrlResolver: urls as never,
      jobDeepLinkHandler: {} as never
    },
    palette
  );
  return {
    palette,
    flow,
    rows,
    input,
    getBuildsForJob,
    getBuildDetails,
    getBuildPermalink,
    getBuildArtifacts,
    getJobParameters,
    triggerBuild,
    triggerBuildWithParameters,
    rebuildBuild,
    quickReplayBuild,
    jobPicker,
    choose,
    current,
    follow,
    artifacts,
    management,
    compare,
    details,
    replay,
    local,
    sourceUri,
    tailer,
    logs,
    activeBuild,
    urls,
    currentBuild
  };
}

beforeEach(() => {
  handlers.clear();
  vi.clearAllMocks();
});

describe("shared numbered build picker", () => {
  it("does not fall back to inference when passed malformed arguments", async () => {
    const { local, currentBuild, choose } = setup();
    currentBuild.getCurrentBuild.mockReturnValue({ environment, buildUrl: run(7).url });
    for (const item of [null, false, {}, { buildUrl: "invalid" }]) {
      await invoke("replayWithLocalJenkinsfile", item);
      await invoke("copyJenkinsLink", item);
      await invoke("copyWorkbenchLink", item);
    }
    expect(local.run).not.toHaveBeenCalled();
    expect(local.runFromPalette).not.toHaveBeenCalled();
    expect(writeText).not.toHaveBeenCalled();
    expect(choose).not.toHaveBeenCalled();
  });
  it("treats -1 as missing replay source identity", async () => {
    const { palette, flow, getBuildsForJob } = setup(/#7$/);
    getBuildsForJob.mockResolvedValueOnce([run(7, { queueId: -1 })]);
    const picked = await pickBuild(palette, flow, { pipeline: true });
    expect(picked.buildNumber).toBe(7);
    expect(picked.queueId).toBeUndefined();
  });
  it("rejects an explicit moving permalink for approval without inferring another run", async () => {
    const { choose } = setup();
    await invoke("approveInput", { environment, buildNumber: 7, buildUrl: `${jobUrl}lastBuild/` });
    expect(showErrorMessage).toHaveBeenCalledWith(expect.stringContaining("numbered"));
    expect(choose).not.toHaveBeenCalled();
  });
  it("keeps stronger queue evidence across overlapping pages and rejects conflicts", async () => {
    for (const queueId of [undefined, 12]) {
      const { palette, flow, getBuildsForJob } = setup(/Load More/, /#5$/);
      getBuildsForJob
        .mockResolvedValueOnce(Array.from({ length: 100 }, (_, i) => run(104 - i)))
        .mockResolvedValueOnce([run(5, { queueId })]);
      const result = pickBuild(palette, flow);
      if (queueId) await expect(result).rejects.toThrow(/changed/);
      else expect((await result).queueId).toBe(2005);
    }
  });
  it("keeps Latest Completed first even if local replay history is unavailable", async () => {
    const { palette, flow, getBuildsForJob, rows, sourceUri } = setup(/Latest Completed/);
    getBuildsForJob.mockRejectedValue(new Error("history unavailable"));
    const target = await pickBuild(palette, flow, {
      sourceUri: sourceUri as unknown as vscode.Uri,
      running: false
    });
    expect(rows[0].find((row) => row.value)?.label).toContain("Latest Completed");
    expect(target.buildNumber).toEqual(9);
  });

  it("keeps explicit number entry when a strict history page is unavailable", async () => {
    const { palette, flow, input, getBuildsForJob, rows } = setup(/Enter Build Number/);
    getBuildsForJob.mockRejectedValueOnce(new Error("Missing allBuilds"));
    input.mockResolvedValue("2");
    const result = await pickBuild(
      palette,
      flow,
      { baselineFor: buildTarget(job, run(9)), running: false },
      job
    );
    expect(rows[0].at(-1)?.detail).toContain("Missing allBuilds");
    expect(result.buildNumber).toEqual(2);
  });
  it("replays the accepted numbered target with its original queue evidence on Back", async () => {
    const { palette, flow, rows, input, getBuildDetails } = setup(/Enter Build Number/);
    input.mockResolvedValue("9");
    const target = await pickBuild(palette, flow);
    vi.spyOn(flow, "pick").mockResolvedValue(
      rows[0].find((item) => item.label.includes("Enter Build Number"))?.value
    );
    getBuildDetails.mockResolvedValue(run(9, { queueId: 333 }));
    expect(await pickBuild(palette, flow)).toBe(target);
    expect(getBuildDetails).toHaveBeenCalledOnce();
  });
  it("pins evidence first reported by the retention preflight and rejects conflicts", async () => {
    const { palette, flow, input, getBuildDetails } = setup(
      /Enter Build Number/,
      /Enter Build Number/
    );
    input.mockResolvedValue("9");
    getBuildDetails.mockResolvedValueOnce(run(9, { queueId: undefined, result: undefined }));
    palette.data.getBuildManagementState = vi.fn().mockResolvedValue(run(9, { queueId: 123 }));
    expect(await pickBuild(palette, flow, { kept: false })).toMatchObject({
      queueId: 123,
      result: "SUCCESS"
    });
    await expect(pickBuild(palette, flow, { kept: false })).rejects.toThrow(
      /selected build changed/
    );
  });
  it("uses a single visible tree job before opening the linked branch", async () => {
    const { palette, input, details, jobPicker } = setup();
    const { JobTreeItem } = await import("../src/tree/TreeItems");
    palette.selection = () => [
      Object.assign(Object.create(JobTreeItem.prototype), { environment, jobUrl })
    ];
    input.mockResolvedValue("2");
    await invoke("openBuild");
    expect(jobPicker).not.toHaveBeenCalled();
    expect(details.show).toHaveBeenCalledWith(expect.objectContaining({ buildUrl: run(2).url }));
  });
  it("filters disabled jobs and non-pipelines before selecting a replay target", async () => {
    const { palette, flow } = setup();
    palette.job = async (_flow, options) => {
      const filter = options?.filter;
      expect(filter?.(entry, environment)).toBe(true);
      expect(filter?.({ ...entry, kind: "job" }, environment)).toBe(false);
      expect(filter?.({ ...entry, buildable: false }, environment)).toBe(false);
      expect(filter?.({ ...entry, color: "disabled" }, environment)).toBe(false);
      return { entry, environment };
    };
    expect(await pickBuildJob(palette, flow, { enabled: true, pipeline: true })).toMatchObject({
      jobUrl
    });
  });

  it("opens a selected job inside the configured mount", async () => {
    const { palette } = setup(/^Job or Pipeline$/);
    palette.activeNode = vi.fn();
    await invoke("openInJenkins");
    expect(openExternal).toHaveBeenCalledWith(shim.Uri.parse(jobUrl));
  });

  it("rejects view URLs outside the configured mount", async () => {
    const { palette } = setup(/^View$/, /outside/);
    palette.activeNode = vi.fn();
    palette.environment = vi.fn().mockResolvedValue(environment);
    palette.data.getViewsForEnvironment = vi
      .fn()
      .mockResolvedValue([{ name: "outside", url: "https://ci.example/another/view/all/" }]);
    await expect(invoke("openInJenkins")).rejects.toThrow(/does not belong/);
    expect(openExternal).not.toHaveBeenCalled();
  });

  it("does not request a child folder after the controller has changed", async () => {
    const { palette, current } = setup(/Folder/, /folder/i, /child/i);
    palette.environment = vi.fn().mockResolvedValue(environment);
    palette.activeNode = vi.fn();
    palette.data.getJobCollection = vi
      .fn()
      .mockResolvedValue([
        { kind: "folder", name: "folder", url: `${environment.url}job/folder/` }
      ]);
    current.mockReturnValueOnce(true).mockReturnValueOnce(true).mockReturnValue(false);
    await expect(invoke("openInJenkins")).rejects.toThrow(/environment changed/);
    expect(palette.data.getJobCollection).toHaveBeenCalledOnce();
  });
  it("checks for a controller replacement after the user enters a number and before requesting it", async () => {
    const { palette, flow, input, current, getBuildDetails } = setup(/Enter Build Number/);
    input.mockImplementation(async () => {
      current.mockReturnValue(false);
      return "70";
    });
    await expect(pickBuild(palette, flow)).rejects.toThrow(/environment changed/);
    expect(getBuildDetails).not.toHaveBeenCalled();
  });
  it("pages with explicit offsets, deduplicates overlapping history and rejects a different job", async () => {
    const { palette, flow, rows, getBuildsForJob, getBuildDetails } = setup(/Load More/, /#2$/);
    getBuildsForJob
      .mockResolvedValueOnce(Array.from({ length: 100 }, (_, i) => run(104 - i)))
      .mockResolvedValueOnce([run(5), run(4, { url: `${environment.url}job/wrong/4/` }), run(2)]);
    const result = await pickBuild(palette, flow);
    expect(result).toMatchObject({
      environment,
      buildNumber: 2,
      queueId: 2002,
      jobNameHint: job.label,
      buildUrl: run(2).url
    });
    expect(rows[1].filter((i) => i.label.endsWith("#5"))).toHaveLength(1);
    expect(rows[1].some((i) => i.label.endsWith("#4"))).toBe(false);
    expect(getBuildsForJob.mock.calls.map((call) => call[3])).toEqual([
      { detailLevel: "summary", signal: flow.signal },
      { detailLevel: "summary", signal: flow.signal, offset: 100, requireHistoryPage: true }
    ]);
    expect(getBuildDetails).not.toHaveBeenCalled();
  });
  it("allows historical numbers and verifies just the chosen numbered endpoint", async () => {
    const { input, getBuildDetails } = setup(/Enter Build Number/);
    input.mockResolvedValue("#1");
    await invoke("previewBuildLog");
    expect(getBuildDetails).toHaveBeenCalledExactlyOnceWith(environment, run(1).url, {
      statusOnly: true,
      bypassCache: true
    });
  });
  it("keeps a numbered shortcut pinned when Back replays a previous answer", async () => {
    const { palette, flow, rows, getBuildPermalink } = setup(/Latest Completed/);
    const target = await pickBuild(palette, flow);
    const previous = rows[0].find((item) => item.label.includes("Latest Completed"));
    vi.spyOn(flow, "pick").mockResolvedValue(previous?.value);
    getBuildPermalink.mockResolvedValue(run(10));
    expect(await pickBuild(palette, flow)).toEqual(target);
    expect(getBuildPermalink).toHaveBeenCalledOnce();
  });
  it("reads Jenkins links through environment matching before opening details", async () => {
    const { input, urls, details } = setup(/Open Build by URL/);
    input.mockResolvedValue(run(7).url);
    await invoke("showBuildDetails");
    expect(urls.resolve).toHaveBeenCalled();
    expect(details.show).toHaveBeenCalledWith(
      expect.objectContaining({
        buildUrl: run(7).url,
        selectedRun: expect.objectContaining({ buildNumber: 7, queueId: 2007 })
      })
    );
  });
  it("filters running and result-based selections", async () => {
    const { palette, flow, rows } = setup(/#10$/, /#9$/);
    await pickBuild(palette, flow, { running: true });
    await pickBuild(palette, flow, { result: "FAILURE" });
    expect(rows.map((items) => items.filter((i) => i.label.includes("#")).length)).toEqual([1, 1]);
  });
  it("rejects a deleted or replaced explicit number instead of switching targets", async () => {
    const { input, getBuildDetails, management } = setup(/Enter Build Number/);
    input.mockResolvedValue("1");
    getBuildDetails.mockResolvedValue(run(2));
    await expect(invoke("deleteBuild")).rejects.toThrow("could not verify");
    expect(management.deleteBuild).not.toHaveBeenCalled();
  });
});

describe("build command routing", () => {
  it.each([false, true])(
    "triggers a build with parameters=%s through the guarded existing workflow",
    async (parameterized) => {
      const { getJobParameters, triggerBuild, triggerBuildWithParameters, follow } = setup();
      if (parameterized) {
        getJobParameters.mockResolvedValue([{ kind: "string", name: "PROJECT" }]);
        promptForBuildParameters.mockResolvedValue({
          payload: new URLSearchParams({ PROJECT: "yes" }),
          allowEmptyParams: false
        });
      }
      await invoke("triggerBuild");
      const submit = parameterized ? triggerBuildWithParameters : triggerBuild;
      expect(submit).toHaveBeenCalledOnce();
      expect(follow.prepare).toHaveBeenCalledBefore(submit);
      expect(follow.announceAndFollow).toHaveBeenCalledAfter(submit);
      if (parameterized)
        expect(promptForBuildParameters).toHaveBeenCalledWith(
          expect.objectContaining({ jobUrl, environment })
        );
    }
  );
  it("leaves Jenkins untouched on parameter cancellation or changed controller", async () => {
    const { getJobParameters, triggerBuildWithParameters, triggerBuild, follow, current } = setup();
    getJobParameters.mockResolvedValueOnce([{ kind: "string", name: "PROJECT" }]);
    promptForBuildParameters.mockResolvedValue(undefined);
    await invoke("triggerBuild");
    expect(follow.prepare).not.toHaveBeenCalled();
    follow.prepare.mockImplementationOnce(async () => {
      current.mockReturnValue(false);
      return {};
    });
    await invoke("triggerBuild");
    expect(triggerBuild).not.toHaveBeenCalled();
    expect(triggerBuildWithParameters).not.toHaveBeenCalled();
    expect(follow.announceAndFollow).not.toHaveBeenCalled();
  });
  it("uses the existing live tailer only for running builds", async () => {
    const { tailer, logs } = setup(/#10$/, /#9$/);
    await invoke("previewBuildLog");
    await invoke("previewBuildLog");
    expect(tailer.open).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ buildNumber: 10, queueId: 2010 })
    );
    expect(logs.preview).toHaveBeenCalledExactlyOnceWith(environment, run(9).url, "build-9.log");
  });
  it("rejects a job that became disabled before loading source runs", async () => {
    const { palette, getBuildsForJob, replay } = setup();
    vi.mocked(palette.data.getJob).mockResolvedValueOnce({
      ...entry,
      _class: "WorkflowJob",
      buildable: false
    });
    await expect(invoke("replayBuild")).rejects.toThrow("no longer eligible");
    expect(getBuildsForJob).not.toHaveBeenCalled();
    expect(replay.openReplay).not.toHaveBeenCalled();
  });
  it("uses fresh numbered evidence for rebuild, changed parameters, replay and quick replay", async () => {
    const {
      rebuildBuild,
      getJobParameters,
      getBuildDetails,
      replay,
      quickReplayBuild,
      triggerBuildWithParameters,
      follow
    } = setup(/#8$/, /#8$/, /#8$/, /#8$/);
    await invoke("rebuildBuild");
    await invoke("replayBuild");
    await invoke("quickReplayBuild");
    getJobParameters.mockResolvedValue([{ kind: "string", name: "PROJECT" }]);
    promptRebuildParameterChanges.mockResolvedValue(new URLSearchParams({ PROJECT: "changed" }));
    await invoke("rebuildBuildWithChanges");
    expect(getBuildDetails).toHaveBeenCalledWith(environment, run(8).url, {
      statusOnly: true,
      bypassCache: true
    });
    expect(rebuildBuild).toHaveBeenCalledOnce();
    expect(replay.openReplay).toHaveBeenCalledOnce();
    expect(quickReplayBuild).toHaveBeenCalledOnce();
    expect(triggerBuildWithParameters).toHaveBeenCalledOnce();
    expect(follow.announceAndFollow).toHaveBeenCalledTimes(3);
  });
  it("keeps URI actions unchanged and offers Latest Completed first in palette local replay", async () => {
    const { local, sourceUri, getBuildPermalink, rows } = setup(/Latest Completed/);
    const legacy = { environment, buildUrl: run(7).url };
    await invoke("replayWithLocalJenkinsfile", legacy);
    expect(local.run).toHaveBeenCalledWith(expect.anything(), legacy);
    await invoke("replayWithLocalJenkinsfile", sourceUri);
    expect(local.run).toHaveBeenCalledWith(expect.anything(), sourceUri);
    await invoke("replayWithLocalJenkinsfile");
    expect(rows[0].find((i) => i.value)?.value).toMatchObject({ permalink: "lastCompletedBuild" });
    expect(getBuildPermalink).toHaveBeenCalledWith(environment, jobUrl, "lastCompletedBuild");
    expect(local.runFromPalette).toHaveBeenCalledOnce();
  });
  it("routes only eligible numbered builds to management workflows", async () => {
    const { rows, management } = setup(/#8$/, /#9$/, /#9$/, /#9$/, /#9$/);
    for (const command of [
      "stopKeepingBuild",
      "keepBuildForever",
      "deleteBuild",
      "editBuildDisplayName",
      "editBuildDescription"
    ])
      await invoke(command);
    expect(rows[0].filter((i) => i.label.includes("#"))).toHaveLength(1);
    expect(rows[1].some((i) => i.label.endsWith("#8"))).toBe(false);
    expect(rows[2].some((i) => i.label.endsWith("#10"))).toBe(false);
    expect(management.setKeepForever).toHaveBeenCalledTimes(2);
    expect(management.deleteBuild).toHaveBeenCalledWith(
      expect.objectContaining({ queueId: 2009, label: expect.stringContaining("CI") }),
      expect.any(Function)
    );
    expect(management.editDisplayName).toHaveBeenCalledOnce();
    expect(management.editDescription).toHaveBeenCalledOnce();
  });
  it("selects one artifact by path and skips artifact enumeration for archives and explicit arguments", async () => {
    const { artifacts, rows, getBuildArtifacts, jobPicker } = setup(/#9$/, /one.log/, /#8$/);
    await invoke("previewArtifact");
    await invoke("downloadAllArtifacts");
    await invoke("downloadArtifact", {
      environment,
      buildNumber: 2,
      buildUrl: run(2).url,
      fileName: "two.log",
      relativePath: "two.log"
    });
    expect(rows[1][0].description).toBe("nested/one.log");
    expect(jobPicker).toHaveBeenCalledTimes(2);
    expect(getBuildArtifacts).toHaveBeenCalledExactlyOnceWith(environment, run(9).url);
    expect(artifacts.handle.mock.calls.map((call) => call[0].action)).toEqual([
      "preview",
      "downloadAll",
      "download"
    ]);
  });
  it("cancels before execution", async () => {
    const { choose, follow, management, artifacts } = setup();
    choose.mockResolvedValue(undefined);
    for (const id of ["triggerBuild", "deleteBuild", "rebuildBuild", "downloadArtifact"])
      await invoke(id);
    expect(follow.prepare).not.toHaveBeenCalled();
    expect(management.deleteBuild).not.toHaveBeenCalled();
    expect(artifacts.handle).not.toHaveBeenCalled();
  });
});

describe("comparison and sharing", () => {
  it("selects a target and baseline by number outside the latest 500 with two direct reads", async () => {
    const { input, getBuildsForJob, getBuildDetails, compare } = setup(
      /Enter Build Number/,
      /Enter Build Number/
    );
    getBuildsForJob.mockImplementation(async () =>
      Array.from({ length: 100 }, (_, i) => run(2000 - i))
    );
    input.mockResolvedValueOnce("#125").mockResolvedValueOnce("120");
    await invoke("compareWithBuild");
    expect(getBuildDetails.mock.calls.map(([, url]) => url)).toEqual([run(125).url, run(120).url]);
    expect(getBuildsForJob.mock.calls.map((call) => call[3]?.offset)).toEqual([0]);
    expect(compare.show).toHaveBeenCalledWith(
      expect.objectContaining({ baselineBuildUrl: run(120).url, targetBuildUrl: run(125).url })
    );
  });

  it("verifies literal matrix URLs through the selected encoded job endpoint", async () => {
    const { palette, flow, input, getBuildDetails } = setup(/Paste Build URL/);
    const matrix = { ...job, jobUrl: `${environment.url}job/project/os%3Dlinux/` };
    const pasted = `${environment.url}job/project/os=linux/7/`;
    input.mockResolvedValue(pasted);
    getBuildDetails.mockResolvedValueOnce(run(7, { url: pasted }));
    const result = await pickBuild(palette, flow, { comparison: true, running: false }, matrix);
    expect(result.buildUrl).toBe(`${matrix.jobUrl}7/`);
    expect(getBuildDetails.mock.calls[0][1]).toBe(result.buildUrl);
  });

  it("opens comparison URLs from explicit tree rows without choosing another job", async () => {
    const { input, compare, jobPicker, urls } = setup(/Paste Build URL/);
    input.mockResolvedValue(`${run(7).url}console`);
    await invoke("compareWithBuild", buildTarget(job, run(9, { result: "FAILURE" })));
    expect(jobPicker).not.toHaveBeenCalled();
    expect(urls.resolveComparison).toHaveBeenCalledOnce();
    expect(compare.show).toHaveBeenCalledWith(
      expect.objectContaining({ baselineBuildUrl: run(7).url, targetBuildUrl: run(9).url })
    );
  });

  it.each([
    { action: "target" as const, steps: [/#9$/], expected: [7, 9] },
    { action: "target" as const, steps: [/#7$/, /Enter Build Number/], expected: [5, 7] },
    { action: "baseline" as const, steps: [/Enter Build Number/], expected: [5, 8] },
    { action: "previous" as const, steps: [], expected: [7, 8] }
  ])("stages $action changes in displayed order $expected", async ({ action, steps, expected }) => {
    const { palette, input, compare, rows } = setup(...steps);
    input.mockResolvedValue("5");
    const pair = comparisonPair(buildTarget(job, run(7)), buildTarget(job, run(8)));
    const workflow = new BuildComparisonSelection(palette);
    const changed = await workflow.change(pair, action, new AbortController().signal);
    expect(changed).toMatchObject({
      baselineBuildUrl: run(expected[0]).url,
      targetBuildUrl: run(expected[1]).url
    });
    expect(rows).toHaveLength(steps.length);
    expect(pair.baselineBuildUrl).toBe(run(7).url);
    expect(pair.targetBuildUrl).toBe(run(8).url);
    expect(compare.show).not.toHaveBeenCalled();
  });
  it.each([/Enter Build Number/, /Paste Build URL/])(
    "preserves summary evidence during manual selection (%s)",
    async (entry) => {
      for (const queueId of [undefined, 999]) {
        const { palette, flow, input, getBuildDetails } = setup(entry);
        input.mockResolvedValue(entry.test("Enter Build Number") ? "7" : run(7).url);
        getBuildDetails.mockResolvedValueOnce(run(7, { queueId }));
        const selected = pickBuild(palette, flow, { comparison: true, running: false }, job);
        if (queueId) await expect(selected).rejects.toThrow(/changed/);
        else expect((await selected).queueId).toBe(2007);
      }
    }
  );
  it.each([{ queueId: 999 }, { building: true }])(
    "removes a disproved summary after manual lookup (%o)",
    async (changes) => {
      const { palette, flow, input, getBuildDetails, rows } = setup(/Enter Build Number/, /#8$/);
      input.mockResolvedValue("7");
      getBuildDetails.mockResolvedValueOnce(run(7, changes));
      const choose = () => pickBuild(palette, flow, { comparison: true, running: false }, job);
      await expect(choose()).rejects.toThrow(/changed|running/);
      await choose();
      expect(rows[1].some((row) => row.label.endsWith("#7"))).toBe(false);
    }
  );

  it("keeps other queue observations for direct recovery after a page conflict", async () => {
    const { palette, flow, input, getBuildDetails, getBuildsForJob } = setup(
      /Load More/,
      /Enter Build Number/
    );
    getBuildsForJob
      .mockResolvedValueOnce(Array.from({ length: 100 }, (_, i) => run(124 - i)))
      .mockResolvedValueOnce([run(25, { queueId: 800 })]);
    input.mockResolvedValue("#26");
    getBuildDetails.mockResolvedValueOnce(run(26, { queueId: 999 }));
    await expect(
      pickBuild(palette, flow, { comparison: true, running: false }, job)
    ).rejects.toThrow(/changed/);
  });

  it.each([{}, { building: true }, { building: undefined, result: undefined }])(
    "requires positive queue evidence to clear a contradiction (%o)",
    async (status) => {
      const { palette, flow, input, getBuildDetails } = setup(
        /Enter Build Number/,
        /Enter Build Number/,
        /Enter Build Number/
      );
      input.mockResolvedValue("7");
      getBuildDetails
        .mockResolvedValueOnce(run(7, { queueId: 999, ...status }))
        .mockResolvedValueOnce(run(7, { queueId: undefined }));
      const choose = () => pickBuild(palette, flow, { comparison: true, running: false }, job);
      await expect(choose()).rejects.toThrow(/changed/);
      await expect(choose()).rejects.toThrow(/changed/);
      expect((await choose()).queueId).toBe(2007);
    }
  );

  it("keeps comparison job discovery noninteractive without affecting ordinary commands", async () => {
    const { jobPicker, compare } = setup(/#8$/, /#7$/);
    jobPicker.mockImplementation(async () => {
      expect(browserSignInAllowed()).toBe(false);
      return { environment, entry };
    });
    await invoke("compareWithBuild");
    expect(compare.show).toHaveBeenCalledOnce();
    expect(browserSignInAllowed()).toBe(true);
  });

  it("keeps permalink and numbered verification noninteractive", async () => {
    const { palette, flow, input, getBuildPermalink, getBuildDetails } = setup(/Paste Build URL/);
    input.mockResolvedValue(`${jobUrl}lastSuccessfulBuild/`);
    const read = async () => {
      expect(browserSignInAllowed()).toBe(false);
      return run(7);
    };
    getBuildPermalink.mockImplementation(read);
    getBuildDetails.mockImplementation(read);
    await pickBuild(palette, flow, { comparison: true, running: false }, job);
    expect(getBuildPermalink).toHaveBeenCalledOnce();
    expect(getBuildDetails).toHaveBeenCalledOnce();
    expect(browserSignInAllowed()).toBe(true);
  });

  it("keeps a pinned target timestamp when changing the baseline", async () => {
    const { palette, getBuildsForJob } = setup(/#6$/);
    getBuildsForJob.mockResolvedValue([run(8, { queueId: undefined }), run(6)]);
    const pair = comparisonPair(
      buildTarget(job, run(7)),
      buildTarget(job, run(8, { timestamp: 120, queueId: undefined }))
    );
    const next = await new BuildComparisonSelection(palette).change(
      pair,
      "baseline",
      new AbortController().signal
    );
    expect(next?.expectedRuns?.get(run(8).url)?.timestamp).toBe(120);
  });

  it("retains queue evidence learned while choosing a new target", async () => {
    const { palette, getBuildDetails } = setup(/#9$/);
    getBuildDetails.mockResolvedValueOnce(run(7, { queueId: undefined }));
    const pair = comparisonPair(
      buildTarget(job, run(7, { queueId: undefined, timestamp: 123 })),
      buildTarget(job, run(8))
    );
    const next = await new BuildComparisonSelection(palette).change(
      pair,
      "target",
      new AbortController().signal
    );
    expect(next?.expectedRuns?.get(run(7).url)).toMatchObject({ queueId: 2007, timestamp: 123 });
  });

  it("selects a replacement when a retained baseline was recycled", async () => {
    const { palette, getBuildDetails, rows } = setup(/#9$/, /#8$/);
    getBuildDetails.mockResolvedValueOnce(run(7, { queueId: 999 }));
    const selection = new BuildComparisonSelection(palette);
    const pair = comparisonPair(buildTarget(job, run(7)), buildTarget(job, run(8)));
    const next = await selection.change(pair, "target", new AbortController().signal);
    expect(next).toMatchObject({ baselineBuildUrl: run(8).url, targetBuildUrl: run(9).url });
    expect(rows[1].some((row) => row.label.endsWith("#7"))).toBe(false);
  });
  it("excludes a recycled panel run from summaries and rejects manual reselection", async () => {
    const { palette, input, rows } = setup(/Enter Build Number/);
    input.mockResolvedValue("7");
    const pair = comparisonPair(
      buildTarget(job, run(7, { queueId: 909 })),
      buildTarget(job, run(8))
    );
    await expect(
      new BuildComparisonSelection(palette).change(pair, "baseline", new AbortController().signal)
    ).rejects.toThrow(/changed/);
    expect(rows[0].some((row) => row.label.endsWith("#7"))).toBe(false);
  });
  it("seeds retained evidence outside history before the first verification", async () => {
    const { palette, getBuildsForJob, getBuildDetails, input } = setup(/#9$/, /Enter Build Number/);
    input.mockResolvedValue("7");
    getBuildsForJob.mockResolvedValue([run(9), run(8)]);
    getBuildDetails
      .mockResolvedValueOnce(run(7, { queueId: 999, building: true }))
      .mockResolvedValueOnce(run(7, { queueId: undefined }));
    const pair = comparisonPair(buildTarget(job, run(7)), buildTarget(job, run(8)));
    await expect(
      new BuildComparisonSelection(palette).change(pair, "target", new AbortController().signal)
    ).rejects.toThrow(/changed/);
    expect(getBuildDetails).toHaveBeenCalledTimes(2);
  });
  it("keeps queue conflicts when a view-scoped picker switches to classic numbered URLs", async () => {
    const { palette, getBuildsForJob, getBuildDetails, input } = setup(/#9$/, /Enter Build Number/);
    input.mockResolvedValue("7");
    getBuildsForJob.mockResolvedValue([run(9), run(8)]);
    getBuildDetails
      .mockResolvedValueOnce(run(7, { queueId: 999 }))
      .mockResolvedValueOnce(run(7, { queueId: undefined }));
    const view = run(8).url.replace("/job/folder/", "/view/team/job/folder/");
    const pair = comparisonPair(buildTarget(job, run(7)), buildTarget(job, run(8, { url: view })));
    await expect(
      new BuildComparisonSelection(palette).change(pair, "target", new AbortController().signal)
    ).rejects.toThrow(/changed/);
    expect(getBuildsForJob).toHaveBeenCalledOnce();
    expect(getBuildDetails).toHaveBeenCalledTimes(2);
  });

  it("records a conflicting permalink before requesting the numbered endpoint", async () => {
    const { palette, flow, input, getBuildPermalink, getBuildDetails, rows } = setup(
      /Paste Build URL/,
      /Enter Build Number/
    );
    input.mockResolvedValueOnce(`${jobUrl}lastSuccessfulBuild/`).mockResolvedValue("7");
    getBuildPermalink.mockResolvedValueOnce(run(7, { queueId: 999 }));
    const choose = () => pickBuild(palette, flow, { comparison: true, running: false }, job);
    await expect(choose()).rejects.toThrow(/changed/);
    expect(getBuildDetails).not.toHaveBeenCalled();
    getBuildDetails.mockResolvedValueOnce(run(7, { queueId: undefined }));
    await expect(choose()).rejects.toThrow(/changed/);
    expect(rows[1].some((row) => row.label.endsWith("#7"))).toBe(false);
  });
  it("cancels automatic panel selection after disposal or a controller change", async () => {
    const { palette, current, getBuildsForJob } = setup();
    const pair = comparisonPair(buildTarget(job, run(7)), buildTarget(job, run(8)));
    const workflow = new BuildComparisonSelection(palette);
    const abort = new AbortController();
    abort.abort();
    expect(await workflow.change(pair, "previous", abort.signal)).toBeUndefined();
    expect(getBuildsForJob).not.toHaveBeenCalled();
    current.mockReturnValue(false);
    await expect(workflow.change(pair, "baseline", new AbortController().signal)).rejects.toThrow(
      /environment changed/
    );
  });

  it("suggests eligible earlier completed baselines, never the selected or newer runs", async () => {
    const { rows, compare } = setup(/#9$/, /#8$/);
    await invoke("compareWithBuild");
    expect(rows[1].some((r) => r.label.endsWith("#9"))).toBe(false);
    expect(rows[1].find((r) => r.label.endsWith("#8"))?.detail).toContain("Last successful");
    expect(compare.show).toHaveBeenCalledWith(
      expect.objectContaining({ targetBuildUrl: run(9).url, baselineBuildUrl: run(8).url })
    );
  });
  it("accepts a chosen active target with an earlier baseline outside the history window", async () => {
    const { input, activeBuild, jobPicker, compare } = setup(/Build Details/, /Enter Build Number/);
    activeBuild.mockReturnValue(buildTarget(job, run(8, { queueId: undefined })));
    input.mockResolvedValue("1");
    await invoke("compareWithBuild");
    expect(jobPicker).not.toHaveBeenCalled();
    expect(compare.show).toHaveBeenCalledWith(
      expect.objectContaining({ targetBuildUrl: run(8).url, baselineBuildUrl: run(1).url })
    );
    expect(compare.show.mock.calls[0][0].expectedRuns.get(run(8).url)?.queueId).toBe(2008);
  });
  it("rejects self-comparison even when a caller supplies an explicit baseline", async () => {
    const target = buildTarget(job, run(7));
    expect(() => comparisonPair(target, target)).toThrow(/same build/);
    expect(() => comparisonPair(buildTarget(job, run(8)), target)).toThrow(/newer/);
  });
  it("uses a job picker for bare numbers and supports both link targets", async () => {
    const { details, input } = setup(/Job or Pipeline/, /^Build$/, /#8$/);
    input.mockResolvedValue("2");
    await invoke("openBuild");
    expect(details.show).toHaveBeenCalledWith(expect.objectContaining({ buildUrl: run(2).url }));
    await invoke("copyJenkinsLink");
    await invoke("copyWorkbenchLink");
    expect(writeText).toHaveBeenNthCalledWith(1, jobUrl);
    expect(writeText).toHaveBeenNthCalledWith(2, expect.stringContaining("vscode://"));
  });
});
