import assert from "node:assert/strict";
import { beforeEach, describe, it, vi } from "vitest";
import type * as vscode from "vscode";
import type { PaletteTargets } from "../src/commands/palette/PaletteTargets";
import type { JenkinsJobPickerOptions } from "../src/ui/JenkinsJobPicker";
import type { Choice, PickerFlow } from "../src/ui/PickerFlow";
import * as stub from "./helpers/vscodeStub";

const commands = new Map<string, (...args: unknown[]) => unknown>();
const input = vi.fn(
  async (_options: vscode.InputBoxOptions): Promise<string | undefined> => undefined
);
const warn = vi.fn(
  async (_prompt: string, _options?: unknown, _action?: string): Promise<string | undefined> =>
    undefined
);
const errors = vi.fn();
const show = vi.fn();
vi.doMock("vscode", () => ({
  ...stub,
  commands: {
    registerCommand: (id: string, handler: (...args: unknown[]) => unknown) => {
      commands.set(id, handler);
      return { dispose: () => commands.delete(id) };
    }
  },
  window: {
    showInputBox: input,
    showWarningMessage: warn,
    showInformationMessage: vi.fn(),
    showErrorMessage: errors
  }
}));
vi.doMock("../src/panels/NodeDetailsPanel", () => ({ NodeDetailsPanel: { show } }));
const { registerJobCommands } = await import("../src/commands/JobCommands");
const { registerNodeCommands } = await import("../src/commands/NodeCommands");
const { registerSearchCommands } = await import("../src/commands/SearchCommands");
const { registerCurrentBranchCommands } = await import("../src/commands/CurrentBranchCommands");
const { pickJobForAction } = await import("../src/commands/palette/JobPicker");
const { pickNode } = await import("../src/commands/palette/NodePicker");
const { NodeTreeItem } = await import("../src/tree/TreeItems");
const { JenkinsViewStateStore } = await import("../src/storage/JenkinsViewStateStore");

const environment = {
  environmentId: "dev",
  name: "Development",
  scope: "workspace" as const,
  url: "https://ci.example/jenkins/"
};
const folderUrl = `${environment.url}job/My%20Team/job/project/`;
const entry = {
  name: "app",
  kind: "job" as const,
  color: "blue",
  url: `${folderUrl}job/app/`,
  path: [],
  fullName: "My Team / project / app"
};
const currentJob = {
  name: entry.name,
  url: entry.url,
  color: entry.color,
  _class: "hudson.model.FreeStyleProject"
};
const node = (name: string) => ({
  displayName: name,
  name,
  nodeUrl: `${environment.url}computer/${name}/`,
  offline: false,
  temporarilyOffline: false,
  numExecutors: 2,
  busyExecutors: 0,
  assignedLabels: [{ name: "linux" }]
});
function setup() {
  const context = { subscriptions: [] } as unknown as vscode.ExtensionContext;
  const data = {
    getJob: vi.fn(async () => currentJob),
    getJobConfigXml: vi.fn(async () => "<project/>"),
    disableJob: vi.fn(),
    copyJob: vi.fn(async () => ({})),
    deleteJob: vi.fn(),
    setNodeTemporarilyOffline: vi.fn(),
    getWorkspaceEntries: vi.fn(async (_env: unknown, _url: string, path?: string) =>
      path
        ? [{ name: "result.txt", relativePath: "out/result.txt", isDirectory: false }]
        : [{ name: "out", relativePath: "out", isDirectory: true }]
    ),
    getNodes: vi.fn(async () => [
      node("agent"),
      { ...node("busy"), busyExecutors: 1 },
      { ...node("once"), oneOffExecutors: [{ idle: false }] },
      { ...node("temp"), offline: true, temporarilyOffline: true },
      { ...node("launch"), offline: true, launchSupported: true },
      { ...node("lost"), offline: true },
      { ...node("(built-in)"), name: "" },
      { ...node("invalid"), nodeUrl: "https://other.example/computer/invalid/" },
      { ...node("wrong"), nodeUrl: node("other").nodeUrl }
    ])
  };
  const store = {
    listEnvironmentsWithScope: async () => [{ ...environment, id: environment.environmentId }]
  };
  const steps: Choice<unknown>[][] = [];
  const flow = {
    pick: async (_key: string, _prompt: string, load: () => Promise<Choice<unknown>[]>) => {
      const rows = await load();
      steps.push(rows);
      return rows[0]?.value;
    },
    input: vi.fn(async () => "develop")
  } as unknown as PickerFlow;
  const run = vi.fn(async (_name: string, select: (flow: PickerFlow) => Promise<unknown>) =>
    select(flow)
  );
  const current = vi.fn(() => true);
  const job = vi.fn(async (_flow: PickerFlow, options: JenkinsJobPickerOptions) => ({
    entry: options.multibranch
      ? { ...entry, name: "project", url: folderUrl, kind: "multibranch" }
      : entry,
    environment
  }));
  const palette = {
    run,
    job,
    store,
    current,
    data,
    selection: () => [],
    activeNode: () => undefined,
    environment: async () => environment
  } as unknown as PaletteTargets;
  const config = { preview: vi.fn() };
  const workspace = { preview: vi.fn() };
  const refreshHost = { fullEnvironmentRefresh: vi.fn() };
  const workflow = { startUpdate: vi.fn() };
  const scanLog = { open: vi.fn() };
  const scan = { request: vi.fn(async (target: unknown) => ({ target, phase: "requested" })) };
  registerJobCommands(
    ...([
      context,
      data,
      store,
      config,
      workspace,
      refreshHost,
      { onDidRequestSubmit: vi.fn() },
      workflow,
      {},
      {},
      {},
      {},
      {},
      scan,
      scanLog,
      palette
    ] as unknown as Parameters<typeof registerJobCommands>)
  );
  registerNodeCommands(context, data as never, refreshHost, store as never, palette);
  const repositories = [
    { repositoryLabel: "one", repositoryPath: "/one" },
    { repositoryLabel: "two", repositoryPath: "/two" }
  ];
  const branch = { listRepositories: () => repositories, linkRepository: vi.fn() };
  registerCurrentBranchCommands(context, branch as never, palette);
  let saved: unknown;
  const view = new JenkinsViewStateStore({
    workspaceState: {
      get: () => saved,
      update: async (_key: string, value: unknown) => {
        saved = value;
      }
    }
  } as unknown as vscode.ExtensionContext);
  registerSearchCommands(context, store as never, data as never, view, {} as never, palette);
  return {
    data,
    job,
    steps,
    flow,
    run,
    palette,
    current,
    refreshHost,
    workspace,
    config,
    workflow,
    scan,
    scanLog,
    branch,
    view
  };
}

function invoke(command: string, ...args: unknown[]) {
  const handler = commands.get(`jenkinsWorkbench.${command}`);
  assert.ok(handler);
  return handler(...args);
}

beforeEach(() => {
  vi.clearAllMocks();
  commands.clear();
});

describe("standalone job and node commands", () => {
  it.each([
    "viewJobConfig",
    "updateJobConfig",
    "renameJob",
    "deleteJob",
    "enableJob",
    "disableJob",
    "copyJob",
    "previewWorkspaceFile",
    "viewMultibranchScanLog",
    "scanMultibranch",
    "filterBranches",
    "clearBranchFilter",
    "linkRepositoryHere",
    "showNodeDetails",
    "showNodeAgentLog",
    "takeNodeOffline",
    "bringNodeOnline",
    "launchNodeAgent",
    "disconnectNodeAgent",
    "editNodeLabels",
    "copyNode",
    "deleteNode"
  ])("opens a selector for %s and cancels before execution", async (id) => {
    const { run, job, data } = setup();
    run.mockResolvedValueOnce(undefined);
    await invoke(id);
    assert.equal(run.mock.calls.length, 1);
    assert.equal(job.mock.calls.length, 0);
    assert.equal(input.mock.calls.length + warn.mock.calls.length + show.mock.calls.length, 0);
    for (const call of Object.values(data)) assert.equal(call.mock.calls.length, 0);
  });

  it("filters buildability and validates the selected identity on demand", async () => {
    const { palette, flow, job, data } = setup();
    const target = await pickJobForAction(palette, flow, "buildable");
    const filter = job.mock.calls[0][1].filter;
    assert.ok(filter);
    assert.equal(filter(entry, environment), true);
    assert.equal(filter({ ...entry, buildable: false }, environment), false);
    assert.equal(filter({ ...entry, color: "disabled_anime" }, environment), false);
    assert.equal(filter({ ...entry, kind: "folder" }, environment), false);
    assert.equal(data.getJob.mock.calls.length, 0);
    data.getJob.mockResolvedValueOnce({ ...currentJob, url: folderUrl });
    await assert.rejects(target.verify(), /changed/);
  });

  it("rechecks disabled state after confirmation without mutating a changed job", async () => {
    const { job, data } = setup();
    warn.mockResolvedValueOnce("Disable");
    data.getJob.mockResolvedValueOnce({ ...currentJob, color: "disabled" });
    await invoke("disableJob");
    assert.equal(
      job.mock.calls[0][1].filter?.({ ...entry, color: "disabled" }, environment),
      false
    );
    assert.equal(data.disableJob.mock.calls.length, 0);
    assert.match(errors.mock.calls[0][0], /changed/);
    warn.mockResolvedValueOnce("Disable");
    await invoke("disableJob");
    assert.deepEqual(data.disableJob.mock.calls, [[environment, entry.url]]);
  });

  it("keeps the short name separate from the path and scope in consequential prompts", async () => {
    const { data } = setup();
    input.mockResolvedValueOnce("app-copy");
    warn.mockResolvedValueOnce("Copy");
    await invoke("copyJob");
    assert.equal(input.mock.calls[0][0].value, "app-copy");
    assert.match(warn.mock.calls[0][0], /My Team \/ project \/ app .*Development · workspace/);
    assert.deepEqual(data.copyJob.mock.calls, [[environment, folderUrl, "app", "app-copy"]]);
    input.mockResolvedValueOnce("app");
    await invoke("deleteJob");
    assert.equal(input.mock.calls[1][0].placeHolder, "app");
    assert.match(warn.mock.calls[1][0], /Development/);
    assert.equal(data.deleteJob.mock.calls.length, 0);
  });

  it("preserves XML preview, draft editing, and explicit command arguments", async () => {
    const { config, workflow, job } = setup();
    await invoke("viewJobConfig", { environment, jobUrl: entry.url, label: entry.name });
    assert.equal(job.mock.calls.length, 0);
    assert.deepEqual(config.preview.mock.calls, [["<project/>"]]);
    await invoke("updateJobConfig");
    assert.equal(workflow.startUpdate.mock.calls[0][0].jobUrl, entry.url);
    assert.match(workflow.startUpdate.mock.calls[0][0].label, /Development/);
  });

  it("walks only selected classic job workspace directories", async () => {
    const { data, job, workspace } = setup();
    await invoke("previewWorkspaceFile");
    assert.equal(job.mock.calls[0][1].filter?.({ ...entry, kind: "pipeline" }, environment), false);
    assert.deepEqual(data.getWorkspaceEntries.mock.calls, [
      [environment, entry.url, undefined],
      [environment, entry.url, "out"]
    ]);
    assert.deepEqual(workspace.preview.mock.calls, [
      [environment, entry.url, "out/result.txt", "result.txt"]
    ]);
  });

  it("only scans a multibranch folder with matching identity and type", async () => {
    const { data, scan } = setup();
    const folder = { ...currentJob, name: "project", url: folderUrl };
    data.getJob.mockResolvedValueOnce(folder);
    await assert.rejects(async () => invoke("scanMultibranch"), /changed/);
    assert.equal(scan.request.mock.calls.length, 0);
    data.getJob.mockResolvedValueOnce({ ...folder, _class: "WorkflowMultiBranchProject" });
    await invoke("scanMultibranch");
    assert.deepEqual(scan.request.mock.calls, [
      [{ environment, folderUrl, label: "My Team / project" }]
    ]);
  });

  it("halts after confirmation if the selected environment changed", async () => {
    const { current, data } = setup();
    input.mockResolvedValueOnce("app");
    warn.mockResolvedValueOnce("Delete Permanently");
    current.mockReturnValue(false);
    await invoke("deleteJob");
    assert.match(errors.mock.calls[0][0], /environment changed/);
    assert.equal(data.getJob.mock.calls.length + data.deleteJob.mock.calls.length, 0);
  });

  it("rechecks the selected controller after entering a node offline reason", async () => {
    const { current, data, palette } = setup();
    vi.spyOn(palette, "selection").mockReturnValue([new NodeTreeItem(environment, node("agent"))]);
    input.mockImplementationOnce(async () => {
      current.mockReturnValue(false);
      return "maintenance";
    });
    await invoke("takeNodeOffline");
    assert.match(input.mock.calls[0][0].title ?? "", /agent.*Development/);
    assert.equal(data.setNodeTemporarilyOffline.mock.calls.length, 0);
    assert.match(errors.mock.calls[0][0], /environment changed/);
  });

  it.each(["filterBranches", "clearBranchFilter"])(
    "%s preserves the filter when the environment changes",
    async (command) => {
      const { view, current } = setup();
      await view.setBranchFilter("dev", folderUrl, "feature");
      current.mockReturnValue(false);
      await invoke(command);
      assert.equal(view.getBranchFilter("dev", folderUrl), "feature");
      assert.match(warn.mock.calls[0][0], /environment or branch filter changed/);
    }
  );

  it.each(["filterBranches", "clearBranchFilter"])(
    "%s preserves a filter changed during selection",
    async (command) => {
      const { view, run, flow } = setup();
      await view.setBranchFilter("dev", folderUrl, "feature");
      run.mockImplementationOnce(async (_name, select) => {
        const selection = await select(flow);
        await view.setBranchFilter("dev", folderUrl, "release");
        return selection;
      });
      await invoke(command);
      assert.equal(view.getBranchFilter("dev", folderUrl), "release");
      assert.match(warn.mock.calls[0][0], /environment or branch filter changed/);
    }
  );

  it("displays a relative multibranch URL and clears the original stored key", async () => {
    const { view, steps } = setup();
    const key = "job/My%20Team/job/project/";
    await view.setBranchFilter("dev", key, "feature");
    await invoke("clearBranchFilter");
    assert.equal(steps[0][0].label, "My Team / project");
    assert.equal(view.getBranchFilter("dev", key), undefined);
  });
  it("reuses selected multibranch folders and clears stored filters without searching Jenkins", async () => {
    const { job, scanLog, view, branch, steps, flow } = setup();
    await invoke("viewMultibranchScanLog");
    assert.equal(scanLog.open.mock.calls[0][0].folderUrl, folderUrl);
    await invoke("linkRepositoryHere");
    assert.equal(branch.linkRepository.mock.calls[0][1].multibranchFolderUrl, folderUrl);
    assert.equal(branch.linkRepository.mock.calls[0][0].repositoryLabel, "one");
    await invoke("filterBranches");
    assert.equal(view.getBranchFilter("dev", folderUrl), "develop");
    await invoke("clearBranchFilter");
    assert.equal(view.getBranchFilter("dev", folderUrl), undefined);
    assert.match(
      vi.mocked(flow.input).mock.calls[0][1],
      /Development · workspace · ci.example\/jenkins/
    );
    assert.equal(steps.at(-1)?.[0].description, "Development · workspace · ci.example/jenkins");
    assert.equal(job.mock.calls.length, 3);
    for (const [, options] of job.mock.calls) assert.equal(options.multibranch, true);
  });

  it("opens Node Details with its existing tab selection, bypassing picks for explicit items", async () => {
    const { run, palette } = setup();
    const agent = new NodeTreeItem(environment, node("agent"));
    vi.spyOn(palette, "selection").mockReturnValue([agent]);
    await invoke("showNodeDetails", agent);
    assert.equal(run.mock.calls.length, 0);
    await invoke("showNodeAgentLog");
    assert.equal(show.mock.calls[1][0].initialTab, "agentLog");
    assert.equal(show.mock.calls[1][0].nodeUrl, node("agent").nodeUrl);
  });
});

describe("node list eligibility", () => {
  it.each([
    ["launchNodeAgent", ["launch"]],
    ["bringNodeOnline", ["temp"]],
    ["deleteNode", ["agent", "launch", "lost", "temp"]],
    ["disconnectNodeAgent", ["agent", "busy", "once", "temp"]],
    ["editNodeLabels", ["agent", "busy", "launch", "lost", "once", "temp"]],
    ["copyNode", ["agent", "busy", "launch", "lost", "once", "temp"]]
  ] as const)("filters %s using lightweight node data", async (action, names) => {
    const { flow, palette, current, steps } = setup();
    const selected = await pickNode(palette, flow, action);
    assert.deepEqual(
      steps[0].map((row) => row.label),
      names
    );
    assert.match(steps[0][0].description ?? "", /0\/2 busy/);
    assert.match(steps[0][0].detail ?? "", /Development.*linux/);
    current.mockReturnValueOnce(false);
    assert.throws(() => selected.assertCurrent?.(), /changed/);
  });
});
