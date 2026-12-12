import type * as vscode from "vscode";
import type { BuildComparisonSelection } from "../commands/build/BuildComparisonWorkflow";
import type { JenkinsEnvironmentRef } from "../jenkins/JenkinsEnvironmentRef";
import type { JenkinsEnvironmentStore } from "../storage/JenkinsEnvironmentStore";
import { BuildComparePanel } from "./BuildComparePanel";
import type { BuildDetailsPanelLauncher } from "./BuildDetailsPanelLauncher";
import type {
  BuildCompareOptions,
  BuildCompareRunExpectations
} from "./buildCompare/BuildCompareOptions";
import type { BuildInspectionBackend as BuildCompareBackend } from "./shared/backend/BuildInspectionBackend";

export interface BuildComparePanelLaunchRequest {
  environment: JenkinsEnvironmentRef;
  expectedRuns?: BuildCompareRunExpectations;
  baselineBuildUrl: string;
  targetBuildUrl: string;
  label?: string;
  /** Set only for the verified cross-job baseline selected by Job History. */
  historyJobUrl?: string;
}

export interface BuildComparePanelLauncherOptions {
  backend: BuildCompareBackend;
  buildDetailsPanelLauncher: BuildDetailsPanelLauncher;
  getCompareOptions: () => BuildCompareOptions;
  environmentStore: JenkinsEnvironmentStore;
  extensionUri: vscode.Uri;
  beginSelection?: () => AbortController;
  workflow: Pick<BuildComparisonSelection, "change" | "copy">;
  openHistory?: (environment: JenkinsEnvironmentRef, jobUrl: string) => Promise<void>;
  verifyHistoryOwner?: (
    environment: JenkinsEnvironmentRef,
    owner: string,
    active: () => boolean
  ) => Promise<boolean>;
  resolveHistoryJob?: (
    environment: JenkinsEnvironmentRef,
    jobUrl: string,
    expectedBaseline: string
  ) => Promise<{ ownerUrl: string; baselineUrl: string } | undefined>;
}

export class BuildComparePanelLauncher {
  private pending?: AbortController;
  private readonly options: BuildComparePanelLauncherOptions;

  constructor(options: BuildComparePanelLauncherOptions) {
    this.options = { ...options, beginSelection: () => this.beginSelection() };
  }

  /** One owner across links, commands, Job History and in-panel actions. */
  beginSelection(): AbortController {
    this.pending?.abort();
    this.pending = new AbortController();
    return this.pending;
  }

  async show(request: BuildComparePanelLaunchRequest): Promise<void> {
    await BuildComparePanel.show({ ...this.options, ...request });
  }

  async revive(panel: vscode.WebviewPanel, state: unknown): Promise<void> {
    await BuildComparePanel.revive(panel, state, this.options);
  }
}
