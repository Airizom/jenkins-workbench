import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BuildActionTarget } from "../src/commands/build/BuildCommandTargets";
import { HistoryService } from "../src/history/HistoryService";
import { JenkinsBuildsApi } from "../src/jenkins/client/JenkinsBuildsApi";
import { JenkinsBuildDataOperations } from "../src/jenkins/data/JenkinsBuildDataOperations";
import type { JenkinsDataRuntimeContext } from "../src/jenkins/data/JenkinsDataRuntimeContext";
import type { JenkinsDataService } from "../src/jenkins/JenkinsDataService";
import type { JenkinsEnvironmentRef } from "../src/jenkins/JenkinsEnvironmentRef";
import type { JenkinsBuild } from "../src/jenkins/types";
import type { BuildTreeItem } from "../src/tree/TreeItems";
import { createJenkinsClientContext } from "./helpers/jenkinsClientContext";
import * as shim from "./helpers/vscodeStub";

const showInformationMessage = vi.fn();
const showErrorMessage = vi.fn();
const createQuickPick = vi.fn();
vi.doMock("vscode", () => ({
  ...shim,
  QuickPickItemKind: { Separator: -1 },
  window: { showInformationMessage, showErrorMessage, createQuickPick }
}));
const { compareWithBuild } = await import("../src/commands/build/BuildComparisonHandlers");

const { BuildComparisonWorkflow, BuildComparisonSelection } = await import(
  "../src/commands/build/BuildComparisonWorkflow"
);
const { PaletteTargets } = await import("../src/commands/palette/PaletteTargets");
function workflow(
  data: Pick<JenkinsDataService, "getBuildsForJob">,
  launcher: { show: () => Promise<void> },
  history: HistoryService
) {
  return new BuildComparisonWorkflow(
    new BuildComparisonSelection(
      new PaletteTargets({ data, history, store: { isCurrentController: () => true } } as never)
    ),
    { ...launcher, beginSelection: () => new AbortController() }
  );
}

const environment: JenkinsEnvironmentRef = {
  environmentId: "env",
  scope: "workspace",
  url: "https://example.com/jenkins/"
};
const jobUrl = `${environment.url}job/folder/job/topic%252Fbranch/`;
const build = (number: number, result = "SUCCESS"): JenkinsBuild => ({
  number,
  url: `${jobUrl}${number}/`,
  building: false,
  result
});
const page = (start: number, count = 100) =>
  Array.from({ length: count }, (_, i) => build(start - i));
const target: BuildActionTarget = {
  environment,
  jobUrl,
  buildNumber: 120,
  buildUrl: build(120).url,
  label: "#120",
  isBuilding: false,
  sourceUrlKind: "configured"
};

function setup(...pages: JenkinsBuild[][]) {
  const getBuildsForJob = vi.fn<JenkinsDataService["getBuildsForJob"]>(
    async () => pages.shift() ?? []
  );
  const data = { getBuildsForJob };
  const history = new HistoryService(data as unknown as JenkinsDataService);
  const launcher = { show: vi.fn(async () => {}) };
  const run = (
    mode: "previous" | "successful" | "pick",
    selection = target,
    signal?: AbortSignal
  ) => workflow(data, launcher, history).open(selection, mode, () => true, signal);
  return { data, getBuildsForJob, history, launcher, run };
}

function picker(onShow?: () => void) {
  const accept = new shim.EventEmitter<void>();
  const hide = new shim.EventEmitter<void>();
  const quickPick = {
    items: [] as { label: string; value?: { buildUrl?: string } }[],
    activeItems: [],
    onDidTriggerButton: new shim.EventEmitter<unknown>().event,
    selectedItems: [] as { label: string; buildUrl?: string }[],
    onDidAccept: accept.event,
    onDidHide: hide.event,
    hide: vi.fn(),
    dispose: vi.fn(),
    show:
      onShow ??
      (() =>
        setTimeout(() => {
          quickPick.selectedItems = quickPick.items
            .filter((row) => row.value?.buildUrl)
            .slice(0, 1);
          accept.fire();
        }, 0))
  };
  createQuickPick.mockReturnValue(quickPick);
  return { quickPick, hide };
}

beforeEach(() => vi.clearAllMocks());

describe("build comparisons", () => {
  it("keeps target evidence acquired by the panel during the comparison search", async () => {
    const { data, history, launcher } = setup([build(119)]);
    const active = Object.assign(() => true, { evidence: { buildNumber: 120, queueId: 54 } });
    await workflow(data, launcher, history).open(target, "previous", active);
    expect(launcher.show).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedRuns: new Map([
          [
            build(119).url,
            { buildNumber: 119, queueId: undefined, completion: { result: "SUCCESS" } }
          ],
          [target.buildUrl, { buildNumber: 120, queueId: 54, completion: { result: undefined } }]
        ])
      })
    );
  });
  it("retains the source identity when a later page fails", async () => {
    const { data, history, launcher, getBuildsForJob } = setup();
    getBuildsForJob
      .mockResolvedValueOnce(page(120).map((b) => ({ ...b, result: "FAILURE", queueId: 54 })))
      .mockRejectedValueOnce(new Error("offline"));
    const active = vi.fn(() => true);
    await workflow(data, launcher, history).open(target, "successful", active);
    expect(active).toHaveBeenCalledWith(expect.objectContaining({ number: 120, queueId: 54 }));
    expect(showErrorMessage).toHaveBeenCalledWith(
      expect.stringContaining("offline"),
      "Choose Another Build…"
    );
  });
  it("reports the target queue even when no baseline exists", async () => {
    const { data, history, launcher } = setup([{ ...build(120), queueId: 54 }]);
    const active = vi.fn(() => true);
    await workflow(data, launcher, history).open(target, "successful", active);
    expect(active).toHaveBeenCalledWith(expect.objectContaining({ number: 120, queueId: 54 }));
    expect(launcher.show).not.toHaveBeenCalled();
  });
  it("passes both queue identities learned during search to the actual comparison", async () => {
    const { run, launcher } = setup([
      { ...build(120), queueId: 54 },
      { ...build(119), queueId: 53 }
    ]);
    await run("previous");
    expect(launcher.show).toHaveBeenCalledWith(
      expect.objectContaining({
        expectedRuns: new Map([
          [build(119).url, { buildNumber: 119, queueId: 53, completion: { result: "SUCCESS" } }],
          [build(120).url, { buildNumber: 120, queueId: 54, completion: { result: "SUCCESS" } }]
        ])
      })
    );
  });
  it("rejects a reused target number observed in summary history", async () => {
    const { run, launcher } = setup([{ ...build(120), queueId: 55 }, build(119)]);
    await run("previous", { ...target, queueId: 54 });
    expect(launcher.show).not.toHaveBeenCalled();
    expect(showErrorMessage).toHaveBeenCalledWith(
      expect.stringContaining("different or running target")
    );
  });
  it("pages past the latest 100 for the highest earlier completed build, using summaries only", async () => {
    const { run, launcher, getBuildsForJob } = setup(page(239), [
      build(124),
      build(120),
      { ...build(119), building: true },
      { ...build(118), result: undefined },
      build(115),
      build(117, "ABORTED"),
      build(116)
    ]);
    await run("previous");
    expect(getBuildsForJob).toHaveBeenCalledTimes(2);
    for (const offset of [0, 100]) {
      expect(getBuildsForJob).toHaveBeenCalledWith(environment, jobUrl, 100, {
        offset,
        detailLevel: "summary",
        bypassCache: true,
        requireHistoryPage: true,
        signal: expect.any(AbortSignal)
      });
    }
    expect(launcher.show).toHaveBeenCalledWith({
      expectedRuns: expect.any(Map),
      environment,
      baselineBuildUrl: build(117).url,
      targetBuildUrl: target.buildUrl,
      label: target.label
    });
  });

  it("finds the most recent earlier SUCCESS, never the current success, a newer run or an unstable run", async () => {
    const { run, launcher, getBuildsForJob } = setup([
      build(140),
      build(120),
      build(119, "UNSTABLE"),
      build(118, "FAILURE"),
      build(116),
      build(117),
      ...page(115, 94)
    ]);
    await run("successful");
    expect(getBuildsForJob).toHaveBeenCalledTimes(1);
    expect(launcher.show).toHaveBeenCalledWith(
      expect.objectContaining({ baselineBuildUrl: build(117).url })
    );
  });

  it("skips conflicting jobs and numbers and translates proxy-internal reports", async () => {
    const { run, launcher } = setup([
      { ...build(119), url: `${environment.url}job/other/119/` },
      { ...build(118), url: build(120).url },
      { ...build(117), url: "https://private.example/job/folder/job/topic%252Fbranch/117/" }
    ]);
    await run("previous");
    expect(launcher.show).toHaveBeenCalledWith(
      expect.objectContaining({ baselineBuildUrl: build(117).url })
    );
  });

  it("uses the panel's configured view URL while accepting a classic job alias", async () => {
    const viewJob = jobUrl.replace("job/folder", "view/Team/job/folder");
    const view = { ...target, jobUrl: viewJob, buildUrl: `${viewJob}120/` };
    const { run, launcher, getBuildsForJob } = setup([build(119)]);
    await run("previous", view);
    expect(getBuildsForJob.mock.calls[0][1]).toBe(viewJob);
    expect(launcher.show).toHaveBeenCalledWith({
      expectedRuns: expect.any(Map),
      environment,
      baselineBuildUrl: build(119).url,
      targetBuildUrl: view.buildUrl,
      label: view.label
    });
  });

  it("keeps searching past a full page of earlier failures for a successful baseline", async () => {
    const { run, launcher, getBuildsForJob } = setup(
      page(119).map((item) => ({ ...item, result: "FAILURE" })),
      [build(19)]
    );
    await run("successful");
    expect(getBuildsForJob.mock.calls.map((call) => call[3]?.offset)).toEqual([0, 100]);
    expect(launcher.show).toHaveBeenCalledWith(
      expect.objectContaining({ baselineBuildUrl: build(19).url })
    );
  });

  it("uses a literal build zero endpoint only on the selected controller", async () => {
    const { run, launcher } = setup([
      { ...build(0), url: "https://other.example/job/demo/0/" },
      build(0)
    ]);
    await run("previous");
    expect(launcher.show).toHaveBeenCalledWith(
      expect.objectContaining({ baselineBuildUrl: build(0).url })
    );
  });

  it("offers a complete page beyond 40 and retains manual entry", async () => {
    const { quickPick } = picker();
    const { run, launcher, getBuildsForJob } = setup(page(119));
    await run("pick");
    expect(getBuildsForJob).toHaveBeenCalledTimes(1);
    expect(quickPick.items.filter((item) => item.value?.buildUrl)).toHaveLength(100);
    for (const label of [
      "Suggested Baselines",
      "Load More Builds",
      "Enter Build Number",
      "Paste Build URL"
    ])
      expect(quickPick.items.some((item) => item.label.includes(label))).toBe(true);
    expect(quickPick.dispose).toHaveBeenCalledOnce();
    expect(launcher.show).toHaveBeenCalledWith(
      expect.objectContaining({ baselineBuildUrl: build(119).url })
    );
  });

  it("retains the tree command picker and canonicalizes both endpoints", async () => {
    picker();
    const { data, history, launcher } = setup([build(119)]);
    await compareWithBuild(workflow(data, launcher, history), {
      ...target,
      buildUrl: "https://private.example/job/folder/job/topic%252Fbranch/120/"
    } as BuildTreeItem);
    expect(launcher.show).toHaveBeenCalledWith({
      expectedRuns: expect.any(Map),
      environment,
      baselineBuildUrl: build(119).url,
      targetBuildUrl: target.buildUrl,
      label: "#120"
    });
  });

  it("rejects mismatched run numbers before requesting history", async () => {
    const { run, getBuildsForJob, launcher } = setup();
    await run("pick", { ...target, buildNumber: 119 });
    expect(getBuildsForJob).not.toHaveBeenCalled();
    expect(launcher.show).not.toHaveBeenCalled();
    expect(showErrorMessage).toHaveBeenCalledWith(expect.stringContaining("Jenkins job"));
  });

  it("rejects a running target before requesting any history", async () => {
    const { run, getBuildsForJob, launcher } = setup();
    await run("pick", { ...target, isBuilding: true });
    expect(getBuildsForJob).not.toHaveBeenCalled();
    expect(launcher.show).not.toHaveBeenCalled();
    expect(showErrorMessage).toHaveBeenCalledWith(expect.stringContaining("completed"));
  });

  it("distinguishes an exhausted search from the 500-entry bound and malformed pages", async () => {
    const exhausted = setup([build(120), build(115, "FAILURE")]);
    await exhausted.run("successful");
    expect(showInformationMessage).toHaveBeenLastCalledWith(
      expect.stringContaining("No earlier successful build was found"),
      "Choose Another Build…"
    );
    const bounded = setup(...Array.from({ length: 5 }, (_, i) => page(650 - i * 100)));
    await bounded.run("previous");
    expect(bounded.getBuildsForJob.mock.calls.map((call) => call[3]?.offset)).toEqual([
      0, 100, 200, 300, 400
    ]);
    expect(showInformationMessage).toHaveBeenLastCalledWith(
      expect.stringContaining("500"),
      "Choose Another Build…"
    );
    const malformed = setup([{ ...build(117), building: undefined }]);
    await malformed.run("previous");
    expect(showInformationMessage).toHaveBeenLastCalledWith(
      expect.stringContaining("incomplete"),
      "Choose Another Build…"
    );
    for (const test of [exhausted, bounded, malformed])
      expect(test.launcher.show).not.toHaveBeenCalled();
  });

  it("reports an unavailable allBuilds collection, preserving the signal through the data layer", async () => {
    const abort = new AbortController();
    const requests: string[] = [];
    const client = new JenkinsBuildsApi(
      createJenkinsClientContext({
        requestJson: async <T>(url: string, options?: { signal?: AbortSignal }) => {
          requests.push(url);
          expect(options?.signal).toBeInstanceOf(AbortSignal);
          return { builds: [] } as T;
        }
      })
    );
    const data = new JenkinsBuildDataOperations({
      getClient: async () => client
    } as unknown as JenkinsDataRuntimeContext);
    const { history, launcher } = setup();
    await workflow(data, launcher, history).open(target, "previous", () => true, abort.signal);
    expect(showErrorMessage).toHaveBeenCalledWith(
      expect.stringContaining("missing allBuilds"),
      "Choose Another Build…"
    );
    expect(showInformationMessage).not.toHaveBeenCalled();
    const tree = new URL(requests[0]).searchParams.get("tree");
    expect(tree).toMatch(/^allBuilds\[.*\]\{0,100\}$/);
    expect(tree).not.toMatch(/actions|parameters|changeSets|description/);
    expect(launcher.show).not.toHaveBeenCalled();
  });

  it("reuses the automatic search when recovering with manual selection", async () => {
    picker();
    const { run, launcher, getBuildsForJob } = setup([build(119, "FAILURE")]);
    showInformationMessage.mockResolvedValueOnce("Choose Another Build…");
    await run("successful");
    expect(getBuildsForJob).toHaveBeenCalledTimes(1);
    expect(launcher.show).toHaveBeenCalledWith(
      expect.objectContaining({ baselineBuildUrl: build(119).url })
    );
  });

  it("reports one API error and does not launch", async () => {
    const { run, getBuildsForJob, launcher } = setup();
    getBuildsForJob.mockRejectedValueOnce(new Error("denied"));
    await run("previous");
    expect(showErrorMessage).toHaveBeenCalledOnce();
    expect(showErrorMessage).toHaveBeenCalledWith(
      expect.stringContaining("denied"),
      "Choose Another Build…"
    );
    expect(launcher.show).not.toHaveBeenCalled();
  });

  it("drops pending history on invalidation without another request or error", async () => {
    const { run, history, getBuildsForJob, launcher } = setup();
    getBuildsForJob.mockImplementationOnce(async () => {
      history.invalidate();
      return page(229);
    });
    await run("previous");
    expect(getBuildsForJob).toHaveBeenCalledTimes(1);
    expect(launcher.show).not.toHaveBeenCalled();
    expect(showErrorMessage).not.toHaveBeenCalled();
  });

  it.each(["cancel", "navigate"])("disposes the picker on %s without launching", async (choice) => {
    const abort = new AbortController();
    const { quickPick, hide } = picker(() => (choice === "cancel" ? hide.fire() : abort.abort()));
    const { run, launcher } = setup([build(119)]);
    await run("pick", target, abort.signal);
    expect(launcher.show).not.toHaveBeenCalled();
    expect(quickPick.dispose).toHaveBeenCalledOnce();
    expect(showErrorMessage).not.toHaveBeenCalled();
  });
});
