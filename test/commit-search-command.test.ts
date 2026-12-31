import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ExtensionContext } from "vscode";
import type { Choice } from "../src/ui/PickerFlow";
import type { CommitSearchResult, searchCommits } from "../src/commitSearch/CommitSearch";
import * as stub from "./helpers/vscodeStub";

const inputs: Input[] = [];
class Input {
  items: Choice<unknown>[] = [];
  selectedItems: Choice<unknown>[] = [];
  activeItems: Choice<unknown>[] = [];
  value = "";
  validationMessage?: string;
  busy = false;
  readonly accept = new stub.EventEmitter<void>();
  readonly hidden = new stub.EventEmitter<void>();
  readonly button = new stub.EventEmitter<unknown>();
  readonly onDidTriggerButton = this.button.event;
  readonly onDidHide = this.hidden.event;
  readonly onDidAccept = this.accept.event;
  readonly onDidChangeValue = new stub.EventEmitter<string>().event;
  show() {
    inputs.push(this);
  }
  hide() {
    this.hidden.fire();
  }
  dispose() {}
  choose(label: string) {
    const row = this.items.find((item) => item.label.includes(label));
    if (!row) throw new Error(`No ${label} in ${this.items.map((item) => item.label).join(", ")}`);
    this.selectedItems = [row];
    this.activeItems = [row];
    this.accept.fire();
  }
}
let invoke: () => Promise<void>;
const writeText = vi.fn();
const openExternal = vi.fn();
const error = vi.fn();
const back = {};
const workspace = {
  isTrusted: true,
  workspaceFolders: [{}],
  getConfiguration: () => ({ get: () => undefined })
};
vi.doMock("vscode", () => ({
  ...stub,
  workspace,
  commands: {
    registerCommand: (id: string, command: typeof invoke) => {
      expect(id).toBe("jenkinsWorkbench.findBuildByGitCommit");
      invoke = command;
      return { dispose() {} };
    }
  },
  env: { clipboard: { writeText }, openExternal },
  window: {
    createQuickPick: () => new Input(),
    createInputBox: () => new Input(),
    setStatusBarMessage: vi.fn(),
    showErrorMessage: error
  },
  QuickPickItemKind: { Separator: -1 },
  QuickInputButtons: { Back: back },
  CancellationError: class extends Error {},
  Disposable: {
    from: (...items: { dispose(): void }[]) => ({
      dispose: () => {
        for (const item of items) item.dispose();
      }
    })
  }
}));
const search = vi.fn<typeof searchCommits>();
vi.doMock("../src/commitSearch/CommitSearch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/commitSearch/CommitSearch")>()),
  searchCommits: search
}));
const suggestions = vi.fn();
vi.doMock("../src/commitSearch/CommitSuggestions", () => ({ getCommitSuggestions: suggestions }));
const { registerCommitSearchCommand } = await import(
  "../src/commands/commitSearch/CommitSearchCommand"
);
const { PaletteTargets } = await import("../src/commands/palette/PaletteTargets");

const env = {
  scope: "workspace" as const,
  environmentId: "id",
  url: "https://ci.example/",
  name: "CI"
};
const folder = `${env.url}job/project/`;
const jobUrl = `${folder}job/main/`;
const sha = "abc1234".padEnd(40, "a");
const url = `${jobUrl}12/`;
const result: CommitSearchResult = {
  matches: [
    {
      jobUrl,
      jobName: "project / main",
      branch: "main",
      build: {
        url,
        number: 12,
        queueId: 77,
        timestamp: 1234567891000,
        building: false,
        result: "SUCCESS"
      },
      evidence: [
        {
          kind: "prSource",
          verified: true,
          ambiguous: false,
          sha,
          repository: "example/project",
          testedSha: "b".repeat(40)
        }
      ]
    }
  ],
  builds: 51,
  requests: 1,
  issues: [],
  jobs: 1,
  cancelled: false,
  ambiguousPrefixes: [],
  ambiguousRepositories: []
};
const tick = () => new Promise((resolve) => setImmediate(resolve));
function input() {
  return inputs[inputs.length - 1];
}
async function choose(label: string) {
  input().choose(label);
  await tick();
}
const show = vi.fn();
const preview = vi.fn(async () => ({ truncated: false }));
const current = vi.fn();
const revision = vi.fn();
const scopeJob = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  workspace.isTrusted = true;
  inputs.length = 0;
  search.mockResolvedValue(result);
  current.mockReturnValue(true);
  revision.mockReturnValue(0);
  scopeJob.mockResolvedValue({ environment: env, entry: { url: jobUrl } });
  suggestions.mockResolvedValue({
    repositories: ["example/project"],
    jobUrl,
    branchName: "main",
    repositoryLabel: "project",
    commits: [{ head: true, sha, subject: "Fix dashboard" }],
    link: { environment: env, multibranchFolderUrl: folder }
  });
  const palette = new PaletteTargets({
    store: {
      isCurrentController: current,
      getAuthConfigRevision: revision,
      getSignInRequirement: async () => "none"
    }
  } as unknown as ConstructorParameters<typeof PaletteTargets>[0]);
  palette.environments = async () => [env];
  palette.job = scopeJob;
  palette.environment = async () => env;
  registerCommitSearchCommand(
    { subscriptions: [] } as unknown as ExtensionContext,
    {
      palette,
      followedBuildActions: { showBuildDetails: show, previewLog: preview }
    } as unknown as Parameters<typeof registerCommitSearchCommand>[1]
  );
});

describe("Find Build by Git Commit", () => {
  it.each(["View Build Details", "Preview Log", "Open in Jenkins", "Copy Jenkins Link"])(
    "opens %s on the selected run",
    async (action) => {
      const done = invoke();
      await tick();
      expect(input().items[0].description).toBe("Fix dashboard");
      await choose("HEAD");
      expect(
        input()
          .items.slice(0, 2)
          .map((item) => item.description)
      ).toEqual(["Current branch", "Linked multibranch pipeline"]);
      await choose("main");
      expect(search.mock.calls[0][0]).toMatchObject({
        sha,
        scope: { kind: "job", url: jobUrl, branch: "main" },
        repositories: ["example/project"]
      });
      const row = input().items.find((item) => item.label.includes("#12"));
      expect(row?.description).toMatch(/CI.*main.*SUCCESS/);
      expect(row?.detail).toContain(`Pull request source · ${sha}`);
      await choose("#12");
      await choose(action);
      await done;
      if (action === "View Build Details" || action === "Preview Log")
        expect(action === "View Build Details" ? show : preview).toHaveBeenCalledWith(
          expect.objectContaining({
            environment: env,
            buildUrl: url,
            buildNumber: 12,
            queueId: 77,
            requireQueueId: true,
            timestamp: 1234567891000,
            requireTimestamp: true,
            completion: { result: "SUCCESS" }
          })
        );
      if (action === "Open in Jenkins") expect(openExternal).toHaveBeenCalledTimes(1);
      if (action === "Copy Jenkins Link") expect(writeText).toHaveBeenCalledWith(url);
      expect(error).not.toHaveBeenCalled();
    }
  );

  it.each(["View Build Details", "Preview Log"])(
    "requires a known timestamp without a queue ID for %s",
    async (action) => {
      const match = result.matches[0];
      search.mockResolvedValueOnce({
        ...result,
        matches: [{ ...match, build: { ...match.build, queueId: undefined } }]
      });
      const done = invoke();
      await tick();
      await choose("HEAD");
      await choose("main");
      await choose("#12");
      await choose(action);
      await done;
      expect(action === "View Build Details" ? show : preview).toHaveBeenCalledWith(
        expect.objectContaining({
          timestamp: 1234567891000,
          requireTimestamp: true,
          completion: { result: "SUCCESS" }
        })
      );
    }
  );

  it.each([
    ["Choose Job", "job"],
    ["Choose Multibranch", "multibranch"],
    ["Search Jenkins Environment", "environment"]
  ])("validates manually entered SHA for %s", async (label, kind) => {
    workspace.isTrusted = false;
    suggestions.mockResolvedValue({ commits: [], repositories: [] });
    if (kind !== "environment")
      scopeJob.mockImplementationOnce(async (_, options) => {
        expect(options.discoveryBudget.reserveRequest()).toBe(true);
        return { environment: env, entry: { url: jobUrl } };
      });
    const done = invoke();
    await tick();
    input().value = "bad";
    input().accept.fire();
    expect(input().validationMessage).toContain("hexadecimal");
    input().value = " ABC1234 ";
    input().accept.fire();
    await tick();
    await choose(label);
    expect(search.mock.calls[0][0]).toMatchObject({
      scope: { kind },
      sha: "abc1234",
      discoveryRequests: kind === "environment" ? 0 : 1
    });
    input().hide();
    await done;
    expect(show).not.toHaveBeenCalled();
  });

  it("rejects a withdrawn result selected before the next picker repaint", async () => {
    let withdraw!: () => void;
    search.mockImplementationOnce(async ({ signal }, _, publish) => {
      publish?.(result);
      withdraw = () => publish?.({ ...result, matches: [] });
      await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
      return { ...result, matches: [], cancelled: true };
    });
    const done = invoke();
    await tick();
    await choose("HEAD");
    await choose("main");
    await vi.waitFor(() =>
      expect(input().items.some((row) => row.label.includes("#12"))).toBe(true)
    );
    withdraw();
    await choose("#12");
    await done;
    expect(error).toHaveBeenCalledWith(expect.stringContaining("changed during the search"));
    expect(show).not.toHaveBeenCalled();
  });
  it("shows progressive results, stops in-flight work, retains evidence and supports Back", async () => {
    search.mockImplementationOnce(async ({ signal }, _deps, publish) => {
      publish?.({
        ...result,
        issues: ["Request limit reached."],
        ambiguousPrefixes: [sha, "abc1234".padEnd(40, "b")],
        ambiguousRepositories: ["team/app", "fork/app"]
      });
      await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
      return { ...result, cancelled: true };
    });
    const done = invoke();
    await tick();
    await choose("HEAD");
    await choose("main");
    await vi.waitFor(() =>
      expect(input().items.some((row) => row.label.includes("#12"))).toBe(true)
    );
    expect(input().busy).toBe(true);
    await choose("Stop Search");
    expect(search.mock.calls[0][0].signal.aborted).toBe(true);
    const labels = input()
      .items.map((row) => row.label)
      .join(" ");
    expect(labels).toMatch(
      /Ambiguous prefix.*Ambiguous repository.*Search stopped.*Request limit reached/
    );
    await choose("#12");
    input().button.fire(back);
    await tick();
    expect(search).toHaveBeenCalledTimes(1);
    expect(input().items.some((row) => row.label.includes("#12"))).toBe(true);
    input().hide();
    await done;
  });

  it("searches a manually entered commit in the linked pipeline and retains the preferred job", async () => {
    const done = invoke();
    await tick();
    await choose("Enter Git Commit SHA");
    input().value = "DEADBEEF";
    input().accept.fire();
    await tick();
    const folderRow = input().items.find(
      (row) => row.description === "Linked multibranch pipeline"
    );
    if (!folderRow) throw new Error("No linked pipeline");
    input().selectedItems = [folderRow];
    input().accept.fire();
    await tick();
    expect(search.mock.calls.at(-1)?.[0]).toMatchObject({
      sha: "deadbeef",
      scope: { kind: "multibranch", url: folder, preferredJobUrl: jobUrl }
    });
    input().hide();
    await done;
  });

  it("keeps manual entry available when Git fails and cancels on dismissal", async () => {
    suggestions.mockRejectedValueOnce(new Error("Git unavailable"));
    search.mockImplementationOnce(async ({ signal }) => {
      await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
      return { ...result, cancelled: true };
    });
    const done = invoke();
    await tick();
    await choose("Enter Git Commit SHA");
    input().value = sha;
    input().accept.fire();
    await tick();
    await choose("Search Jenkins Environment");
    input().hide();
    await done;
    expect(search.mock.calls[0][0].signal.aborted).toBe(true);
    expect(error).not.toHaveBeenCalled();
  });

  it("reports incomplete empty results and retries from the same search", async () => {
    search.mockResolvedValueOnce({ ...result, matches: [], issues: ["History unavailable."] });
    const done = invoke();
    await tick();
    await choose("HEAD");
    await choose("main");
    expect(
      input()
        .items.map((row) => row.label)
        .join(" ")
    ).toMatch(/No matching.*Incomplete.*History unavailable/);
    await choose("Refresh");
    expect(search).toHaveBeenCalledTimes(2);
    await choose("#12");
    revision.mockReturnValue(1);
    await choose("Copy Jenkins Link");
    await done;
    expect(writeText).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalled();
  });
});
