// @vitest-environment jsdom
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, it, vi } from "vitest";
import { OffsetPagination } from "../src/panels/buildDetails/webview/components/OffsetPagination";

const container = document.createElement("div");
let root: ReturnType<typeof createRoot>;

afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

it.each([
  { offset: 0, count: 10, range: "1–10", targets: [10] },
  { offset: 10, count: 10, range: "11–20", targets: [0, 20] },
  { offset: 20, count: 3, range: "21–23", targets: [10] },
  { offset: 10, count: 10, range: "11–20", targets: [], loading: true }
])("paginates $range with targets $targets", ({ offset, count, range, targets, loading }) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(container);
  const onPage = vi.fn();
  act(() =>
    root.render(
      createElement(OffsetPagination, {
        offset,
        count,
        total: 23,
        pageSize: 10,
        onPage,
        standalone: loading,
        disabled: loading
      })
    )
  );
  assert.equal(container.querySelector('[role="status"]')?.textContent, `${range} of 23`);
  const [previous, next] = container.querySelectorAll("button");
  assert.equal(previous.disabled, !!loading || offset === 0);
  assert.equal(next.disabled, !!loading || offset === 20);
  previous.click();
  next.click();
  assert.deepEqual(onPage.mock.calls.flat(), targets);
});
