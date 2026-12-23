import * as path from "node:path";
import type { WorkspaceFolder } from "vscode";
import * as vscode from "vscode";
import { JenkinsMaxBytesError } from "../jenkins/errors";
import type { JenkinsEnvironmentRef } from "../jenkins/JenkinsEnvironmentRef";
import {
  type ArtifactArchiveDownloadRequest,
  ArtifactStorageError,
  type ArtifactStorageService,
  conflictingArtifactPaths
} from "../services/ArtifactStorageService";
import type { ArtifactPreviewer } from "./ArtifactPreviewer";

interface ArtifactBuildContext {
  assertCurrent?: () => void;
  environment: JenkinsEnvironmentRef;
  buildUrl: string;
  buildNumber?: number;
  jobNameHint?: string;
}

interface ArtifactFile {
  relativePath: string;
  fileName?: string;
}

export type ArtifactActionRequest = ArtifactBuildContext &
  (
    | { action: "preview" | "download"; relativePath: string; fileName?: string }
    | { action: "downloadAll" }
    | { action: "downloadSelected"; files: ArtifactFile[] }
  );

export interface ArtifactActionHandler {
  handle(request: ArtifactActionRequest): Promise<void>;
}

export interface ArtifactActionOptions {
  downloadRoot: string;
  maxBytes?: number;
}

export type ArtifactActionOptionsProvider = (
  workspaceFolder: WorkspaceFolder
) => ArtifactActionOptions;

export class DefaultArtifactActionHandler implements ArtifactActionHandler {
  constructor(
    private readonly storageService: ArtifactStorageService,
    private readonly previewer: ArtifactPreviewer,
    private readonly optionsProvider: ArtifactActionOptionsProvider
  ) {}

  async handle(request: ArtifactActionRequest): Promise<void> {
    const label =
      request.action === "downloadAll"
        ? "all artifacts as ZIP"
        : request.action === "downloadSelected"
          ? "selected artifacts"
          : request.fileName || path.basename(request.relativePath) || request.relativePath;

    try {
      if (request.action === "preview") {
        await this.previewer.preview({
          ...(request.assertCurrent && { assertCurrent: request.assertCurrent }),
          environment: request.environment,
          buildUrl: request.buildUrl,
          relativePath: request.relativePath,
          fileName: request.fileName
        });
        return;
      }

      const workspaceFolder = await pickWorkspaceFolder();
      if (!workspaceFolder) {
        return;
      }
      request.assertCurrent?.();
      if (workspaceFolder.uri.scheme !== "file") {
        void vscode.window.showInformationMessage(
          "Artifact downloads are only supported for file-based workspaces."
        );
        return;
      }

      const options = this.optionsProvider(workspaceFolder);
      const context = {
        ...(request.assertCurrent && { assertCurrent: request.assertCurrent }),
        environment: request.environment,
        buildUrl: request.buildUrl,
        buildNumber: request.buildNumber,
        jobNameHint: request.jobNameHint,
        workspaceRoot: workspaceFolder.uri.fsPath,
        downloadRoot: options.downloadRoot,
        maxBytes: options.maxBytes
      };
      if (request.action === "downloadSelected") {
        await this.downloadSelected(context, request.files);
        return;
      }
      const result =
        request.action === "downloadAll"
          ? await withDownloadProgress("Downloading all artifacts as ZIP", (signal) =>
              this.storageService.downloadAllArtifacts({ ...context, signal })
            )
          : await this.storageService.downloadArtifact({
              ...context,
              relativePath: request.relativePath,
              fileName: request.fileName
            });
      if (!result) {
        return;
      }

      void vscode.window.showInformationMessage(
        `Downloaded ${result.label} to ${result.targetPath}.`
      );
    } catch (error) {
      const actionLabel = request.action === "preview" ? "preview" : "download";
      void vscode.window.showErrorMessage(
        `Failed to ${actionLabel} ${label}: ${formatArtifactError(error)}`
      );
    }
  }

  private async downloadSelected(
    context: ArtifactArchiveDownloadRequest,
    files: ArtifactFile[]
  ): Promise<void> {
    let completed = 0;
    let next = 0;
    const conflicts = conflictingArtifactPaths(context, files);
    const failures: string[] = files
      .filter((file) => conflicts.has(file.relativePath))
      .map((file) => file.relativePath);
    const scheduled = files.filter((file) => !conflicts.has(file.relativePath));
    const finished = await withDownloadProgress(
      "Downloading selected artifacts",
      async (signal, progress) => {
        const worker = async () => {
          while (next < scheduled.length && !signal.aborted) {
            const file = scheduled[next++];
            try {
              context.assertCurrent?.();
              await this.storageService.downloadArtifact({ ...context, ...file, signal });
              completed++;
            } catch {
              if (signal.aborted) return;
              context.assertCurrent?.();
              failures.push(file.relativePath);
            }
            progress.report({
              increment: 100 / files.length,
              message: `${completed + failures.length} of ${files.length}`
            });
          }
        };
        await Promise.all(Array.from({ length: Math.min(3, scheduled.length) }, worker));
        return !signal.aborted;
      }
    );
    const summary = `Downloaded ${completed} of ${files.length} selected artifacts.`;
    if (failures.length) {
      const more = failures.length > 3 ? ` and ${failures.length - 3} more` : "";
      void vscode.window.showErrorMessage(
        `${summary} Failed to download ${failures.slice(0, 3).join(", ")}${more}.${conflicts.size ? " Conflicting destination paths were skipped." : ""}`
      );
    } else if (finished || completed) {
      void vscode.window.showInformationMessage(summary);
    }
  }
}

function withDownloadProgress<T>(
  title: string,
  run: (
    signal: AbortSignal,
    progress: vscode.Progress<{ message?: string; increment?: number }>
  ) => Promise<T>
) {
  return vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title, cancellable: true },
    async (progress, token) => {
      const controller = new AbortController();
      const subscription = token.onCancellationRequested(() => controller.abort());
      if (token.isCancellationRequested) controller.abort();
      try {
        return await run(controller.signal, progress);
      } catch (error) {
        if (controller.signal.aborted) return undefined;
        controller.abort();
        throw error;
      } finally {
        subscription.dispose();
      }
    }
  );
}

async function pickWorkspaceFolder(): Promise<vscode.WorkspaceFolder | undefined> {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) {
    void vscode.window.showInformationMessage("Open a workspace folder to save Jenkins artifacts.");
    return undefined;
  }
  if (folders.length === 1) {
    return folders[0];
  }
  return vscode.window.showWorkspaceFolderPick({
    placeHolder: "Select a workspace folder for downloaded artifacts"
  });
}

function formatArtifactError(error: unknown): string {
  if (error instanceof ArtifactStorageError) {
    return error.message;
  }
  if (error instanceof JenkinsMaxBytesError) {
    const maxMegabytes = Math.max(1, Math.round(error.maxBytes / (1024 * 1024)));
    return `Artifact exceeds the download size limit of ${maxMegabytes} MB. Update jenkinsWorkbench.artifactMaxDownloadMb to preview or download larger files.`;
  }
  return error instanceof Error ? error.message : "Unexpected error.";
}
