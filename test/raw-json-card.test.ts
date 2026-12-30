// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { RawJsonCard } from "../src/panels/nodeDetails/webview/components/nodeDetails/RawJsonCard";

it("starts closed and toggles Raw JSON independently of Copy", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const onCopyJson = vi.fn();
  try {
    act(() =>
      root.render(createElement(RawJsonCard, { rawJson: "{}", advancedLoaded: true, onCopyJson }))
    );
    const [trigger, copy] = container.querySelectorAll("button");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    act(() => copy.click());
    expect(onCopyJson).toHaveBeenCalledOnce();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    act(() => trigger.click());
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    act(() => trigger.click());
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
