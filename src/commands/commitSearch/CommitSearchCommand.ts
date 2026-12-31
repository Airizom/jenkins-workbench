import * as vscode from "vscode";
import { type CommitSearchRequest, normalizeCommitQuery } from "../../commitSearch/CommitSearch";
import { type CommitSuggestions, getCommitSuggestions } from "../../commitSearch/CommitSuggestions";
import type { ExtensionTokenMap } from "../../extension/container/ExtensionTokenMap";
import {
  getCommitSearchLimits,
  getExtensionConfiguration,
  getJobSearchTuningOptions
} from "../../extension/ExtensionConfig";
import { displayEnvironment } from "../../jenkins/EnvironmentLabels";
import type { JenkinsEnvironmentRef } from "../../jenkins/JenkinsEnvironmentRef";
import { formatJobUrlLabel, resolveExactJobUrlForEnvironment } from "../../jenkins/urls";
import { copyJenkinsLink } from "../../services/links/BuildShareLinks";
import type { JenkinsJobPickerOptions } from "../../ui/JenkinsJobPicker";
import { openExternalHttpUrlWithWarning } from "../../ui/OpenExternalUrl";
import type { Choice, PickerFlow } from "../../ui/PickerFlow";
import { withActionErrorMessage } from "../CommandUtils";
import { buildTarget, requireController } from "../palette/BuildReferences";
import type { PaletteTargets } from "../palette/PaletteTargets";
import { CommitResults } from "./CommitResults";

interface Dependencies
  extends Pick<
    ExtensionTokenMap,
    "followedBuildActions" | "currentBranchRepositoryResolver" | "repositoryLinkStore"
  > {
  palette: PaletteTargets;
}

type SearchTarget = Pick<CommitSearchRequest, "environment" | "scope">;
type ScopeChoice = SearchTarget | CommitSearchRequest["scope"]["kind"];

async function pickCommit(flow: PickerFlow, suggestions: Promise<CommitSuggestions>) {
  if (vscode.workspace.isTrusted && vscode.workspace.workspaceFolders?.length) {
    const selected = await flow.pick<string>(
      "commit",
      "Choose a local commit or select Enter Git Commit SHA",
      async (_, publish) => {
        const manual = {
          label: "$(edit) Enter Git Commit SHA...",
          value: "manual",
          alwaysShow: true
        };
        publish([manual]);
        const { commits, repositoryLabel } = await suggestions;
        return [
          ...commits.map((commit) => ({
            label: `$(git-commit) ${commit.head ? "HEAD · " : ""}${commit.sha.slice(0, 12)}`,
            description: commit.subject,
            detail: [repositoryLabel, commit.sha].filter(Boolean).join(" · "),
            value: commit.sha
          })),
          manual
        ];
      }
    );
    if (selected !== "manual") return selected;
  }
  const input = await flow.input("sha", "Enter a full or abbreviated Git commit SHA", (value) =>
    normalizeCommitQuery(value) ? undefined : "Enter 7 to 64 hexadecimal characters."
  );
  return normalizeCommitQuery(input) ?? flow.cancel();
}

function linkedTarget(environment: JenkinsEnvironmentRef, hints: CommitSuggestions) {
  const link = hints.link;
  if (
    !link ||
    link.environment.scope !== environment.scope ||
    link.environment.environmentId !== environment.environmentId
  )
    return;
  const resolve = (url: string) =>
    resolveExactJobUrlForEnvironment(environment.url, url, "comparison", "configured");
  const folder = resolve(link.multibranchFolderUrl);
  if (!folder) return;
  const job = hints.jobUrl && resolve(hints.jobUrl);
  return { folder, job: job?.startsWith(folder) ? job : undefined };
}

async function pickTarget(
  flow: PickerFlow,
  palette: PaletteTargets,
  suggestions: Promise<CommitSuggestions>,
  discoveryBudget: JenkinsJobPickerOptions["discoveryBudget"]
): Promise<SearchTarget> {
  const choice = await flow.pick<ScopeChoice>(
    "scope",
    "Where should Jenkins Workbench look for this commit?",
    async (signal) => {
      const rows: Choice<ScopeChoice>[] = [];
      const hints = await suggestions;
      if (signal.aborted) return [];
      if (hints.link) {
        for (const environment of await palette.environments()) {
          const linked = linkedTarget(environment, hints);
          if (!linked) continue;
          const detail = displayEnvironment(environment);
          if (linked.job)
            rows.push({
              label: `$(git-branch) ${formatJobUrlLabel(linked.job, environment.url)}`,
              description: "Current branch",
              detail,
              value: {
                environment,
                scope: { kind: "job", url: linked.job, branch: hints.branchName }
              }
            });
          rows.push({
            label: `$(repo) ${formatJobUrlLabel(linked.folder, environment.url)}`,
            description: "Linked multibranch pipeline",
            detail,
            value: {
              environment,
              scope: {
                kind: "multibranch",
                url: linked.folder,
                preferredJobUrl: linked.job,
                branch: hints.branchName
              }
            }
          });
        }
      }
      rows.push(
        { label: "$(search) Choose Job or Branch...", value: "job" },
        { label: "$(repo) Choose Multibranch Pipeline...", value: "multibranch" },
        { label: "$(server) Search Jenkins Environment...", value: "environment" }
      );
      return rows;
    }
  );
  if (typeof choice !== "string") return choice;
  const hints = await suggestions;
  if (choice === "environment") {
    const environment = await palette.environment(flow);
    return {
      environment,
      scope: {
        kind: choice,
        preferredJobUrl: linkedTarget(environment, hints)?.job,
        branch: hints.branchName
      }
    };
  }
  const { environment, entry } = await palette.job(flow, {
    discoveryBudget,
    multibranch: choice === "multibranch",
    placeholder:
      choice === "multibranch" ? "Search multibranch pipelines" : "Search jobs and branches"
  });
  const linked = linkedTarget(environment, hints);
  return {
    environment,
    scope: {
      kind: choice,
      url: entry.url,
      preferredJobUrl: linked?.folder === entry.url ? linked.job : undefined,
      branch: choice === "multibranch" || linked?.job === entry.url ? hints.branchName : undefined
    }
  };
}

export function registerCommitSearchCommand(context: vscode.ExtensionContext, deps: Dependencies) {
  context.subscriptions.push(
    vscode.commands.registerCommand("jenkinsWorkbench.findBuildByGitCommit", () =>
      findBuildByGitCommit(deps)
    )
  );
}

async function findBuildByGitCommit({
  palette,
  followedBuildActions,
  currentBranchRepositoryResolver,
  repositoryLinkStore
}: Dependencies) {
  const results = new CommitResults();
  const limits = getCommitSearchLimits();
  let discoveryRequests = 0;
  const discoveryBudget = {
    timeoutSeconds: limits.timeoutSeconds,
    reserveRequest() {
      if (discoveryRequests >= limits.maxRequests) return false;
      discoveryRequests++;
      return true;
    }
  };
  let suggestions: Promise<CommitSuggestions> | undefined;
  const selection = await palette.run("Find Build by Git Commit", async (flow) => {
    suggestions ??= getCommitSuggestions(
      {
        repositories: currentBranchRepositoryResolver,
        links: repositoryLinkStore,
        branch: palette.branch
      },
      flow.signal
    ).catch(() => ({ commits: [], repositories: [] }));
    const sha = await pickCommit(flow, suggestions);
    const { environment, scope } = await pickTarget(flow, palette, suggestions, discoveryBudget);
    const hints = await suggestions;
    requireController(palette, environment);
    const revision = () =>
      palette.store.getAuthConfigRevision(environment.scope, environment.environmentId);
    const expected = revision();
    const active = () => palette.current(environment) && revision() === expected;
    const { match, action } = await results.pick(
      flow,
      palette,
      {
        environment,
        scope,
        sha,
        active,
        limits,
        discoveryRequests,
        repositories: hints.repositories,
        jobSearchOptions: getJobSearchTuningOptions(getExtensionConfiguration())
      },
      expected
    );
    const target = buildTarget(
      { environment, jobUrl: match.jobUrl, label: match.jobName },
      match.build
    );
    return { action, target, active };
  });
  if (!selection) return;
  const { action, target, active } = selection;
  await withActionErrorMessage("Unable to open search result", async () => {
    const { environment, buildUrl } = target;
    const ready = await palette.store.getSignInRequirement(
      environment.scope,
      environment.environmentId
    );
    if (!active() || ready !== "none")
      throw new Error("The Jenkins environment or sign-in changed. Search again.");
    // Both launchers verify the selected Run before displaying its content.
    const run = {
      environment,
      buildUrl,
      label: target.label,
      buildNumber: target.buildNumber,
      ...(target.queueId && { queueId: target.queueId, requireQueueId: true }),
      ...(target.timestamp && { timestamp: target.timestamp, requireTimestamp: true }),
      ...(target.isBuilding === false && { completion: { result: target.result } })
    };
    switch (action) {
      case "details":
        return followedBuildActions.showBuildDetails(run);
      case "log":
        return followedBuildActions.previewLog(run);
      case "browser":
        await openExternalHttpUrlWithWarning(buildUrl, { targetLabel: "Jenkins URL" });
        return;
      case "copy":
        return copyJenkinsLink({ kind: "build", url: buildUrl, environmentUrl: environment.url });
    }
  });
}
