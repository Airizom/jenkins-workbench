import * as vscode from "vscode";
import type { WorkbenchTreeElement } from "../tree/TreeItems";
import type { BulkActionService } from "./bulk/BulkActionService";
import type { BulkAction } from "./bulk/BulkActionTargets";
import type { TreeBulkSelection } from "./bulk/TreeBulkSelection";
import { pickBulk } from "./palette/ActiveBulk";
import type { PaletteTargets } from "./palette/PaletteTargets";

export interface BulkCommandDependencies {
  palette?: PaletteTargets;
  bulkActionService: Pick<BulkActionService, "run">;
  treeBulkSelection: Pick<TreeBulkSelection, "resolve">;
}

function isTreeArgument(item: unknown) {
  return !!item && typeof item === "object" && !("picked" in item);
}

async function pickCurrentTargets(palette: PaletteTargets, action: BulkAction) {
  const picked = await pickBulk(palette, action);
  if (!picked?.length) return;
  if (picked.some((target) => !palette.current(target.item.environment))) {
    void vscode.window.showWarningMessage(
      "The selected Jenkins environment changed. Select the target again."
    );
    return;
  }
  return picked;
}

export function createBulkCommandHandler(
  dependencies: BulkCommandDependencies,
  action: BulkAction,
  single = false
): (item?: WorkbenchTreeElement, selection?: readonly WorkbenchTreeElement[]) => Promise<void> {
  return async (item, selection) => {
    if (item !== undefined && !isTreeArgument(item)) return;
    if (selection !== undefined && (!Array.isArray(selection) || !selection.every(isTreeArgument)))
      return;
    const { palette, bulkActionService } = dependencies;
    if (!single && item === undefined && palette) {
      if (selection?.length) return bulkActionService.run(action, selection);
      const picked = await pickCurrentTargets(palette, action);
      if (picked) await bulkActionService.run(action, picked);
      return;
    }
    if (single) return bulkActionService.run(action, item ? [item] : []);
    return bulkActionService.run(action, dependencies.treeBulkSelection.resolve(item, selection));
  };
}
