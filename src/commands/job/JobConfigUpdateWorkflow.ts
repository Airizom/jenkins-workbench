import * as vscode from "vscode";
import type { EnvironmentScopedRefreshHost } from "../../extension/ExtensionRefreshHost";
import type { JenkinsDataService } from "../../jenkins/JenkinsDataService";
import { DraftEditorService } from "../../services/DraftEditorService";
import { canCloseSubmittedDraft, resolveDraftForSubmit } from "../../services/DraftSubmitTarget";
import type { JobConfigDraft, JobConfigDraftManager } from "../../services/JobConfigDraftManager";
import type { JobConfigPreviewer } from "../../ui/JobConfigPreviewer";
import { formatActionError, getTreeItemLabel, requireSelection } from "../CommandUtils";
import type { JobActionInput } from "./JobActionHandlers";

type DraftMetadata = Parameters<JobConfigDraftManager["createDraft"]>[2];

const JOB_CONFIG_SUBMIT_MESSAGES = {
  noDraft: "Open a job config draft to submit.",
  notDraft: "This document is not a Jenkins job config draft.",
  pickDescription: "config.xml",
  placeHolder: "Select which job config to submit"
};

export class JobConfigUpdateWorkflow {
  private readonly submittingDrafts = new Set<string>();

  constructor(
    private readonly dataService: JenkinsDataService,
    private readonly previewer: JobConfigPreviewer,
    private readonly draftManager: JobConfigDraftManager,
    private readonly editorService: DraftEditorService = new DraftEditorService()
  ) {}

  async startUpdate(selection?: JobActionInput): Promise<void> {
    const item = requireSelection(selection, "Select a job or pipeline to update its config.");
    if (!item) {
      return;
    }

    const label = getTreeItemLabel(item);
    let configXml: string;
    try {
      configXml = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `Loading config.xml for ${label}...`,
          cancellable: false
        },
        () => this.dataService.getJobConfigXml(item.environment, item.jobUrl)
      );
    } catch (error) {
      void vscode.window.showErrorMessage(
        `Unable to load config.xml for ${label}: ${formatActionError(error)}`
      );
      return;
    }

    let originalUri: vscode.Uri;
    let draftDocument: vscode.TextDocument;
    let originalHold: vscode.Disposable | undefined;
    try {
      originalUri = this.previewer.createUri(configXml);
      originalHold = this.holdOriginalPreview(originalUri);
      draftDocument = await this.createDraftDocument(label, configXml, {
        environment: item.environment,
        jobUrl: item.jobUrl,
        label,
        originalUri,
        originalXml: configXml,
        ...("verify" in item && { verify: item.verify, current: item.current })
      });
      await vscode.commands.executeCommand(
        "vscode.diff",
        originalUri,
        draftDocument.uri,
        `Jenkins: Update config.xml (${label})`
      );
    } catch (error) {
      originalHold?.dispose();
      void vscode.window.showErrorMessage(
        `Unable to prepare config.xml update for ${label}: ${formatActionError(error)}`
      );
      return;
    }

    void vscode.window.showInformationMessage(
      `Editing config.xml for ${label}. Save (Cmd+S) to submit or run "Jenkins: Submit Job Config". Close the tab to discard.`
    );
  }

  async submitDraft(refreshHost: EnvironmentScopedRefreshHost, uri?: vscode.Uri): Promise<void> {
    const resolved = await resolveDraftForSubmit(
      this.draftManager,
      uri ?? vscode.window.activeTextEditor?.document.uri,
      JOB_CONFIG_SUBMIT_MESSAGES,
      { requireUri: true }
    );
    if (!resolved) {
      return;
    }

    const { draft, targetUri } = resolved;
    const key = targetUri.toString();
    if (this.submittingDrafts.has(key)) {
      return;
    }
    this.submittingDrafts.add(key);
    try {
      await this.submitResolvedDraft(refreshHost, draft, targetUri);
    } finally {
      this.submittingDrafts.delete(key);
    }
  }

  private async submitResolvedDraft(
    refreshHost: EnvironmentScopedRefreshHost,
    draft: JobConfigDraft,
    targetUri: vscode.Uri
  ): Promise<void> {
    const document = await vscode.workspace.openTextDocument(targetUri);
    const baselineXml = draft.lastSubmittedXml ?? draft.originalXml;
    let editedXml = document.getText();
    if (editedXml === baselineXml) {
      void vscode.window.showInformationMessage(
        `No changes detected for ${draft.label}. Update canceled.`
      );
      return;
    }

    const errorCount = this.countXmlErrors(targetUri);
    const confirmDecision = await this.showSubmitConfirmation(draft.label, errorCount);
    if (!confirmDecision) {
      return;
    }

    try {
      if (!(await this.confirmRemoteConfig(draft, baselineXml))) return;

      let uploadXml = document.getText();
      while (uploadXml !== editedXml) {
        if (uploadXml === baselineXml) {
          void vscode.window.showInformationMessage(
            `No changes detected for ${draft.label}. Update canceled.`
          );
          return;
        }
        if (!(await this.showSubmitConfirmation(draft.label, this.countXmlErrors(targetUri)))) {
          return;
        }
        editedXml = uploadXml;
        uploadXml = document.getText();
      }

      if (draft.verify) await draft.verify();
      if (document.getText() !== uploadXml) {
        void vscode.window.showInformationMessage(
          "The draft changed during verification. Review it and submit again."
        );
        return;
      }
      const submission = this.dataService.updateJobConfigXml(
        draft.environment,
        draft.jobUrl,
        uploadXml
      );
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `Submitting config.xml for ${draft.label}...`,
          cancellable: false
        },
        () => submission
      );
      draft.lastSubmittedXml = uploadXml;
      refreshHost.fullEnvironmentRefresh({ environmentId: draft.environment.environmentId });
      if (!(await canCloseSubmittedDraft(document, uploadXml))) {
        void vscode.window.showInformationMessage(
          `Updated config.xml for ${draft.label}. The draft was left open for review.`
        );
        return;
      }
      void vscode.window.showInformationMessage(`Updated config.xml for ${draft.label}.`);
      const closed = await this.editorService.closeUris([targetUri]);
      if (closed) {
        this.draftManager.discardDraft(targetUri);
      }
    } catch (error) {
      void vscode.window.showErrorMessage(
        `Failed to update config.xml for ${draft.label}: ${formatActionError(error)}`
      );
    }
  }

  private async confirmRemoteConfig(draft: JobConfigDraft, baselineXml: string): Promise<boolean> {
    if (draft.current?.() === false)
      throw new Error("The Jenkins environment changed. Open a new configuration draft.");
    const currentXml = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: `Checking current config.xml for ${draft.label}...`,
        cancellable: false
      },
      () => this.dataService.getJobConfigXml(draft.environment, draft.jobUrl)
    );
    return currentXml === baselineXml || this.showRemoteConflictConfirmation(draft.label);
  }

  private async showSubmitConfirmation(label: string, errorCount: number): Promise<boolean> {
    const submitItem: vscode.QuickPickItem = {
      label: "$(cloud-upload) Submit",
      description: "Push config.xml to Jenkins"
    };

    const cancelItem: vscode.QuickPickItem = {
      label: "$(close) Cancel",
      description: "Continue editing"
    };

    const placeholder =
      errorCount > 0
        ? `$(warning) ${errorCount} XML error${errorCount === 1 ? "" : "s"} detected — Submit config.xml for ${label} anyway?`
        : `Submit config.xml for ${label}?`;

    const selected = await vscode.window.showQuickPick([submitItem, cancelItem], {
      placeHolder: placeholder,
      title: "Jenkins: Submit Job Config"
    });

    return selected === submitItem;
  }

  private async showRemoteConflictConfirmation(label: string): Promise<boolean> {
    const overwriteLabel = "Overwrite Remote";
    const selected = await vscode.window.showWarningMessage(
      `The config.xml for ${label} changed in Jenkins after this draft was opened. Overwrite the current remote config with this draft?`,
      { modal: true },
      overwriteLabel
    );

    return selected === overwriteLabel;
  }

  private async createDraftDocument(
    label: string,
    configXml: string,
    draft: DraftMetadata
  ): Promise<vscode.TextDocument> {
    const uri = this.draftManager.createDraft(label, configXml, draft);
    const document = await vscode.workspace.openTextDocument(uri);
    await vscode.languages.setTextDocumentLanguage(document, "xml");
    return document;
  }

  private holdOriginalPreview(uri: vscode.Uri): vscode.Disposable {
    this.previewer.markInUse(uri);
    const subscription = vscode.workspace.onDidCloseTextDocument((document) => {
      if (document.uri.toString() !== uri.toString()) {
        return;
      }
      this.previewer.release(uri);
      subscription.dispose();
    });
    return new vscode.Disposable(() => {
      subscription.dispose();
      this.previewer.release(uri);
    });
  }

  private countXmlErrors(uri: vscode.Uri): number {
    return vscode.languages
      .getDiagnostics(uri)
      .filter((diagnostic) => diagnostic.severity === vscode.DiagnosticSeverity.Error).length;
  }
}
