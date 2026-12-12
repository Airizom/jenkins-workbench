import * as vscode from "vscode";
import type { JenkinsDataService } from "../../jenkins/JenkinsDataService";
import { getTreeBuildDetailsUrl, reportedBuildDetailsUrl } from "../../jenkins/ReportedBuildUrl";
import type { BuildDetailsPanelLauncher } from "../../panels/BuildDetailsPanelLauncher";
import type { BuildLogTailer } from "../../services/buildFollow/BuildLogTailer";
import { isBuildQueueId, selectedBuildRun } from "../../shared/build/BuildCompletionEvidence";
import { JenkinsViewTreeItem } from "../../tree/items/TreeJobItems";
import {
  BuildTreeItem,
  InstanceTreeItem,
  JenkinsFolderTreeItem,
  type JobTreeItem,
  NodeTreeItem,
  type PipelineTreeItem,
  QueueItemTreeItem
} from "../../tree/TreeItems";
import type { BuildLogPreviewer } from "../../ui/BuildLogPreviewer";
import { openExternalHttpUrlWithWarning } from "../../ui/OpenExternalUrl";
import { getTreeItemLabel, requireSelection, withActionErrorMessage } from "../CommandUtils";
import type { PickedBuild } from "../palette/BuildReferences";
import type { BuildActionTarget, JenkinsJobTarget } from "./BuildCommandTargets";

export type OpenableTreeItem =
  | JobTreeItem
  | BuildTreeItem
  | NodeTreeItem
  | InstanceTreeItem
  | JenkinsFolderTreeItem
  | JenkinsViewTreeItem
  | QueueItemTreeItem;

function getOpenUrl(item: OpenableTreeItem): string | undefined {
  if (item instanceof BuildTreeItem) {
    return getTreeBuildDetailsUrl(item);
  }
  if (item instanceof NodeTreeItem) {
    return item.nodeUrl;
  }
  if (item instanceof InstanceTreeItem) {
    return item.url;
  }
  if (item instanceof JenkinsFolderTreeItem) {
    return item.folderUrl;
  }
  if (item instanceof JenkinsViewTreeItem) {
    return item.viewUrl;
  }
  if (item instanceof QueueItemTreeItem) {
    return item.taskUrl;
  }
  return item.jobUrl;
}

export async function openInJenkins(item?: OpenableTreeItem): Promise<void> {
  const selected = requireSelection(item, "Select a Jenkins item to open.");
  if (!selected) {
    return;
  }

  if (selected instanceof NodeTreeItem && !selected.nodeUrl) {
    void vscode.window.showInformationMessage(
      "That node does not expose a stable URL in the Jenkins API."
    );
    return;
  }

  const url = getOpenUrl(selected);
  if (!url) {
    void vscode.window.showInformationMessage("That item does not have a Jenkins URL to open.");
    return;
  }

  await openExternalHttpUrlWithWarning(url, {
    targetLabel: "Jenkins URL"
  });
}

export async function showBuildDetails(
  buildDetailsPanelLauncher: Pick<BuildDetailsPanelLauncher, "show">,
  item?: BuildTreeItem
): Promise<void> {
  const selected = requireSelection(item, "Select a build to view details.");
  if (!selected) {
    return;
  }

  const buildUrl = getTreeBuildDetailsUrl(selected);
  if (!buildUrl) {
    void vscode.window.showInformationMessage(
      `Jenkins did not identify a URL for build #${selected.buildNumber}.`
    );
    return;
  }
  await withActionErrorMessage("Unable to open build details", async () => {
    await buildDetailsPanelLauncher.show({
      environment: selected.environment,
      buildUrl,
      label: getTreeItemLabel(selected),
      ...((isBuildQueueId(selected.queueId) ||
        selected.result ||
        selected.observedBuilding === false) && {
        selectedRun: selectedBuildRun({
          number: selected.buildNumber,
          queueId: selected.queueId,
          result: selected.result,
          building: selected.observedBuilding
        })
      })
    });
  });
}

export async function showPickedBuild(
  launcher: Pick<BuildDetailsPanelLauncher, "show">,
  target: PickedBuild
) {
  const {
    environment,
    buildUrl,
    label,
    buildNumber,
    queueId,
    isBuilding,
    result,
    pipelineNodeSelection
  } = target;
  await withActionErrorMessage("Unable to open build details", () =>
    launcher.show({
      environment,
      buildUrl,
      label,
      pipelineNodeSelection,
      selectedRun: selectedBuildRun({ number: buildNumber, queueId, building: isBuilding, result })
    })
  );
}

export async function openLastFailedBuild(
  dataService: JenkinsDataService,
  buildDetailsPanelLauncher: BuildDetailsPanelLauncher,
  item?: JobTreeItem | PipelineTreeItem
): Promise<void> {
  const selected = requireSelection(
    item,
    "Select a job or pipeline to locate the last failed build."
  );
  if (!selected) {
    return;
  }

  await openLastFailedBuildForTarget(dataService, buildDetailsPanelLauncher, {
    environment: selected.environment,
    jobUrl: selected.jobUrl,
    label: getTreeItemLabel(selected)
  });
}

export async function openLastFailedBuildForTarget(
  dataService: JenkinsDataService,
  buildDetailsPanelLauncher: Pick<BuildDetailsPanelLauncher, "show">,
  target: JenkinsJobTarget
): Promise<void> {
  await withActionErrorMessage(
    `Unable to open the last failed build for ${target.label}`,
    async () => {
      const lastFailed = await dataService.getLastFailedBuild(target.environment, target.jobUrl);
      if (!lastFailed) {
        void vscode.window.showInformationMessage(`No failed builds found for ${target.label}.`);
        return;
      }
      if (!lastFailed.url) {
        void vscode.window.showInformationMessage(
          `The last failed build for ${target.label} is missing a URL.`
        );
        return;
      }

      const buildUrl = reportedBuildDetailsUrl(
        target.environment.url,
        lastFailed.url,
        lastFailed.number
      );
      if (!buildUrl) {
        void vscode.window.showInformationMessage(
          `Jenkins did not identify a URL for build #${lastFailed.number}.`
        );
        return;
      }
      await buildDetailsPanelLauncher.show({
        environment: target.environment,
        buildUrl,
        label: `#${lastFailed.number}`,
        selectedRun: selectedBuildRun(lastFailed)
      });
    }
  );
}

export async function previewBuildLog(
  previewer: BuildLogPreviewer,
  item?: BuildTreeItem,
  tailer?: BuildLogTailer
): Promise<void> {
  const selected = requireSelection(item, "Select a build to preview logs.");
  if (!selected) {
    return;
  }

  const label = getTreeItemLabel(selected);

  const buildUrl = getTreeBuildDetailsUrl(selected);
  if (!buildUrl) {
    void vscode.window.showInformationMessage(
      `Jenkins did not identify a URL for build #${selected.buildNumber}.`
    );
    return;
  }

  return previewBuildTarget(
    previewer,
    {
      environment: selected.environment,
      buildUrl,
      buildNumber: selected.buildNumber,
      label,
      queueId: selected.queueId,
      isBuilding: selected.isBuilding
    },
    tailer
  );
}

export async function previewBuildTarget(
  previewer: BuildLogPreviewer,
  target: BuildActionTarget,
  tailer?: BuildLogTailer
) {
  const { label, environment, buildUrl, buildNumber } = target;
  await withActionErrorMessage(`Failed to preview logs for ${label}`, async () => {
    if (target.isBuilding && tailer) return tailer.open(target);
    const result = await previewer.preview(environment, buildUrl, `build-${buildNumber}.log`);
    if (result.truncated) {
      void vscode.window.showInformationMessage(
        `Showing last ${result.maxChars.toLocaleString()} characters of console output for ${label}.`
      );
    }
  });
}
