import { expect, it, vi } from "vitest";
import { getVsCodeApi } from "../src/panels/shared/webview/lib/vscodeApi";

it("acquires the API and applies injected state once even during reentrant access", () => {
  const state = { tab: "logs" };
  const api = { postMessage: vi.fn(), setState: vi.fn() };
  api.setState.mockImplementationOnce(() => expect(getVsCodeApi()).toBe(api));
  const acquireVsCodeApi = vi.fn(() => api);
  vi.stubGlobal("window", { acquireVsCodeApi, __JENKINS_WORKBENCH_PANEL_STATE__: state });
  try {
    expect(getVsCodeApi()).toBe(api);
    expect(getVsCodeApi()).toBe(api);
    expect(acquireVsCodeApi).toHaveBeenCalledTimes(1);
    expect(api.setState).toHaveBeenCalledExactlyOnceWith(state);
  } finally {
    vi.unstubAllGlobals();
  }
});
