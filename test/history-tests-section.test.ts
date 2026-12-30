// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { analyzeTests, normalizeHistoryReport } from "../src/history/HistoryAnalysis";
import { emptyHistory, normalizeHistoryUi } from "../src/panels/jobHistory/shared/HistoryContracts";
import * as presentation from "../src/panels/jobHistory/webview/historyPresentation";
import { HistoryTestsSection } from "../src/panels/jobHistory/webview/HistoryTestsSection";

it("reuses sorted test history across page changes and row expansion", () => {
  const cases = Array.from({ length: 5000 }, (_, i) => ({ name: `test${i}`, status: "PASSED" }));
  const report = normalizeHistoryReport({ suites: [{ name: "suite", cases }] });
  const build = { number: 1, url: "https://jenkins.test/job/a/1/" };
  const model = { ...emptyHistory(), tests: analyzeTests([{ build, report }]) };
  const ui = normalizeHistoryUi({ sort: "name" });
  const container = document.createElement("div");
  const root = createRoot(container);
  const filter = vi.spyOn(presentation, "filterTests");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  function render(state: typeof ui) {
    act(() =>
      root.render(
        createElement(HistoryTestsSection, { model, ui: state, setUi: render, send: vi.fn() })
      )
    );
  }
  try {
    render(ui);
    act(() => container.querySelector<HTMLButtonElement>("nav button:last-child")?.click());
    expect(container.textContent).toContain("51–100 of 5000");
    act(() => container.querySelector<HTMLButtonElement>("tbody button")?.click());
    expect(container.textContent).toContain("Outcomes by build");
    expect(filter).toHaveBeenCalledTimes(1);
    render({ ...ui, search: "test1" });
    expect(filter).toHaveBeenCalledTimes(2);
  } finally {
    act(() => root.unmount());
    filter.mockRestore();
    vi.unstubAllGlobals();
  }
});
