// @vitest-environment jsdom
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { nodeDetailsScenarios } from "../dev/webview-preview/fixtures/nodeDetails";
import { NodeDetailsApp } from "../src/panels/nodeDetails/webview/NodeDetailsApp";
import { describe, it, vi } from "vitest";
import {
  isNodeDetailsTab,
  NODE_DETAILS_TABS,
  type NodeDetailsTab
} from "../src/panels/nodeDetails/shared/NodeDetailsTabs";

let selectTab: (tab: NodeDetailsTab) => void;
vi.mock("../src/panels/nodeDetails/webview/components/nodeDetails/NodeDetailsTabs", () => ({
  NodeDetailsTabs: ({ onDiagnosticsToggle }: { onDiagnosticsToggle: typeof selectTab }) => {
    selectTab = onDiagnosticsToggle;
    return null;
  }
}));

describe("Node Details tab values", () => {
  it("recognizes every declared tab value", () => {
    for (const value of Object.values(NODE_DETAILS_TABS)) {
      assert.equal(isNodeDetailsTab(value), true);
    }
  });

  it("rejects an unknown tab value", () => {
    assert.equal(isNodeDetailsTab("diagnostic"), false);
  });
});

it("requests diagnostics only when neither loaded nor pending", () => {
  const postMessage = vi.fn();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("acquireVsCodeApi", () => ({ postMessage }));
  const root = createRoot(document.createElement("div"));
  const requests = () =>
    postMessage.mock.calls.filter(([m]) => m.type === "loadAdvancedNodeDetails").length;
  try {
    for (const advancedLoaded of [true, false]) {
      vi.stubGlobal("__INITIAL_STATE__", { ...nodeDetailsScenarios.online, advancedLoaded });
      act(() => root.render(createElement(NodeDetailsApp, { key: String(advancedLoaded) })));
      act(() => selectTab(NODE_DETAILS_TABS.EXECUTORS));
      assert.equal(requests(), 0);
      act(() => selectTab(NODE_DETAILS_TABS.DIAGNOSTICS));
      assert.equal(requests(), advancedLoaded ? 0 : 1);
    }
    act(() => selectTab(NODE_DETAILS_TABS.EXECUTORS));
    act(() => selectTab(NODE_DETAILS_TABS.DIAGNOSTICS));
    assert.equal(requests(), 1);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
