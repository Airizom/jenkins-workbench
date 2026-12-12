import * as vscode from "vscode";
import type { CurrentBranchState } from "../currentBranch/CurrentBranchTypes";
import type { CurrentBranchWorkflowService } from "../currentBranch/CurrentBranchWorkflowService";
import { resolveExactJobUrlForEnvironment } from "../jenkins/urls";
import {
  copyJenkinsLink,
  copyWorkbenchLink,
  type ShareLinkTarget
} from "../services/links/BuildShareLinks";
import { BuildTreeItem, JobTreeItem, type PipelineTreeItem } from "../tree/TreeItems";
import { treeBuildActionTarget } from "./build/BuildCommandTargets";
import {
  type BuildNumberContext,
  classifyOpenBuildInput,
  copyBuildOrJobLink,
  type OpenBuildDependencies,
  openBuild,
  openBuildByNumber
} from "./build/BuildLinkHandlers";
import { pickBuild, pickBuildJob } from "./palette/BuildPicker";
import type { PaletteTargets } from "./palette/PaletteTargets";

export interface BuildLinkCommandDependencies
  extends Omit<OpenBuildDependencies, "resolveCurrentBranchJob"> {
  currentBranchWorkflowService: CurrentBranchWorkflowService;
}

export function registerBuildLinkCommands(
  context: vscode.ExtensionContext,
  dependencies: BuildLinkCommandDependencies,
  palette?: PaletteTargets
): void {
  const { currentBranchWorkflowService, ...rest } = dependencies;
  const openDependencies: OpenBuildDependencies = {
    ...rest,
    pickReference: palette
      ? (prompt, initial, context) =>
          palette.run("Open Build by URL or Number", async (flow) => {
            const text = await flow.input(
              "reference",
              prompt,
              (value) => {
                const ref = classifyOpenBuildInput(value);
                return ref.kind === "invalid" ? ref.message : undefined;
              },
              initial
            );
            const job =
              classifyOpenBuildInput(text).kind === "number"
                ? (context ?? (await pickBuildJob(palette, flow)))
                : undefined;
            if (job && !palette.current(job.environment))
              throw new Error("The Jenkins environment changed. Choose a job again.");
            return { text, job };
          })
      : undefined,
    resolveCurrentBranchJob: () => {
      const rows = palette?.selection() ?? [];
      const item = rows.length === 1 ? rows[0] : undefined;
      const job =
        item instanceof BuildTreeItem
          ? treeBuildActionTarget(item)
          : item instanceof JobTreeItem
            ? item
            : undefined;
      if (job?.jobUrl && palette?.current(job.environment)) {
        const jobUrl = resolveExactJobUrlForEnvironment(
          job.environment.url,
          job.jobUrl,
          "comparison"
        );
        if (jobUrl) return { environment: job.environment, jobUrl, source: "selected job" };
      }
      return resolveCurrentBranchJob(currentBranchWorkflowService.getCachedState());
    }
  };
  const { currentBuild } = dependencies;
  const copy = async (
    kind: "jenkins" | "workbench",
    item?: BuildTreeItem | JobTreeItem | PipelineTreeItem
  ) => {
    if (
      item !== undefined &&
      (!item ||
        typeof item !== "object" ||
        !item.environment?.url ||
        ("buildUrl" in item ? typeof item.buildUrl !== "string" : typeof item.jobUrl !== "string"))
    )
      return;
    if (item !== undefined || !palette || currentBuild.getCurrentBuild())
      return copyBuildOrJobLink(kind, currentBuild, item);
    const target = await palette.run<ShareLinkTarget>(
      kind === "jenkins" ? "Copy Jenkins Link" : "Copy Workbench Link",
      async (flow) => {
        const choice = await flow.pick("link-kind", "Choose a link target", async () => [
          { label: "Job or Pipeline", value: "job" },
          { label: "Build", value: "build" }
        ]);
        if (choice === "job") {
          const job = await pickBuildJob(palette, flow);
          return { kind: "job", url: job.jobUrl, environmentUrl: job.environment.url };
        }
        const build = await pickBuild(palette, flow);
        return { kind: "build", url: build.buildUrl, environmentUrl: build.environment.url };
      }
    );
    if (target) await (kind === "jenkins" ? copyJenkinsLink(target) : copyWorkbenchLink(target));
  };
  context.subscriptions.push(
    vscode.commands.registerCommand("jenkinsWorkbench.openBuild", () =>
      openBuild(openDependencies)
    ),
    vscode.commands.registerCommand(
      "jenkinsWorkbench.openBuildByNumber",
      (item?: JobTreeItem | PipelineTreeItem) => openBuildByNumber(openDependencies, item)
    ),
    vscode.commands.registerCommand(
      "jenkinsWorkbench.copyJenkinsLink",
      (item?: BuildTreeItem | JobTreeItem | PipelineTreeItem) => copy("jenkins", item)
    ),
    vscode.commands.registerCommand(
      "jenkinsWorkbench.copyWorkbenchLink",
      (item?: BuildTreeItem | JobTreeItem | PipelineTreeItem) => copy("workbench", item)
    )
  );
}

/**
 * Uses the already-resolved current-branch job, so opening the prompt never waits on Git or Jenkins.
 * Ambiguous or unlinked repositories have no matched state and are skipped.
 */
export function resolveCurrentBranchJob(state: CurrentBranchState): BuildNumberContext | undefined {
  if (state.kind !== "matched") {
    return undefined;
  }
  return { environment: state.environment, jobUrl: state.jobUrl, source: "current branch" };
}
