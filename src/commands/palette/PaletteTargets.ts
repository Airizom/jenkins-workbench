import * as vscode from "vscode";
import type { ExtensionTokenMap } from "../../extension/container/ExtensionTokenMap";
import { getExtensionConfiguration, getTreeActivityOptions } from "../../extension/ExtensionConfig";
import {
  formatEnvironmentDisplayName,
  formatEnvironmentLabel
} from "../../jenkins/EnvironmentLabels";
import {
  type JenkinsEnvironmentRef,
  toJenkinsEnvironmentRef
} from "../../jenkins/JenkinsEnvironmentRef";
import { resolveExactJobUrlForEnvironment } from "../../jenkins/urls";
import { BuildDetailsPanel } from "../../panels/BuildDetailsPanel";
import { NodeDetailsPanel } from "../../panels/NodeDetailsPanel";
import { BuildTreeItem, JenkinsFolderTreeItem, JobTreeItem } from "../../tree/TreeItems";
import {
  type JenkinsJobPickerOptions,
  type JenkinsJobSelection,
  JOB_PAGE_SIZE,
  type JobHints,
  type JobOption,
  jobKey,
  searchJobs
} from "../../ui/JenkinsJobPicker";
import { type Choice, PickerFlow, selectionError } from "../../ui/PickerFlow";
import { treeBuildActionTarget } from "../build/BuildCommandTargets";

export function createEnvironmentLookup(environments: JenkinsEnvironmentRef[]) {
  const index = new Map<string, JenkinsEnvironmentRef>();
  for (const env of environments) {
    const key = `${env.scope}:${env.environmentId}`;
    if (!index.has(key)) index.set(key, env);
  }
  return (entry: { scope: string; environmentId: string }) =>
    index.get(`${entry.scope}:${entry.environmentId}`);
}

interface Dependencies {
  data: ExtensionTokenMap["dataService"];
  store: ExtensionTokenMap["environmentStore"];
  watches: ExtensionTokenMap["watchStore"];
  pins: ExtensionTokenMap["pinStore"];
  branch: ExtensionTokenMap["currentBranchWorkflowService"];
  history: ExtensionTokenMap["historyService"];
  pending: ExtensionTokenMap["pendingInputCoordinator"];
  tracker: ExtensionTokenMap["buildCompletionTracker"];
  tailer: ExtensionTokenMap["buildLogTailer"];
  urls: ExtensionTokenMap["environmentUrlResolver"];
  tree: Pick<ExtensionTokenMap["treeView"], "selection" | "visible">;
}

export class PaletteTargets implements vscode.Disposable {
  private flow?: PickerFlow;
  constructor(private readonly deps: Dependencies) {}
  get data() {
    return this.deps.data;
  }
  get store() {
    return this.deps.store;
  }
  get watches() {
    return this.deps.watches;
  }
  get pins() {
    return this.deps.pins;
  }
  get branch() {
    return this.deps.branch;
  }
  get history() {
    return this.deps.history;
  }
  get pending() {
    return this.deps.pending;
  }
  get tracker() {
    return this.deps.tracker;
  }
  get tailer() {
    return this.deps.tailer;
  }
  get urls() {
    return this.deps.urls;
  }
  get activityOptions() {
    return getTreeActivityOptions(getExtensionConfiguration());
  }
  selection() {
    return this.deps.tree.visible ? this.deps.tree.selection : [];
  }
  current(env: JenkinsEnvironmentRef) {
    return this.store.isCurrentController(env.scope, env.environmentId, env.url);
  }
  activeBuild() {
    const target = BuildDetailsPanel.activeTarget();
    return target && this.current(target.environment) ? target : undefined;
  }
  activeNode() {
    const target = NodeDetailsPanel.activeTarget();
    return target && this.current(target.environment) ? target : undefined;
  }
  dispose() {
    this.flow?.dispose();
  }

  async run<T>(
    title: string,
    select: (flow: PickerFlow) => Promise<T | undefined>,
    signal?: AbortSignal
  ): Promise<T | undefined> {
    if (signal?.aborted) return;
    this.flow?.dispose();
    const flow = new PickerFlow(`Jenkins: ${title}`);
    const cancel = () => flow.dispose();
    signal?.addEventListener("abort", cancel, { once: true });
    this.flow = flow;
    try {
      return await flow.run(select);
    } catch (error) {
      if (!flow.signal.aborted)
        void vscode.window.showErrorMessage(`${title}: ${selectionError(error)}`);
      return undefined;
    } finally {
      signal?.removeEventListener("abort", cancel);
      if (this.flow === flow) this.flow = undefined;
      flow.dispose();
    }
  }

  async environments() {
    const flow = this.flow;
    const available = (await this.store.listEnvironmentsWithScope()).map(toJenkinsEnvironmentRef);
    const ready = await Promise.all(
      available.map(
        async (env) =>
          (await this.store.getSignInRequirement(env.scope, env.environmentId)) === "none" &&
          this.current(env)
      )
    );
    if (flow?.signal.aborted) return [];
    const environments = available.filter((_, index) => ready[index]);
    if (!available.length) {
      this.recover("No Jenkins environments are configured.", "Add Environment", "addEnvironment");
    } else if (available.length !== environments.length) {
      const missing = available
        .filter((_, index) => !ready[index])
        .map(formatEnvironmentDisplayName);
      this.recover(`Sign in required for ${missing.join(", ")}.`, "Sign In", "signInToEnvironment");
    }
    if (!environments.length) flow?.cancel();
    return environments;
  }

  private recover(message: string, label: string, command: string) {
    const owner = this.flow;
    void vscode.window.showInformationMessage(message, label).then(async (action) => {
      if (action === label) {
        owner?.dispose();
        await vscode.commands.executeCommand(`jenkinsWorkbench.${command}`);
      }
    });
  }

  async environment(flow: PickerFlow, filter?: (env: JenkinsEnvironmentRef) => boolean) {
    const available = (await this.environments()).filter((env) => !filter || filter(env));
    if (!available.length) throw new Error("No eligible Jenkins environments were found.");
    if (available.length === 1) return available[0];
    const selected = this.selection()[0];
    const hint =
      this.activeNode()?.environment ??
      this.activeBuild()?.environment ??
      (selected && "environment" in selected ? selected.environment : undefined);
    const env = await flow.pick("environment", "Select a Jenkins environment", async () =>
      available
        .map((value) => ({
          label: formatEnvironmentDisplayName(value),
          description: value.scope,
          detail: formatEnvironmentLabel(value.url),
          value,
          suggested: hint?.environmentId === value.environmentId && hint.scope === value.scope
        }))
        .sort((a, b) => Number(b.suggested) - Number(a.suggested))
    );
    if (!this.current(env))
      throw new Error("The selected Jenkins environment changed. Select it again.");
    return env;
  }

  async job(flow: PickerFlow, options: JenkinsJobPickerOptions = {}): Promise<JenkinsJobSelection> {
    const [job] = await this.selectJobs(flow, options, false);
    return job;
  }
  jobs(flow: PickerFlow, options: JenkinsJobPickerOptions = {}) {
    return this.selectJobs(flow, options, true);
  }

  private async selectJobs(flow: PickerFlow, options: JenkinsJobPickerOptions, many: boolean) {
    const suggestion = options.suggestion?.catch(() => undefined);
    const placeholder =
      options.placeholder ?? "Search jobs and pipelines across Jenkins environments";
    const empty = options.noResultsMessage ?? "No eligible Jenkins jobs were found.";
    let limit = JOB_PAGE_SIZE;
    for (;;) {
      const load = async (
        signal: AbortSignal,
        publish: (rows: Choice<JobOption>[]) => void,
        refresh: boolean
      ): Promise<Choice<JobOption>[]> => {
        const environments = await this.environments();
        if (signal.aborted) return [];
        const hints = await this.hints(environments, options.multibranch, !!suggestion);
        if (signal.aborted) return [];
        return searchJobs({
          data: this.data,
          environments,
          signal,
          hints,
          refresh,
          limit,
          publish,
          options: { ...options, suggestion }
        });
      };
      const key = `jobs:${limit}`;
      const choices = many
        ? await flow.many(key, placeholder, load, empty)
        : [await flow.pick(key, placeholder, load, empty)];
      const selected = choices.filter((choice) => typeof choice !== "string");
      if (selected.length && choices.length !== selected.length)
        throw new Error("Choose Load More or Retry separately from jobs.");
      if (selected.length)
        return selected.map(({ environment, entry, aliases }) => {
          const url = resolveExactJobUrlForEnvironment(environment.url, entry.url, "comparison");
          if (!url || !this.current(environment))
            throw new Error(
              "The selected Jenkins job is no longer accessible. Refresh and try again."
            );
          return {
            environment,
            entry: { ...entry, url },
            aliases: [...new Set([entry.url, ...(aliases ?? [])])]
          };
        });
      if (choices.includes("more")) limit += JOB_PAGE_SIZE;
    }
  }

  private addSelectionHints(
    multibranch: boolean,
    add: (env: JenkinsEnvironmentRef, url: string, reason: string) => void
  ) {
    for (const item of this.selection()) {
      if (multibranch && item instanceof JenkinsFolderTreeItem)
        add(item.environment, item.folderUrl, "Selected");
      if (multibranch) continue;
      if (item instanceof JobTreeItem) add(item.environment, item.jobUrl, "Selected");
      if (item instanceof BuildTreeItem) {
        const build = treeBuildActionTarget(item);
        if (build?.jobUrl) add(item.environment, build.jobUrl, "Selected build");
      }
    }
  }

  private suggestedJobs(multibranch: boolean, fileSpecific: boolean) {
    const suggested = new Map<string, string>();
    const add = (env: JenkinsEnvironmentRef, url: string, reason: string) => {
      if (this.current(env)) suggested.set(jobKey(env, url), reason);
    };
    if (!multibranch && !fileSpecific) {
      const branch = this.branch.getCachedState();
      if (branch.kind === "matched") add(branch.environment, branch.jobUrl, "Current branch");
    }
    this.addSelectionHints(multibranch, add);
    if (!multibranch) {
      const active = this.activeBuild();
      if (active?.jobUrl) add(active.environment, active.jobUrl, "Build Details");
    }
    return suggested;
  }

  private async hints(
    environments: JenkinsEnvironmentRef[],
    multibranch = false,
    fileSpecific = false
  ): Promise<JobHints> {
    const suggested = this.suggestedJobs(multibranch, fileSpecific);
    if (multibranch) return { suggested, pinned: new Set(), watched: new Set() };
    const lookup = createEnvironmentLookup(environments);
    const aliases = new Map<string, string[]>();
    const keys = (entries: { scope: string; environmentId: string; jobUrl: string }[]) =>
      new Set(
        entries.flatMap((entry) => {
          const environment = lookup(entry);
          if (!environment) return [];
          const id = jobKey(environment, entry.jobUrl);
          const urls = aliases.get(id) ?? [];
          urls.push(entry.jobUrl);
          aliases.set(id, urls);
          return [id];
        })
      );
    return {
      suggested,
      aliases,
      pinned: keys(await this.pins.listPinnedJobs()),
      watched: keys(await this.watches.listWatchedJobs())
    };
  }
}
