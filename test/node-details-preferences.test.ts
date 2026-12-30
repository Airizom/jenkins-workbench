// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { emptyNodeAgentLogState } from "../src/panels/nodeDetails/shared/NodeAgentLogContracts";
import { NodeDetailsApp } from "../src/panels/nodeDetails/webview/NodeDetailsApp";
import { useNodeDetailsMessages } from "../src/panels/nodeDetails/webview/hooks/useNodeDetailsMessages";

vi.mock("../src/panels/nodeDetails/webview/hooks/useNodeDetailsMessages", () => ({
  useNodeDetailsMessages: vi.fn()
}));

it("sends both node preferences on mount and only the changed preference afterward", () => {
  const postMessage = vi.fn();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("acquireVsCodeApi", () => ({ postMessage }));
  const root = createRoot(document.createElement("div"));
  try {
    act(() => root.render(createElement(NodeDetailsApp)));
    expect(postMessage.mock.calls).toEqual([
      [{ type: "setNodeAgentLogFollowing", following: true }],
      [{ type: "setNodeDetailsTab", tab: "overview" }]
    ]);

    const [dispatch] = vi.mocked(useNodeDetailsMessages).mock.calls[0];
    postMessage.mockClear();
    act(() => dispatch({ type: "selectTab", tab: "queue" }));
    expect(postMessage).toHaveBeenCalledExactlyOnceWith({
      type: "setNodeDetailsTab",
      tab: "queue"
    });

    postMessage.mockClear();
    act(() => dispatch({ type: "updateNodeAgentLog", payload: emptyNodeAgentLogState(false) }));
    expect(postMessage).toHaveBeenCalledExactlyOnceWith({
      type: "setNodeAgentLogFollowing",
      following: false
    });
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
