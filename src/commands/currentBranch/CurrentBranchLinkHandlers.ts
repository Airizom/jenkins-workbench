import * as vscode from "vscode";
import type { CurrentBranchRepositoryInfo } from "../../currentBranch/CurrentBranchTypes";
import type { CurrentBranchWorkflowService } from "../../currentBranch/CurrentBranchWorkflowService";
import { displayEnvironment } from "../../jenkins/EnvironmentLabels";
import { resolveTreeItemLabel } from "../../tree/TreeItemLabels";
import type { JenkinsFolderTreeItem } from "../../tree/TreeItems";
import { pickMultibranch } from "../palette/JobPicker";
import type { PaletteTargets } from "../palette/PaletteTargets";
import { pickMultibranchTarget, pickRepository } from "./CurrentBranchPrompts";

export async function linkCurrentRepository(
  workflowService: CurrentBranchWorkflowService,
  selectedRepository?: CurrentBranchRepositoryInfo
): Promise<void> {
  const repository =
    selectedRepository ??
    (await pickRepository(workflowService, "Select the Git repository to link to Jenkins"));
  if (!repository) {
    return;
  }

  const target = await pickMultibranchTarget(workflowService);
  if (!target) {
    return;
  }

  await workflowService.linkRepository(repository, target);
  void vscode.window.showInformationMessage(
    `Linked ${repository.repositoryLabel} to ${target.multibranchLabel}.`
  );
}

export async function linkRepositoryHere(
  item: JenkinsFolderTreeItem | undefined,
  workflowService: CurrentBranchWorkflowService,
  palette?: PaletteTargets
): Promise<void> {
  const prompt = "Select the Git repository to link to this multibranch";
  const choice =
    item === undefined && palette
      ? await palette.run("Link Repository Here", async (flow) => {
          const folder = await pickMultibranch(palette, flow);
          const repository = await pickRepository(
            workflowService,
            `Link a Git repository to ${folder.label} on ${displayEnvironment(folder.environment)}`,
            flow
          );
          return repository && { folder, repository };
        })
      : item?.folderKind === "multibranch"
        ? { folder: item, repository: await pickRepository(workflowService, prompt) }
        : undefined;
  if (!choice?.repository) {
    if (item !== undefined && item?.folderKind !== "multibranch")
      void vscode.window.showInformationMessage("Select a multibranch folder to link.");
    return;
  }
  const { folder, repository } = choice;
  if (palette && !palette.current(folder.environment)) {
    void vscode.window.showWarningMessage(
      "The Jenkins environment changed. Select the folder again."
    );
    return;
  }
  const itemLabel = resolveTreeItemLabel(folder);
  const multibranchLabel = itemLabel ?? "Multibranch";
  await workflowService.linkRepository(repository, {
    environment: {
      environmentId: folder.environment.environmentId,
      scope: folder.environment.scope
    },
    environmentUrl: folder.environment.url,
    multibranchFolderUrl: folder.folderUrl,
    multibranchLabel
  });
  void vscode.window.showInformationMessage(
    `Linked ${repository.repositoryLabel} to ${itemLabel ?? "that multibranch"}.`
  );
}

export async function unlinkCurrentRepository(
  workflowService: CurrentBranchWorkflowService,
  selectedRepository?: CurrentBranchRepositoryInfo
): Promise<void> {
  const repository =
    selectedRepository ??
    (await pickRepository(workflowService, "Select the Git repository to unlink from Jenkins"));
  if (!repository) {
    return;
  }

  const removed = await workflowService.unlinkRepository(repository);
  if (!removed) {
    void vscode.window.showInformationMessage(
      `${repository.repositoryLabel} is not currently linked to Jenkins.`
    );
    return;
  }

  void vscode.window.showInformationMessage(
    `Removed the Jenkins link for ${repository.repositoryLabel}.`
  );
}
