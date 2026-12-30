import * as vscode from "vscode";
import type { EnvironmentScopedRefreshHost } from "../../extension/ExtensionRefreshHost";
import { formatActionError } from "../../formatters/ErrorFormatters";
import type {
  BuildMutationGuard,
  JenkinsBuildManagementState
} from "../../jenkins/data/JenkinsDataTypes";
import { BuildActionError, CancellationError } from "../../jenkins/errors";
import type { JenkinsBuildManagementRuntimeSurface } from "../../jenkins/JenkinsDataServiceRuntimeSurfaces";
import type { JenkinsEnvironmentRef } from "../../jenkins/JenkinsEnvironmentRef";
import {
  type BuildActionGuard,
  type BuildSourceEvidence,
  type BuildSourceObservation,
  buildResultsCompatible,
  observeBuildSource
} from "../../shared/build/BuildCompletionEvidence";
import { resolveCustomBuildDisplayName } from "../../shared/build/BuildDisplayName";
import { withActionErrorMessage } from "../../ui/ActionErrorMessage";
import type {
  BuildDescriptionDraft,
  BuildDescriptionDraftManager
} from "../BuildDescriptionDraftManager";
import { DraftEditorService } from "../DraftEditorService";
import { canCloseSubmittedDraft, resolveDraftForSubmit } from "../DraftSubmitTarget";

/** A single build to manage, independent of where the action was started (tree or panel). */
export interface BuildManagementTarget extends BuildSourceEvidence {
  environment: JenkinsEnvironmentRef;
  buildUrl: string;
  /** Human-readable build label used in prompts and toasts, e.g. `my-job #12`. */
  label: string;
}

/**
 * Outcome of a build management action, so callers such as Build Details can decide whether
 * to reload. `"changed"` means Jenkins was updated; `"deleted"` means the build is gone.
 */
export type BuildManagementResult = "changed" | "unchanged" | "cancelled" | "deleted" | "failed";

export interface BuildManagementWorkflowOptions {
  dataService: JenkinsBuildManagementRuntimeSurface;
  refreshHost: EnvironmentScopedRefreshHost;
  draftManager: BuildDescriptionDraftManager;
  closeBuildDetailsFor: (environment: JenkinsEnvironmentRef, buildUrl: string) => void;
  editorService?: DraftEditorService;
  isCurrentController?: (env: JenkinsEnvironmentRef) => boolean;
}

const DELETE_LABEL = "Delete";
const STOP_KEEPING_AND_DELETE_LABEL = "Stop Keeping and Delete";
const OVERWRITE_REMOTE_LABEL = "Overwrite Remote";
const BUILD_DESCRIPTION_SUBMIT_MESSAGES = {
  noDraft: "Open a build description draft to submit.",
  notDraft: "This document is not a Jenkins build description draft.",
  pickDescription: "Build description",
  placeHolder: "Select which build description to submit"
};

async function runManagementMutation(message: string, submit: () => Promise<void>) {
  let cancelled = false;
  const succeeded = await withActionErrorMessage(message, async () => {
    try {
      await submit();
    } catch (error) {
      if (!(error instanceof CancellationError)) throw error;
      cancelled = true;
    }
  });
  return cancelled ? "cancelled" : succeeded ? "changed" : "failed";
}

function verifyRun(target: BuildSourceEvidence, observed: BuildSourceObservation) {
  const evidence = observeBuildSource(target, observed);
  if (!evidence) {
    throw new BuildActionError(
      "Jenkins returned a different build. Reopen the build to continue.",
      "unknown"
    );
  }
  return evidence;
}

function mutationGuard(
  target: BuildManagementTarget,
  isCurrent: BuildActionGuard,
  state?: JenkinsBuildManagementState,
  deleting = false,
  retainedDraft?: BuildDescriptionDraft
): BuildMutationGuard {
  // A partial panel read may have omitted the queue ID. Pin the first identity
  // supplied by Jenkins for this operation, including any later rollback.
  let expected: BuildSourceEvidence = state ? verifyRun(target, state) : target;
  return {
    isCurrent,
    verifyRun(observed) {
      // The panel or draft may have learned the queue during confirmation.
      // Retain that evidence for rollback even after navigation.
      const source = retainedDraft ?? isCurrent.evidence;
      if (source && source.buildNumber !== undefined) {
        expected = verifyRun(expected, {
          number: source.buildNumber,
          queueId: source.queueId,
          building: source.isBuilding,
          result: source.result
        });
      }
      const verified = verifyRun(expected, observed);
      if (isCurrent() && !isCurrent(observed)) throw new CancellationError();
      expected = verified;
      if (retainedDraft) Object.assign(retainedDraft, expected);
      if (deleting && observed.building === true)
        throw new BuildActionError("The build is running. Refresh before deleting it.", "unknown");
    }
  };
}

export class BuildManagementWorkflow {
  private readonly dataService: JenkinsBuildManagementRuntimeSurface;
  private readonly refreshHost: EnvironmentScopedRefreshHost;
  private readonly draftManager: BuildDescriptionDraftManager;
  private readonly closeBuildDetailsFor: BuildManagementWorkflowOptions["closeBuildDetailsFor"];
  private readonly editorService: DraftEditorService;
  private readonly submittingDrafts = new Set<string>();

  constructor(private readonly options: BuildManagementWorkflowOptions) {
    this.dataService = options.dataService;
    this.refreshHost = options.refreshHost;
    this.draftManager = options.draftManager;
    this.closeBuildDetailsFor = options.closeBuildDetailsFor;
    this.editorService = options.editorService ?? new DraftEditorService();
  }

  private controllerGuard(target: BuildManagementTarget): BuildActionGuard {
    return () => this.options.isCurrentController?.(target.environment) !== false;
  }

  async deleteBuild(
    target: BuildManagementTarget,
    active: BuildActionGuard = this.controllerGuard(target)
  ): Promise<BuildManagementResult> {
    if (target.isBuilding) {
      showStillRunning(target.label);
      return "unchanged";
    }

    const state = await this.loadState(target);
    if (!active(state)) return "cancelled";
    if (!state) {
      return "failed";
    }
    if (state.building) {
      showStillRunning(target.label);
      return "unchanged";
    }

    const confirmLabel = state.keepLog ? STOP_KEEPING_AND_DELETE_LABEL : DELETE_LABEL;
    const choice = await vscode.window.showWarningMessage(
      `Delete build ${target.label}? This cannot be undone.`,
      {
        modal: true,
        detail: state.keepLog ? "This build is marked to be kept forever." : undefined
      },
      confirmLabel
    );
    if (!active() || choice !== confirmLabel) {
      return "cancelled";
    }

    // The data layer releases keep-forever first and restores it if the delete fails.
    const releaseKeep = state.keepLog;
    const result = await runManagementMutation(
      `Failed to delete build ${target.label}`,
      async () => {
        await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `Deleting build ${target.label}...`,
            cancellable: false
          },
          () =>
            this.dataService.deleteBuild(target.environment, target.buildUrl, {
              releaseKeep,
              active: mutationGuard(target, active, state, true)
            })
        );
      }
    );
    if (result === "cancelled") return result;
    if (result === "failed") {
      // Keep-forever may have changed even though the delete failed.
      if (releaseKeep) {
        this.refresh(target);
      }
      return "failed";
    }

    if (active()) this.closeBuildDetailsFor(target.environment, target.buildUrl);
    this.refresh(target);
    void vscode.window.showInformationMessage(`Deleted build ${target.label}.`);
    return "deleted";
  }

  async setKeepForever(
    target: BuildManagementTarget,
    keep: boolean,
    active: BuildActionGuard = this.controllerGuard(target)
  ): Promise<BuildManagementResult> {
    const result = await runManagementMutation(
      keep
        ? `Failed to keep build ${target.label} forever`
        : `Failed to stop keeping build ${target.label}`,
      async () => {
        await this.dataService.setBuildKeepForever(
          target.environment,
          target.buildUrl,
          keep,
          mutationGuard(target, active)
        );
      }
    );
    if (result === "cancelled") return result;
    if (result === "failed") {
      return "failed";
    }

    this.refresh(target);
    void vscode.window.showInformationMessage(
      keep
        ? `Build ${target.label} will be kept forever.`
        : `Build ${target.label} is no longer kept forever.`
    );
    return "changed";
  }

  async editBuild(
    target: BuildManagementTarget,
    active: BuildActionGuard = this.controllerGuard(target)
  ): Promise<BuildManagementResult> {
    const items: Array<
      vscode.QuickPickItem & { action: "displayName" | "description" | "descriptionInEditor" }
    > = [
      { label: "Edit Display Name", action: "displayName" },
      { label: "Edit Description", action: "description" },
      {
        label: "Edit Description in Editor",
        description: "Multi-line",
        action: "descriptionInEditor"
      }
    ];
    const selected = await vscode.window.showQuickPick(items, {
      title: `Edit build ${target.label}`,
      placeHolder: "Choose what to edit"
    });
    if (!selected || !active()) {
      return "cancelled";
    }
    switch (selected.action) {
      case "displayName":
        return this.editDisplayName(target, active);
      case "descriptionInEditor":
        return this.editDescription(target, { inEditor: true }, active);
      default:
        return this.editDescription(target, {}, active);
    }
  }

  async editDisplayName(
    target: BuildManagementTarget,
    active: BuildActionGuard = this.controllerGuard(target)
  ): Promise<BuildManagementResult> {
    const state = await this.loadState(target);
    if (!active(state)) return "cancelled";
    if (!state) {
      return "failed";
    }

    const defaultName = `#${state.number}`;
    const currentName = resolveCustomBuildDisplayName(state) ?? "";
    const value = await vscode.window.showInputBox({
      title: `Edit display name for ${target.label}`,
      prompt: `Display name for ${target.label}. Leave empty to reset to ${defaultName}.`,
      placeHolder: defaultName,
      value: currentName
    });
    if (value === undefined || !active()) {
      return "cancelled";
    }

    const displayName = value.trim();
    if (displayName === currentName) {
      return "unchanged";
    }

    const result = await runManagementMutation(
      `Failed to update the display name of build ${target.label}`,
      async () => {
        await this.dataService.setBuildDisplayName(
          target.environment,
          target.buildUrl,
          displayName,
          mutationGuard(target, active, state)
        );
      }
    );
    if (result === "cancelled") return result;
    if (result === "failed") {
      return "failed";
    }

    this.refresh(target);
    void vscode.window.showInformationMessage(
      displayName
        ? `Renamed build ${target.label} to "${displayName}".`
        : `Reset the display name of build ${target.label} to ${defaultName}.`
    );
    return "changed";
  }

  /**
   * Edits the build description. Multi-line descriptions always open the draft editor;
   * `inEditor` forces the editor for single-line ones too, so a first line break can be added.
   */
  async editDescription(
    target: BuildManagementTarget,
    options: { inEditor?: boolean } = {},
    active: BuildActionGuard = this.controllerGuard(target)
  ): Promise<BuildManagementResult> {
    const state = await this.loadState(target);
    if (!active(state)) return "cancelled";
    if (!state) {
      return "failed";
    }

    const currentDescription = state.description ?? "";
    if (options.inEditor || currentDescription.includes("\n")) {
      return this.openDescriptionDraft(
        {
          ...target,
          ...verifyRun(active.evidence ?? target, state)
        },
        currentDescription,
        active
      );
    }

    const value = await vscode.window.showInputBox({
      title: `Edit description for ${target.label}`,
      prompt: `Description for ${target.label}. Leave empty to clear it.`,
      value: currentDescription
    });
    if (value === undefined || !active()) {
      return "cancelled";
    }

    const description = value.trim();
    if (description === currentDescription.trim()) {
      return "unchanged";
    }

    const result = await runManagementMutation(
      `Failed to update the description of build ${target.label}`,
      async () => {
        await this.dataService.setBuildDescription(
          target.environment,
          target.buildUrl,
          description,
          mutationGuard(target, active, state)
        );
      }
    );
    if (result === "cancelled") return result;
    if (result === "failed") {
      return "failed";
    }

    this.refresh(target);
    void vscode.window.showInformationMessage(
      description
        ? `Updated the description of build ${target.label}.`
        : `Cleared the description of build ${target.label}.`
    );
    return "changed";
  }

  async submitDescriptionDraft(uri?: vscode.Uri): Promise<BuildManagementResult> {
    const resolved = await resolveDraftForSubmit(
      this.draftManager,
      uri ?? vscode.window.activeTextEditor?.document.uri,
      BUILD_DESCRIPTION_SUBMIT_MESSAGES
    );
    if (!resolved) {
      return "cancelled";
    }

    const { draft, targetUri } = resolved;
    const key = targetUri.toString();
    if (this.submittingDrafts.has(key)) {
      return "unchanged";
    }
    this.submittingDrafts.add(key);
    try {
      return await this.submitResolvedDraft(draft, targetUri);
    } finally {
      this.submittingDrafts.delete(key);
    }
  }

  private async submitResolvedDraft(
    draft: BuildDescriptionDraft,
    targetUri: vscode.Uri
  ): Promise<BuildManagementResult> {
    let document: vscode.TextDocument;
    let description: string;
    try {
      document = await vscode.workspace.openTextDocument(targetUri);
      description = document.getText();
    } catch (error) {
      void vscode.window.showErrorMessage(
        `Unable to read the description draft for ${draft.label}: ${formatActionError(error)}`
      );
      return "failed";
    }

    if (description === draft.originalDescription) {
      void vscode.window.showInformationMessage(
        `No changes detected for the description of ${draft.label}. Update canceled.`
      );
      return "unchanged";
    }

    const active = () => this.options.isCurrentController?.(draft.environment) !== false;
    if (!active()) {
      void vscode.window.showWarningMessage(
        "The Jenkins environment changed. Reopen the build to edit its description."
      );
      return "cancelled";
    }
    const target: BuildManagementTarget = {
      environment: draft.environment,
      buildUrl: draft.buildUrl,
      buildNumber: draft.buildNumber,
      queueId: draft.queueId,
      label: draft.label,
      isBuilding: draft.isBuilding,
      result: draft.result
    };
    const state = await this.loadState(target);
    if (!state) {
      return "failed";
    }
    Object.assign(draft, verifyRun(draft, state));
    if ((state.description ?? "") !== draft.originalDescription) {
      const choice = await vscode.window.showWarningMessage(
        `The description for ${draft.label} changed in Jenkins after this draft was opened. Overwrite it?`,
        { modal: true },
        OVERWRITE_REMOTE_LABEL
      );
      if (choice !== OVERWRITE_REMOTE_LABEL) {
        return "cancelled";
      }
    }

    const succeeded = await withActionErrorMessage(
      `Failed to update the description of build ${draft.label}`,
      async () => {
        await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `Submitting the description of ${draft.label}...`,
            cancellable: false
          },
          () =>
            this.dataService.setBuildDescription(
              draft.environment,
              draft.buildUrl,
              description,
              mutationGuard(target, active, state, false, draft)
            )
        );
      }
    );
    if (!succeeded) {
      return "failed";
    }

    // A later submit from the same draft compares against what Jenkins now holds.
    draft.originalDescription = description;
    this.refresh(target);
    if (!(await canCloseSubmittedDraft(document, description))) {
      void vscode.window.showInformationMessage(
        `Updated the description of build ${draft.label}. The draft was left open for review.`
      );
      return "changed";
    }
    void vscode.window.showInformationMessage(`Updated the description of build ${draft.label}.`);
    const closed = await this.editorService.closeUris([targetUri]);
    if (closed) {
      this.draftManager.discardDraft(targetUri);
    }
    return "changed";
  }

  private async openDescriptionDraft(
    target: BuildManagementTarget,
    currentDescription: string,
    active: BuildActionGuard
  ): Promise<BuildManagementResult> {
    try {
      const uri =
        this.findOpenDraftFor(target) ??
        this.draftManager.createDraft(target.label, currentDescription, {
          environment: target.environment,
          buildUrl: target.buildUrl,
          label: target.label,
          ...(target.buildNumber !== undefined && { buildNumber: target.buildNumber }),
          ...(target.queueId !== undefined && { queueId: target.queueId }),
          isBuilding: target.isBuilding,
          ...(target.isBuilding === false && target.result && { result: target.result }),
          originalDescription: currentDescription
        });
      const document = await vscode.workspace.openTextDocument(uri);
      const retainSource = () => {
        if (!active()) return false;
        const source = active.evidence;
        const draft = this.draftManager.getDraft(uri);
        if (source?.buildNumber !== undefined && draft) {
          Object.assign(
            draft,
            verifyRun(draft, {
              number: source.buildNumber,
              queueId: source.queueId,
              building: source.isBuilding,
              result: source.result
            })
          );
        }
        return true;
      };
      if (!retainSource()) return "cancelled";
      await vscode.window.showTextDocument(document, { preview: false });
      if (!retainSource()) return "cancelled";
    } catch (error) {
      void vscode.window.showErrorMessage(
        `Unable to open the description editor for ${target.label}: ${formatActionError(error)}`
      );
      return "failed";
    }

    void vscode.window.showInformationMessage(
      `Editing description for ${target.label}. Save (Cmd+S) or run "Jenkins: Submit Build Description" to submit. Close the tab to discard.`
    );
    return "unchanged";
  }

  private findOpenDraftFor(target: BuildManagementTarget): vscode.Uri | undefined {
    return this.draftManager.getVisibleDrafts().find((entry) => {
      const draft = this.draftManager.getDraft(entry.uri);
      if (
        !draft ||
        draft.environment.environmentId !== target.environment.environmentId ||
        draft.environment.scope !== target.environment.scope ||
        draft.buildUrl !== target.buildUrl ||
        draft.environment.url !== target.environment.url ||
        draft.buildNumber !== target.buildNumber ||
        draft.queueId !== target.queueId ||
        (draft.isBuilding === false &&
          (target.isBuilding === true || !buildResultsCompatible(draft.result, target.result)))
      )
        return false;
      if (target.isBuilding === false) {
        draft.result = target.result ?? (draft.isBuilding === false ? draft.result : undefined);
        draft.isBuilding = false;
      }
      return true;
    })?.uri;
  }

  private async loadState(
    target: BuildManagementTarget
  ): Promise<JenkinsBuildManagementState | undefined> {
    try {
      const state = await this.dataService.getBuildManagementState(
        target.environment,
        target.buildUrl
      );
      // Legacy management callers with no run identity still rely on the
      // ordinary "still running" check in deleteBuild.
      if (target.buildNumber !== undefined) verifyRun(target, state);
      return state;
    } catch (error) {
      void vscode.window.showErrorMessage(
        `Unable to load build ${target.label}: ${formatActionError(error)}`
      );
      return undefined;
    }
  }

  private refresh(target: BuildManagementTarget): void {
    this.refreshHost.fullEnvironmentRefresh({
      environmentId: target.environment.environmentId
    });
  }
}

function showStillRunning(label: string): void {
  void vscode.window.showInformationMessage(
    `Build ${label} is still running. Stop it before deleting.`
  );
}
