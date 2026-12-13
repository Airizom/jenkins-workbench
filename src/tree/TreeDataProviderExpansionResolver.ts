import type * as vscode from "vscode";
import type { WorkbenchTreeElement } from "./items/WorkbenchTreeElement";
import type {
  ExpansionChildIndex,
  TreeExpansionPath,
  TreeExpansionResolveResult
} from "./TreeDataProviderTypes";
import { getWorkbenchTreeElementId, isLoadingPlaceholder } from "./TreeDataProviderUtils";

type TreeParentResolver = (
  element: WorkbenchTreeElement
) => vscode.ProviderResult<WorkbenchTreeElement>;

export class TreeDataProviderExpansionResolver {
  constructor(
    private readonly getParent: TreeParentResolver,
    private readonly getChildren: (
      element?: WorkbenchTreeElement
    ) => Promise<WorkbenchTreeElement[]>
  ) {}

  async buildExpansionPath(element: WorkbenchTreeElement): Promise<TreeExpansionPath | undefined> {
    const path: string[] = [];
    let current: WorkbenchTreeElement | undefined = element;

    while (current) {
      const id = getWorkbenchTreeElementId(current);
      if (!id) {
        return undefined;
      }
      path.push(id);
      const parent = await this.getParent(current);
      current = parent ?? undefined;
    }

    return path.length > 0 ? path.reverse() : undefined;
  }

  async resolveExpansionPath(
    path: TreeExpansionPath,
    index: ExpansionChildIndex = new Map()
  ): Promise<TreeExpansionResolveResult> {
    let parent: WorkbenchTreeElement | undefined;

    for (const id of path) {
      let siblings = index.get(parent);
      let pending = false;
      if (!siblings) {
        siblings = new Map();
        index.set(parent, siblings);
        pending = indexChildren(await this.getChildren(parent), siblings);
        // Never retain a placeholder across a retry.
        if (pending) index.delete(parent);
      }
      const match = siblings.get(id);
      if (!match) {
        return {
          element: undefined,
          pending,
          pendingElement: pending ? parent : undefined
        };
      }
      parent = match;
    }

    return { element: parent, pending: false };
  }
}

function indexChildren(
  children: WorkbenchTreeElement[],
  siblings: Map<string, WorkbenchTreeElement>
): boolean {
  let pending = false;
  for (const child of children) {
    const id = getWorkbenchTreeElementId(child);
    if (id) siblings.set(id, child);
    pending ||= isLoadingPlaceholder(child);
  }
  return pending;
}
