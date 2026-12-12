import * as vscode from "vscode";
import { formatActionError } from "../formatters/ErrorFormatters";
import type { JobPathSegment, JobSearchEntry } from "../jenkins/JenkinsDataService";
import type { JenkinsEnvironmentRef } from "../jenkins/JenkinsEnvironmentRef";
import {
  buildJobUrl,
  ensureTrailingSlash,
  parseJobUrl,
  resolveExactJobUrlForEnvironment
} from "../jenkins/urls";
import type { BuildActionGuard } from "../shared/build/BuildCompletionEvidence";
import type { DefaultJenkinsTreeNavigator, TreeBuildRevealTarget } from "../tree/TreeNavigator";

const JOB_NOT_FOUND =
  "Unable to locate the job in the Jenkins Workbench tree. Check job and branch filters, or verify that the job still exists and you have access.";

function jobSearchEntry(
  environment: JenkinsEnvironmentRef,
  jobUrl: string,
  configured: boolean
): JobSearchEntry | undefined {
  // A matrix configuration or Maven module must never reveal its parent as the job.
  const canonical =
    configured &&
    resolveExactJobUrlForEnvironment(environment.url, jobUrl, "comparison", "configured");
  const parsed = configured
    ? canonical && parseJobUrl(canonical, environment.url, "configured")
    : parseJobUrl(jobUrl, environment.url);
  if (!parsed) return undefined;
  const path: JobPathSegment[] = [];
  let parentUrl = ensureTrailingSlash(environment.url);
  for (const name of parsed.fullPath) {
    parentUrl = buildJobUrl(parentUrl, name);
    path.push({ name, url: parentUrl, kind: "unknown" });
  }
  return {
    name: parsed.jobName,
    url: parentUrl,
    kind: "unknown",
    fullName: parsed.fullPath.join(" / "),
    path
  };
}

export class JenkinsWorkbenchDeepLinkJobHandler {
  constructor(private readonly treeNavigator: DefaultJenkinsTreeNavigator) {}

  async revealJob(environment: JenkinsEnvironmentRef, jobUrl: string): Promise<void> {
    await this.reveal(environment, jobUrl, () => true, false);
  }

  async revealPanelJob(
    environment: JenkinsEnvironmentRef,
    jobUrl: string,
    active: () => boolean
  ): Promise<void> {
    await this.reveal(environment, jobUrl, active, true);
  }

  async revealBuild(
    environment: JenkinsEnvironmentRef,
    jobUrl: string,
    buildUrl: string,
    buildNumber: number,
    active: BuildActionGuard,
    queueId?: number,
    completion?: TreeBuildRevealTarget["completion"]
  ): Promise<void> {
    await this.reveal(environment, jobUrl, active, true, {
      buildUrl,
      buildNumber,
      queueId,
      completion
    });
  }

  private async reveal(
    environment: JenkinsEnvironmentRef,
    jobUrl: string,
    active: BuildActionGuard,
    configured: boolean,
    target?: TreeBuildRevealTarget
  ): Promise<void> {
    if (!active()) return;
    const entry = jobSearchEntry(environment, jobUrl, configured);
    if (!entry) {
      void vscode.window.showErrorMessage(
        "Unable to resolve the job path in the Jenkins Workbench tree."
      );
      return;
    }
    try {
      if (!target) {
        const revealed = await this.treeNavigator.revealJobPath(environment, entry, active);
        if (!revealed && active()) void vscode.window.showWarningMessage(JOB_NOT_FOUND);
        return;
      }
      const result = await this.treeNavigator.revealBuildPath(environment, entry, target, active);
      if (!active()) return;
      reportBuildReveal(result, target.buildNumber);
    } catch (error) {
      if (active())
        void vscode.window.showErrorMessage(
          `Unable to open ${target ? "build" : "job"}: ${formatActionError(error)}`
        );
    }
  }
}

function reportBuildReveal(
  result: Awaited<ReturnType<DefaultJenkinsTreeNavigator["revealBuildPath"]>>,
  buildNumber: number
) {
  if (result === "missing-job") {
    void vscode.window.showWarningMessage(JOB_NOT_FOUND);
  } else if (result === "history-limit" || result === "missing-build") {
    const reason =
      result === "history-limit"
        ? "is older than the history shown in the tree"
        : "could not be found in the available build history";
    void vscode.window.showInformationMessage(
      `Build #${buildNumber} ${reason}. Revealed the owning job instead.`
    );
  }
}
