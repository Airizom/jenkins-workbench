import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it } from "vitest";
import type { CompareSectionStatus } from "../src/panels/buildCompare/shared/BuildCompareContracts";
import { CompareItemsSection } from "../src/panels/buildCompare/webview/components/buildCompare/shared/CompareItemsSection";
import type { SectionCardDisclosureProps } from "../src/panels/buildCompare/webview/components/buildCompare/shared/SectionCard";

function renderSection(
  status: CompareSectionStatus,
  items: string[] = [],
  emptyLabel?: string
): string {
  return renderToStaticMarkup(
    createElement(CompareItemsSection<string>, {
      title: "Parameter Diff",
      summary: "Comparison summary",
      detail: "Why it looks this way",
      status,
      emptyLabel,
      items,
      renderItems: (visible) => visible.join(", ")
    })
  );
}

describe("CompareItemsSection", () => {
  it("renders an empty section as a compact heading with its summary, not an empty-state box", () => {
    for (const status of ["empty", "loading", "error", "unavailable"] as const) {
      const html = renderSection(status);
      assert.match(html, /Comparison summary/);
      assert.match(html, /Why it looks this way/);
      // Nothing to expand: no disclosure button and no placeholder copy.
      assert.doesNotMatch(html, /<button/);
      assert.doesNotMatch(html, /Comparison (is loading|failed|data is unavailable)\./);
    }
  });

  it("forwards the custom empty badge label to SectionCard", () => {
    assert.match(renderSection("empty", [], "No parameter changes"), /No parameter changes/);
  });

  it("renders the items behind a disclosure when there are any", () => {
    const html = renderSection("available", ["alpha", "beta"]);
    assert.match(html, /alpha, beta/);
    assert.match(html, /<h3[^>]*><button[^>]*aria-expanded="true"/);
  });

  it("requires onOpenChange whenever open is controlled", () => {
    const controlled: SectionCardDisclosureProps = { open: false, onOpenChange: () => {} };
    const uncontrolled: SectionCardDisclosureProps = { onOpenChange: () => {} };
    // @ts-expect-error A controlled `open` without `onOpenChange` would ignore toggles.
    const halfControlled: SectionCardDisclosureProps = { open: true };
    assert.ok(controlled && uncontrolled && halfControlled);

    const html = renderToStaticMarkup(
      createElement(CompareItemsSection<string>, {
        title: "Parameter Diff",
        summary: "Comparison summary",
        status: "available",
        items: ["alpha"],
        renderItems: (visible) => visible.join(", "),
        ...controlled
      })
    );
    assert.match(html, /<h3[^>]*><button[^>]*aria-expanded="false"/);
  });
});
