import { parseJobUrl } from "../../jenkins/urls";
import type {
  BuildManagementResult,
  BuildManagementTarget,
  BuildManagementWorkflow
} from "../../services/build/BuildManagementWorkflow";
import type { BuildTreeItem } from "../../tree/TreeItems";
import { requireSelection } from "../CommandUtils";
import { treeBuildActionTarget } from "./BuildCommandTargets";

type BuildManagementAction = (
  workflow: BuildManagementWorkflow,
  target: BuildManagementTarget
) => Promise<BuildManagementResult>;

export function toBuildManagementTarget(item: BuildTreeItem): BuildManagementTarget | undefined {
  const target = treeBuildActionTarget(item, "submission");
  if (!target) return;
  const jobName =
    target.jobNameHint?.trim() ||
    (target.jobUrl && parseJobUrl(target.jobUrl, target.environment.url)?.jobName);
  return { ...target, label: jobName ? `${jobName} ${target.label}` : target.label };
}

async function runOnSelection(
  workflow: BuildManagementWorkflow,
  item: BuildTreeItem | undefined,
  missingSelectionMessage: string,
  action: BuildManagementAction
): Promise<void> {
  const selected = requireSelection(item, missingSelectionMessage);
  if (!selected) {
    return;
  }
  const target = requireSelection(
    toBuildManagementTarget(selected),
    "Jenkins did not identify a matching numbered build. Refresh the job and try again."
  );
  if (target) await action(workflow, target);
}

export function deleteBuild(
  workflow: BuildManagementWorkflow,
  item?: BuildTreeItem
): Promise<void> {
  return runOnSelection(workflow, item, "Select a build to delete.", (flow, target) =>
    flow.deleteBuild(target)
  );
}

export function keepBuildForever(
  workflow: BuildManagementWorkflow,
  item?: BuildTreeItem
): Promise<void> {
  return runOnSelection(workflow, item, "Select a build to keep forever.", (flow, target) =>
    flow.setKeepForever(target, true)
  );
}

export function stopKeepingBuild(
  workflow: BuildManagementWorkflow,
  item?: BuildTreeItem
): Promise<void> {
  return runOnSelection(workflow, item, "Select a build to stop keeping.", (flow, target) =>
    flow.setKeepForever(target, false)
  );
}

export function editBuildDescription(
  workflow: BuildManagementWorkflow,
  item?: BuildTreeItem
): Promise<void> {
  return runOnSelection(workflow, item, "Select a build to edit its description.", (flow, target) =>
    flow.editDescription(target)
  );
}

export function editBuildDisplayName(
  workflow: BuildManagementWorkflow,
  item?: BuildTreeItem
): Promise<void> {
  return runOnSelection(
    workflow,
    item,
    "Select a build to edit its display name.",
    (flow, target) => flow.editDisplayName(target)
  );
}
