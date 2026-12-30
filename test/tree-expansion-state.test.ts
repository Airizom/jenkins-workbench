import assert from "node:assert/strict";
import { describe, it, vi } from "vitest";
import type {
  TreeExpansionPath,
  TreeExpansionResolver,
  TreeExpansionResolveResult
} from "../src/tree/TreeDataProviderTypes";
import type { WorkbenchTreeElement } from "../src/tree/items/WorkbenchTreeElement";
import * as vscodeStub from "./helpers/vscodeStub";

let runCollapseCommand: (() => void) | undefined;
const collapseCommands: string[] = [];
vi.doMock("vscode", () => ({
  ...vscodeStub,
  commands: {
    executeCommand: async (command: string) => {
      collapseCommands.push(command);
      runCollapseCommand?.();
    }
  }
}));
const { TreeExpansionState } = await import("../src/tree/TreeExpansionState");

type Disposable = { dispose(): void };
type TreeElementEvent = { element: WorkbenchTreeElement };
type TreeElementListener = (event: TreeElementEvent) => void;

class TestTreeView {
  private readonly expandListeners = new Set<TreeElementListener>();
  private readonly collapseListeners = new Set<TreeElementListener>();
  onReveal?: (
    element: WorkbenchTreeElement,
    options?: { expand?: boolean | number; focus?: boolean; select?: boolean }
  ) => void | Promise<void>;

  readonly onDidExpandElement = (listener: TreeElementListener): Disposable => {
    this.expandListeners.add(listener);
    return {
      dispose: () => {
        this.expandListeners.delete(listener);
      }
    };
  };

  readonly onDidCollapseElement = (listener: TreeElementListener): Disposable => {
    this.collapseListeners.add(listener);
    return {
      dispose: () => {
        this.collapseListeners.delete(listener);
      }
    };
  };

  async reveal(
    element: WorkbenchTreeElement,
    options?: { expand?: boolean | number; focus?: boolean; select?: boolean }
  ): Promise<void> {
    await this.onReveal?.(element, options);
  }

  fireExpand(element: WorkbenchTreeElement): void {
    for (const listener of this.expandListeners) {
      listener({ element });
    }
  }

  fireCollapse(element: WorkbenchTreeElement): void {
    for (const listener of this.collapseListeners) {
      listener({ element });
    }
  }
}

type PendingBuild = {
  readonly element: WorkbenchTreeElement;
  readonly resolve: (path: TreeExpansionPath | undefined) => void;
};

type PendingResolve = {
  readonly path: TreeExpansionPath;
  readonly resolve: (result: TreeExpansionResolveResult) => void;
};

class ControlledExpansionResolver implements TreeExpansionResolver {
  readonly pendingBuilds: PendingBuild[] = [];
  readonly pendingResolves: PendingResolve[] = [];
  private readonly treeChangeListeners = new Set<
    (element: WorkbenchTreeElement | undefined) => void
  >();

  readonly onDidChangeTreeData = (
    listener: (element: WorkbenchTreeElement | undefined) => void
  ): Disposable => {
    this.treeChangeListeners.add(listener);
    return {
      dispose: () => {
        this.treeChangeListeners.delete(listener);
      }
    };
  };

  async buildExpansionPath(element: WorkbenchTreeElement): Promise<TreeExpansionPath | undefined> {
    return await new Promise<TreeExpansionPath | undefined>((resolve) => {
      this.pendingBuilds.push({ element, resolve });
    });
  }

  async resolveExpansionPath(path: TreeExpansionPath): Promise<TreeExpansionResolveResult> {
    return await new Promise<TreeExpansionResolveResult>((resolve) => {
      this.pendingResolves.push({ path, resolve });
    });
  }

  fireTreeChange(element?: WorkbenchTreeElement): void {
    for (const listener of this.treeChangeListeners) {
      listener(element);
    }
  }
}

function createElement(id?: string): WorkbenchTreeElement {
  return { id } as WorkbenchTreeElement;
}

async function flushPromises(): Promise<void> {
  for (let index = 0; index < 5; index += 1) {
    await Promise.resolve();
  }
}

describe("TreeExpansionState", () => {
  it("does not reveal a folder collapsed while its path lookup is pending", async () => {
    const treeView = new TestTreeView();
    const resolver = new ControlledExpansionResolver();
    const state = new TreeExpansionState(
      treeView as unknown as ConstructorParameters<typeof TreeExpansionState>[0],
      resolver
    );
    const element = createElement("folder");
    const path = ["env", "jobs", "folder"];
    let revealCount = 0;
    treeView.onReveal = () => {
      revealCount += 1;
    };

    const restore = state.restore([path]);
    treeView.fireCollapse(element);
    assert.equal(resolver.pendingBuilds.length, 1);
    assert.deepEqual(state.snapshot(), []);

    resolver.pendingResolves[0].resolve({ element, pending: false });
    await restore;
    assert.equal(revealCount, 0);
    assert.deepEqual(state.snapshot(), []);

    resolver.pendingBuilds[0].resolve(path);
    await flushPromises();
    assert.deepEqual(state.snapshot(), []);
    state.dispose();
  });

  it("collapses a folder again when a restore reveal completes after user collapse", async () => {
    const treeView = new TestTreeView();
    const resolver = new ControlledExpansionResolver();
    const element = createElement("folder");
    let visibleExpanded = false;
    const state = new TreeExpansionState(
      treeView as unknown as ConstructorParameters<typeof TreeExpansionState>[0],
      resolver
    );
    const path = ["env", "jobs", "folder"];
    let finishReveal: (() => void) | undefined;
    treeView.onReveal = (revealedElement, options) => {
      assert.equal(revealedElement, element);
      if (options?.expand === false) {
        assert.equal(options.focus, true);
        assert.equal(options.select, true);
        return;
      }
      return new Promise<void>((resolve) => {
        finishReveal = () => {
          visibleExpanded = true;
          treeView.fireExpand(element);
          resolve();
        };
      });
    };
    collapseCommands.length = 0;
    runCollapseCommand = () => {
      visibleExpanded = false;
    };

    const restore = state.restore([path]);
    resolver.pendingResolves[0].resolve({ element, pending: false });
    await flushPromises();
    assert.ok(finishReveal);

    treeView.fireCollapse(element);
    finishReveal();
    await restore;
    assert.deepEqual(collapseCommands, ["list.collapse"]);
    assert.equal(visibleExpanded, false);
    assert.deepEqual(state.snapshot(), []);

    resolver.pendingBuilds[0].resolve(path);
    await flushPromises();
    assert.deepEqual(state.snapshot(), []);
    runCollapseCommand = undefined;
    state.dispose();
  });

  it("recollapses an ancestor when a descendant reveal completes later", async () => {
    const treeView = new TestTreeView();
    const resolver = new ControlledExpansionResolver();
    const state = new TreeExpansionState(
      treeView as unknown as ConstructorParameters<typeof TreeExpansionState>[0],
      resolver
    );
    const ancestor = createElement("ancestor");
    const descendant = createElement("descendant");
    const path = ["env", "jobs", "ancestor", "descendant"];
    let finishReveal: (() => void) | undefined;
    let focusedElement: WorkbenchTreeElement | undefined;
    let ancestorExpanded = false;
    treeView.onReveal = (element, options) => {
      if (options?.expand === false) {
        focusedElement = element;
        return;
      }
      assert.equal(element, descendant);
      return new Promise<void>((resolve) => {
        finishReveal = () => {
          ancestorExpanded = true;
          treeView.fireExpand(descendant);
          resolve();
        };
      });
    };
    collapseCommands.length = 0;
    runCollapseCommand = () => {
      assert.equal(focusedElement, ancestor);
      ancestorExpanded = false;
    };

    const restore = state.restore([path]);
    resolver.pendingResolves[0].resolve({ element: descendant, pending: false });
    await flushPromises();
    assert.ok(finishReveal);

    treeView.fireCollapse(ancestor);
    finishReveal();
    await restore;
    assert.deepEqual(collapseCommands, ["list.collapse"]);
    assert.equal(ancestorExpanded, false);
    assert.deepEqual(state.snapshot(), []);

    resolver.pendingBuilds[0].resolve(path.slice(0, -1));
    await flushPromises();
    runCollapseCommand = undefined;
    state.dispose();
  });

  it.each(["same", "replacement"])(
    "preserves an ancestor reopened with the %s element during a pending descendant reveal",
    async (elementKind) => {
      const treeView = new TestTreeView();
      const resolver = new ControlledExpansionResolver();
      const state = new TreeExpansionState(
        treeView as unknown as ConstructorParameters<typeof TreeExpansionState>[0],
        resolver
      );
      const ancestor = createElement("ancestor");
      const descendant = createElement("descendant");
      const ancestorPath = ["env", "jobs", "ancestor"];
      const path = [...ancestorPath, "descendant"];
      let finishReveal: (() => void) | undefined;
      let revealCount = 0;
      treeView.onReveal = () => {
        revealCount += 1;
        if (revealCount === 1) {
          return new Promise<void>((resolve) => {
            finishReveal = resolve;
          });
        }
        return undefined;
      };
      collapseCommands.length = 0;

      const restore = state.restore([path]);
      resolver.pendingResolves[0].resolve({ element: descendant, pending: false });
      await flushPromises();
      assert.ok(finishReveal);

      treeView.fireCollapse(ancestor);
      resolver.pendingBuilds[0].resolve(ancestorPath);
      await flushPromises();
      assert.deepEqual(state.snapshot(), []);

      treeView.fireExpand(elementKind === "same" ? ancestor : createElement("ancestor"));
      resolver.pendingBuilds[1].resolve(ancestorPath);
      await flushPromises();
      assert.deepEqual(state.snapshot(), [ancestorPath]);

      finishReveal();
      await restore;
      assert.deepEqual(collapseCommands, []);
      assert.equal(revealCount, 1);
      assert.deepEqual(state.snapshot(), [ancestorPath]);
      state.dispose();
    }
  );

  it("does not restore an expansion when a later collapse resolves first", async () => {
    const treeView = new TestTreeView();
    const resolver = new ControlledExpansionResolver();
    const state = new TreeExpansionState(
      treeView as unknown as ConstructorParameters<typeof TreeExpansionState>[0],
      resolver
    );
    const element = createElement();
    const path = ["env", "jobs", "folder"];

    treeView.fireExpand(element);
    treeView.fireCollapse(element);
    assert.equal(resolver.pendingBuilds.length, 2);

    resolver.pendingBuilds[1].resolve(path);
    await flushPromises();
    assert.deepEqual(state.snapshot(), []);

    resolver.pendingBuilds[0].resolve(path);
    await flushPromises();
    assert.deepEqual(state.snapshot(), []);

    state.dispose();
  });

  it("keeps a newer expansion when an older restore cannot resolve the same path", async () => {
    const treeView = new TestTreeView();
    const resolver = new ControlledExpansionResolver();
    const state = new TreeExpansionState(
      treeView as unknown as ConstructorParameters<typeof TreeExpansionState>[0],
      resolver
    );
    const path = ["env", "jobs"];
    const restore = state.restore([path]);
    treeView.fireExpand(createElement("jobs"));
    resolver.pendingBuilds[0].resolve([...path]);
    await flushPromises();

    resolver.pendingResolves[0].resolve({ pending: false });
    await restore;

    const snapshot = state.snapshot();
    assert.deepEqual(snapshot, [path]);
    snapshot[0].pop();
    assert.deepEqual(state.snapshot(), [path]);
    state.dispose();
  });

  it("tracks user expansion and collapse events while a restore is resolving", async () => {
    const treeView = new TestTreeView();
    const resolver = new ControlledExpansionResolver();
    const state = new TreeExpansionState(
      treeView as unknown as ConstructorParameters<typeof TreeExpansionState>[0],
      resolver
    );
    const restoredElement = createElement();
    const userExpandedElement = createElement();
    const restoredPath = ["env", "jobs", "restored"];
    const userExpandedPath = ["env", "jobs", "user-expanded"];

    treeView.fireExpand(restoredElement);
    resolver.pendingBuilds[0].resolve(restoredPath);
    await flushPromises();

    const restore = state.restore([restoredPath]);
    assert.equal(resolver.pendingResolves.length, 1);

    treeView.fireCollapse(restoredElement);
    treeView.fireExpand(userExpandedElement);
    resolver.pendingBuilds[1].resolve(restoredPath);
    resolver.pendingBuilds[2].resolve(userExpandedPath);
    await flushPromises();
    assert.deepEqual(state.snapshot(), [userExpandedPath]);

    resolver.pendingResolves[0].resolve({ element: restoredElement, pending: false });
    await restore;
    assert.deepEqual(state.snapshot(), [userExpandedPath]);

    state.dispose();
  });

  it("preserves a user collapse during overlapping restores", async () => {
    const treeView = new TestTreeView();
    const resolver = new ControlledExpansionResolver();
    const state = new TreeExpansionState(
      treeView as unknown as ConstructorParameters<typeof TreeExpansionState>[0],
      resolver
    );
    const element = createElement();
    const path = ["env", "jobs", "folder"];

    const firstRestore = state.restore([path]);
    const secondRestore = state.restore([path]);
    assert.equal(resolver.pendingResolves.length, 2);

    treeView.fireCollapse(element);
    resolver.pendingBuilds[0].resolve(path);
    await flushPromises();

    resolver.pendingResolves[0].resolve({ element, pending: false });
    resolver.pendingResolves[1].resolve({ element, pending: false });
    await Promise.all([firstRestore, secondRestore]);
    assert.deepEqual(state.snapshot(), []);

    state.dispose();
  });

  it("suppresses only expansion events emitted by an active programmatic reveal", async () => {
    const treeView = new TestTreeView();
    const resolver = new ControlledExpansionResolver();
    const state = new TreeExpansionState(
      treeView as unknown as ConstructorParameters<typeof TreeExpansionState>[0],
      resolver
    );
    const element = createElement();
    const path = ["env", "jobs", "folder"];
    treeView.onReveal = (revealedElement) => treeView.fireExpand(revealedElement);

    const restore = state.restore([path]);
    resolver.pendingResolves[0].resolve({ element, pending: false });
    await restore;

    assert.equal(resolver.pendingBuilds.length, 0);
    assert.deepEqual(state.snapshot(), [path]);

    state.dispose();
  });

  it("waits for the pending path element instead of unrelated targeted changes", async () => {
    const treeView = new TestTreeView();
    const resolver = new ControlledExpansionResolver();
    const state = new TreeExpansionState(
      treeView as unknown as ConstructorParameters<typeof TreeExpansionState>[0],
      resolver
    );
    const pendingElement = createElement("jobs");
    const resolvedElement = createElement();
    const path = ["env", "jobs", "folder"];

    const restore = state.restore([path]);
    resolver.pendingResolves[0].resolve({
      pending: true,
      pendingElement
    });
    await flushPromises();

    resolver.fireTreeChange(createElement("activity"));
    resolver.fireTreeChange(createElement("queue"));
    resolver.fireTreeChange(createElement("nodes"));
    await flushPromises();
    assert.equal(resolver.pendingResolves.length, 1);

    const equivalentPendingElement = createElement("jobs");
    assert.notEqual(equivalentPendingElement, pendingElement);
    resolver.fireTreeChange(equivalentPendingElement);
    await flushPromises();
    assert.equal(resolver.pendingResolves.length, 2);
    resolver.pendingResolves[1].resolve({ element: resolvedElement, pending: false });

    await restore;
    assert.deepEqual(state.snapshot(), [path]);
    state.dispose();
  });

  it("drops collapse records once no earlier operation is in flight", async () => {
    const treeView = new TestTreeView();
    const resolver = new ControlledExpansionResolver();
    const state = new TreeExpansionState(
      treeView as unknown as ConstructorParameters<typeof TreeExpansionState>[0],
      resolver
    );
    const collapsedPathOperations = (
      state as unknown as { collapsedPathOperations: Map<string, unknown> }
    ).collapsedPathOperations;
    const element = createElement("folder");
    const path = ["env", "jobs", "folder"];

    for (let cycle = 0; cycle < 2; cycle += 1) {
      treeView.fireCollapse(element);
      resolver.pendingBuilds.shift()?.resolve(path);
      await flushPromises();
      assert.equal(collapsedPathOperations.size, 0);

      treeView.fireExpand(element);
      resolver.pendingBuilds.shift()?.resolve(path);
      await flushPromises();
      assert.equal(collapsedPathOperations.size, 0);
      assert.deepEqual(state.snapshot(), [path]);
    }

    const restore = state.restore([path]);
    treeView.fireCollapse(element);
    resolver.pendingBuilds.shift()?.resolve(path);
    await flushPromises();
    assert.equal(collapsedPathOperations.size, 1);

    let revealCount = 0;
    treeView.onReveal = () => {
      revealCount += 1;
    };
    resolver.pendingResolves[0].resolve({ element, pending: false });
    await restore;
    assert.equal(revealCount, 0);
    assert.deepEqual(state.snapshot(), []);
    assert.equal(collapsedPathOperations.size, 0);

    state.dispose();
  });

  it("observes a tree change fired while a pending path resolution completes", async () => {
    const treeView = new TestTreeView();
    const resolver = new ControlledExpansionResolver();
    const state = new TreeExpansionState(
      treeView as unknown as ConstructorParameters<typeof TreeExpansionState>[0],
      resolver
    );
    const pendingElement = createElement("jobs");
    const resolvedElement = createElement("folder");
    const path = ["env", "jobs", "folder"];

    const restore = state.restore([path]);
    resolver.pendingResolves[0].resolve({ pending: true, pendingElement });
    resolver.fireTreeChange(pendingElement);
    await flushPromises();

    assert.equal(resolver.pendingResolves.length, 2);
    resolver.pendingResolves[1].resolve({ element: resolvedElement, pending: false });
    await restore;

    assert.deepEqual(state.snapshot(), [path]);
    state.dispose();
  });
});
