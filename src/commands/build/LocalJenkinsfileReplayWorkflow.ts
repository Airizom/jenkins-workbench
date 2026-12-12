import * as vscode from "vscode";
import { CancellationError } from "../../jenkins/errors";
import type { JenkinsDataService } from "../../jenkins/JenkinsDataService";
import type { JenkinsEnvironmentRef } from "../../jenkins/JenkinsEnvironmentRef";
import type { JenkinsReplaySubmissionPayload } from "../../jenkins/types";
import { buildActionUrl } from "../../jenkins/urls";
import type { BuildFollowUpService } from "../../services/buildFollow/BuildFollowUpService";
import type { BuildActionGuard } from "../../shared/build/BuildCompletionEvidence";
import type { BuildTreeItem } from "../../tree/TreeItems";
import type { PickerFlow } from "../../ui/PickerFlow";
import { formatActionError } from "../CommandUtils";
import {
  type BuildActionTarget,
  treeBuildActionTarget,
  verifyBuildSource
} from "./BuildCommandTargets";
import type { BuildCommandRefreshHost } from "./BuildCommandTypes";

export interface LocalReplaySourceResolver {
  resolve(uri?: vscode.Uri, flow?: PickerFlow): Promise<vscode.Uri | undefined>;
  readContent(uri: vscode.Uri): Promise<string>;
}

export interface LocalReplayJobTarget {
  environment: JenkinsEnvironmentRef;
  jobUrl: string;
  label: string;
}

export interface LocalReplayJobPicker {
  pick(sourceUri: vscode.Uri): Promise<LocalReplayJobTarget | undefined>;
}

interface PaletteReplaySelection {
  sourceUri: vscode.Uri;
  target: BuildActionTarget;
}
type ChooseReplay = (
  source: LocalReplaySourceResolver
) => Promise<PaletteReplaySelection | undefined>;

interface ReplayPalette {
  choose: ChooseReplay;
  current: (environment: JenkinsEnvironmentRef) => boolean;
}

const alwaysCurrent = () => true;

interface PreparedLocalReplay {
  target: BuildActionTarget;
  payload: JenkinsReplaySubmissionPayload;
}

export class LocalJenkinsfileReplayWorkflow {
  private inFlight = false;

  constructor(
    private readonly dataService: Pick<
      JenkinsDataService,
      "getJob" | "getBuildDetails" | "getReplayDefinition" | "runReplay"
    >,
    private readonly sourceResolver: LocalReplaySourceResolver,
    private readonly jobPicker: LocalReplayJobPicker,
    private readonly buildFollowUp: Pick<BuildFollowUpService, "prepare" | "announceAndFollow">
  ) {}

  async run(
    refreshHost: BuildCommandRefreshHost,
    input?: BuildTreeItem | vscode.Uri
  ): Promise<void> {
    if (input && "buildUrl" in input) {
      const target = treeBuildActionTarget(input, "submission");
      if (!target) {
        void vscode.window.showInformationMessage("Unable to identify the selected Jenkins build.");
        return;
      }
      return this.runForTarget(refreshHost, {
        ...target,
        label: target.jobNameHint ? `${target.jobNameHint} ${target.label}` : target.label
      });
    }
    return this.runWithSource(refreshHost, input, undefined, alwaysCurrent);
  }

  async runFromPalette(
    refreshHost: BuildCommandRefreshHost,
    choose: ChooseReplay,
    current: (environment: JenkinsEnvironmentRef) => boolean
  ): Promise<void> {
    return this.runWithSource(refreshHost, undefined, undefined, alwaysCurrent, {
      choose,
      current
    });
  }

  runForTarget(
    refreshHost: BuildCommandRefreshHost,
    target: BuildActionTarget,
    isCurrent: BuildActionGuard = alwaysCurrent
  ): Promise<void> {
    return this.runWithSource(refreshHost, undefined, target, isCurrent);
  }

  private async runWithSource(
    refreshHost: BuildCommandRefreshHost,
    input: vscode.Uri | undefined,
    build: BuildActionTarget | undefined,
    guard: BuildActionGuard,
    palette?: ReplayPalette
  ): Promise<void> {
    if (!guard()) return;
    if (this.inFlight) {
      void vscode.window.showInformationMessage(
        "A local Jenkinsfile replay is already in progress."
      );
      return;
    }

    this.inFlight = true;
    let preparationToken: vscode.CancellationToken | undefined;
    try {
      // Keep all three entry points under the same in-flight lock through selection and submission.
      const source = await this.selectSource(input, build, guard, palette);
      if (!source) return;
      const { sourceUri, selection, isCurrent } = source;
      const prepared = await vscode.window.withProgress<PreparedLocalReplay | undefined>(
        {
          location: vscode.ProgressLocation.Notification,
          title: "Preparing replay with local Jenkinsfile...",
          cancellable: true
        },
        async (_progress, token) => {
          preparationToken = token;
          if (token.isCancellationRequested || !isCurrent()) {
            return undefined;
          }
          let target =
            "buildUrl" in selection ? selection : await this.resolveBuildTarget(selection);
          if (token.isCancellationRequested || !isCurrent()) {
            return undefined;
          }
          if (isCurrent !== alwaysCurrent && target.queueId === undefined) {
            const verified = await verifyBuildSource(this.dataService, target, isCurrent);
            if (!verified || token.isCancellationRequested) return undefined;
            target = verified;
          }
          const definition = await this.dataService.getReplayDefinition(
            target.environment,
            target.buildUrl
          );
          if (token.isCancellationRequested || !isCurrent()) {
            return undefined;
          }
          const mainScript = await this.sourceResolver.readContent(sourceUri);
          if (token.isCancellationRequested || !isCurrent()) {
            return undefined;
          }
          if (!mainScript.trim()) {
            throw new Error("The local Jenkinsfile is empty.");
          }
          return {
            target,
            payload: {
              mainScript,
              loadedScripts: definition.loadedScripts.map(({ postField, script }) => ({
                postField,
                script
              }))
            }
          };
        }
      );
      if (!prepared || preparationToken?.isCancellationRequested || !isCurrent()) {
        return;
      }

      await this.submitReplay(prepared, isCurrent, refreshHost);
    } catch (error) {
      if (!(error instanceof CancellationError) && !preparationToken?.isCancellationRequested) {
        void vscode.window.showErrorMessage(
          `Failed to replay with local Jenkinsfile: ${formatActionError(error)}`
        );
      }
    } finally {
      this.inFlight = false;
    }
  }

  private async selectSource(
    input: vscode.Uri | undefined,
    build: BuildActionTarget | undefined,
    guard: BuildActionGuard,
    palette?: ReplayPalette
  ) {
    const selected = await palette?.choose(this.sourceResolver);
    if (palette && !selected) return;
    const isCurrent =
      palette && selected ? () => palette.current(selected.target.environment) : guard;
    const sourceUri = selected?.sourceUri ?? (await this.sourceResolver.resolve(input));
    if (!sourceUri || !isCurrent()) {
      return;
    }

    const selection = selected?.target ?? build ?? (await this.jobPicker.pick(sourceUri));
    if (!selection) {
      return;
    }

    return { sourceUri, selection, isCurrent };
  }

  private async submitReplay(
    { target, payload }: PreparedLocalReplay,
    isCurrent: BuildActionGuard,
    refreshHost: BuildCommandRefreshHost
  ) {
    const submission = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: `Running local Jenkinsfile replay for ${target.label}...`,
        cancellable: false
      },
      async () => {
        // Read the next build number before submitting so the new build can be told apart.
        const follow = await this.buildFollowUp.prepare({
          kind: "cause",
          environment: target.environment,
          sourceBuildUrl: target.buildUrl,
          sourceBuildNumber: target.buildNumber,
          cause: "replay",
          jobLabel: target.jobNameHint,
          sourceUrlKind: target.sourceUrlKind,
          mayReturnQueueItem: true
        });
        if (!isCurrent()) return undefined;
        if (
          isCurrent !== alwaysCurrent &&
          !(await verifyBuildSource(this.dataService, target, isCurrent))
        )
          return undefined;
        const result = await this.dataService.runReplay(
          target.environment,
          target.buildUrl,
          payload,
          ...(isCurrent === alwaysCurrent ? [] : [isCurrent])
        );
        return { follow, result };
      }
    );
    if (!submission) return;
    const { follow, result } = submission;
    const location = result.location ?? result.queueLocation ?? result.buildLocation;
    this.buildFollowUp.announceAndFollow(follow, {
      location,
      requestedMessage: `Local Jenkinsfile replay requested for ${target.label}`,
      plainMessage: location
        ? `Local Jenkinsfile replay started for ${target.label}. Location: ${location}`
        : `Local Jenkinsfile replay started for ${target.label}.`,
      refresh: () =>
        refreshHost.fullEnvironmentRefresh({ environmentId: target.environment.environmentId })
    });
  }

  private async resolveBuildTarget(selection: LocalReplayJobTarget): Promise<BuildActionTarget> {
    const job = await this.dataService.getJob(selection.environment, selection.jobUrl);
    const completed = job.lastCompletedBuild;
    if (
      !completed ||
      !Number.isInteger(completed.number) ||
      completed.number <= 0 ||
      completed.building
    ) {
      throw new Error(
        `${selection.label} has no completed build to replay. Run the Pipeline once in Jenkins first.`
      );
    }
    return {
      environment: selection.environment,
      buildUrl: buildActionUrl(selection.jobUrl, `${completed.number}/`),
      buildNumber: completed.number,
      label: `${selection.label} #${completed.number}`,
      isBuilding: false,
      jobNameHint: selection.label
    };
  }
}
