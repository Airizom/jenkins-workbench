import assert from "node:assert/strict";
import { afterEach, describe, it, vi } from "vitest";

vi.mock("../src/extension/contextKeys", () => ({
  syncNoEnvironmentsContext: vi.fn(() => Promise.reject(new Error("context failed")))
}));

import { createExtensionRefreshHost } from "../src/extension/ExtensionRefreshHost";
import type { JenkinsQueuePoller } from "../src/queue/JenkinsQueuePoller";
import type { JenkinsEnvironmentStore } from "../src/storage/JenkinsEnvironmentStore";
import type { JenkinsWorkbenchTreeDataProvider } from "../src/tree/TreeDataProvider";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("createExtensionRefreshHost", () => {
  it("handles background failures after a successful full environment refresh", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);

    try {
      const environmentStore = {
        listEnvironmentsWithScope: () => Promise.reject(new Error("list failed"))
      } as unknown as JenkinsEnvironmentStore;
      const treeDataProvider = {
        fullEnvironmentRefresh: () => true
      } as unknown as JenkinsWorkbenchTreeDataProvider;
      const updateEnvironment = vi.fn();
      const queuePoller = { updateEnvironment } as unknown as JenkinsQueuePoller;

      const host = createExtensionRefreshHost(environmentStore, treeDataProvider, queuePoller);
      const result = host.fullEnvironmentRefresh({ environmentId: "env-1" });

      assert.deepEqual(result, { executed: true });
      await new Promise((resolve) => setTimeout(resolve, 0));

      assert.deepEqual(unhandled, []);
      assert.equal(updateEnvironment.mock.calls.length, 0);
      assert.equal(warn.mock.calls.length, 2);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("copies the display name into the queue environment", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const environmentStore = {
      listEnvironmentsWithScope: async () => [
        { id: "env-1", scope: "global", url: "https://jenkins.example/", name: "Production" }
      ]
    } as unknown as JenkinsEnvironmentStore;
    const updateEnvironment = vi.fn();
    const host = createExtensionRefreshHost(
      environmentStore,
      { fullEnvironmentRefresh: () => true } as unknown as JenkinsWorkbenchTreeDataProvider,
      { updateEnvironment } as unknown as JenkinsQueuePoller
    );

    host.fullEnvironmentRefresh({ environmentId: "env-1" });
    await new Promise((resolve) => setTimeout(resolve, 0));

    assert.deepEqual(updateEnvironment.mock.calls, [
      [
        {
          environmentId: "env-1",
          scope: "global",
          url: "https://jenkins.example/",
          name: "Production",
          username: undefined
        }
      ]
    ]);
  });

  it("stops queue polling instead of refreshing an environment that needs sign-in", () => {
    const signedOut = { environmentId: "settings:ci", scope: "workspace", url: "https://ci/" };
    const signedIn = { environmentId: "env-1", scope: "global", url: "https://jenkins/" };
    const refreshQueueOnly = vi.fn();
    const clearEnvironment = vi.fn();
    const host = createExtensionRefreshHost(
      {} as JenkinsEnvironmentStore,
      {
        isSignInRequired: (environment: { environmentId: string }) =>
          environment.environmentId === "settings:ci",
        refreshQueueOnly
      } as unknown as JenkinsWorkbenchTreeDataProvider,
      { clearEnvironment } as unknown as JenkinsQueuePoller
    );

    host.refreshQueueOnly(signedOut as never);
    host.refreshQueueOnly(signedIn as never);

    assert.deepEqual(clearEnvironment.mock.calls, [[signedOut]]);
    assert.deepEqual(refreshQueueOnly.mock.calls, [[signedIn, true]]);
  });
});
