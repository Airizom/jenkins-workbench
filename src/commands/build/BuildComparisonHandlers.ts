import * as vscode from "vscode";
import { BuildTreeItem, type WorkbenchTreeElement } from "../../tree/TreeItems";
import { selectionError } from "../../ui/PickerFlow";
import { treeBuildActionTarget } from "./BuildCommandTargets";
import { comparisonPair, MISSING_JOB } from "./BuildComparisonPair";
import type { BuildComparisonWorkflow } from "./BuildComparisonWorkflow";

export async function compareWithBuild(workflow: BuildComparisonWorkflow, item?: BuildTreeItem) {
  if (item === undefined) return workflow.open();
  const target = treeBuildActionTarget(item);
  if (!target) {
    void vscode.window.showInformationMessage(MISSING_JOB);
    return;
  }
  await workflow.open(target);
}

export function selectedComparison(items: readonly WorkbenchTreeElement[]) {
  const [a, b] = items;
  if (items.length !== 2 || !(a instanceof BuildTreeItem) || !(b instanceof BuildTreeItem))
    throw new Error("Select exactly two completed builds of the same job.");
  const left = treeBuildActionTarget(a);
  const right = treeBuildActionTarget(b);
  if (!left || !right) throw new Error(MISSING_JOB);
  return left.buildNumber < right.buildNumber
    ? comparisonPair(left, right)
    : comparisonPair(right, left);
}

export async function compareSelectedBuilds(
  workflow: BuildComparisonWorkflow,
  items: readonly WorkbenchTreeElement[]
) {
  try {
    await workflow.launch(selectedComparison(items));
  } catch (error) {
    void vscode.window.showErrorMessage(selectionError(error));
  }
}
