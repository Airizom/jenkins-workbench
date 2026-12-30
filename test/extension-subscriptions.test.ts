import { expect, it, vi } from "vitest";
import type * as vscode from "vscode";
import type { ExtensionContainer } from "../src/extension/container/ExtensionContainer";
import * as stub from "./helpers/vscodeStub";

const changes = new stub.EventEmitter<vscode.ConfigurationChangeEvent>();
const getConfiguration = vi.fn(() => ({ get: vi.fn() }));
vi.doMock("vscode", () => ({
  ...stub,
  workspace: { onDidChangeConfiguration: changes.event, getConfiguration }
}));
const { registerExtensionSubscriptions } = await import("../src/extension/ExtensionSubscriptions");

it("reads settings once per relevant event and clears cached builds only for fetch changes", () => {
  const refreshViewOnly = vi.fn();
  const updateBuildTooltipOptions = vi.fn();
  const updateRequestTimeoutMs = vi.fn();
  const services = {
    viewStateStore: { onDidChange: vi.fn() },
    environmentStore: { onDidChange: vi.fn() },
    treeView: { onDidExpandElement: vi.fn(), onDidCollapseElement: vi.fn() },
    statusRefreshService: { onDidTick: vi.fn() },
    refreshHost: { refreshViewOnly },
    treeDataProvider: { updateBuildTooltipOptions, updateBuildListFetchOptions: vi.fn() },
    clientProvider: { updateRequestTimeoutMs }
  };
  registerExtensionSubscriptions(
    { subscriptions: [] } as unknown as vscode.ExtensionContext,
    { get: (key: keyof typeof services) => services[key] } as unknown as ExtensionContainer
  );
  const fire = (...keys: string[]) => {
    const affectsConfiguration = vi.fn((section: string) => keys.includes(section));
    changes.fire({ affectsConfiguration });
    return affectsConfiguration;
  };

  fire("editor.fontSize");
  expect(getConfiguration).not.toHaveBeenCalled();
  expect(refreshViewOnly).not.toHaveBeenCalled();

  const checked = fire(
    "jenkinsWorkbench.requestTimeoutSeconds",
    "jenkinsWorkbench.buildTooltips.parameters.maskValue",
    "jenkinsWorkbench.buildTooltips.parameters.allowList"
  );
  expect(checked).not.toHaveBeenCalledWith("jenkinsWorkbench.buildTooltips.parameters.maskValue");
  expect(getConfiguration).toHaveBeenCalledTimes(1);
  expect(updateRequestTimeoutMs).toHaveBeenCalledTimes(1);
  expect(updateBuildTooltipOptions).toHaveBeenCalledTimes(1);
  expect(refreshViewOnly).toHaveBeenCalledExactlyOnceWith({ clearDataCache: false });

  fire("jenkinsWorkbench.buildTooltips.includeDetails");
  fire("jenkinsWorkbench.buildTooltips.parameters.enabled");
  expect(refreshViewOnly).toHaveBeenNthCalledWith(2, { clearDataCache: true });
  expect(refreshViewOnly).toHaveBeenNthCalledWith(3, { clearDataCache: true });
  expect(getConfiguration).toHaveBeenCalledTimes(3);
});
