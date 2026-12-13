import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, it, vi } from "vitest";
import { nodeDetailsScenarios } from "../dev/webview-preview/fixtures/nodeDetails";
import type { NodeDetailsViewModel } from "../src/panels/nodeDetails/shared/NodeDetailsContracts";
import { NodeDetailsApp } from "../src/panels/nodeDetails/webview/NodeDetailsApp";

function render(model?: NodeDetailsViewModel): string {
  vi.stubGlobal("window", { __INITIAL_STATE__: model });
  return renderToStaticMarkup(createElement(NodeDetailsApp));
}

afterEach(() => vi.unstubAllGlobals());

describe("NodeDetailsApp", () => {
  it("shows initial loading until a node response arrives", () => {
    const html = render();
    assert.match(html, /Loading/);
    assert.doesNotMatch(html, /Node details unavailable/);
  });

  it("renders online and offline nodes with the applicable primary action", () => {
    const online = render(nodeDetailsScenarios.online);
    assert.match(online, /Take offline/);
    const offline = render({
      ...nodeDetailsScenarios.online,
      statusClass: "temporary",
      canTakeOffline: false,
      canBringOnline: true
    });
    assert.match(offline, /Bring online/);
    assert.doesNotMatch(offline, /Take offline/);
    const unavailableActions = render({
      ...nodeDetailsScenarios.online,
      canTakeOffline: false,
      canBringOnline: false,
      updatedAt: "invalid"
    });
    assert.doesNotMatch(unavailableActions, /Take offline|Bring online/);
  });

  it("shows a retryable initial failure without presenting an unknown node", () => {
    const html = render({
      ...nodeDetailsScenarios.online,
      detailsAvailable: false,
      errors: ["Permission denied"]
    });
    assert.match(html, /Node details unavailable/);
    assert.match(html, /Permission denied/);
    assert.match(html, /Retry/);
    assert.match(html, /Open in Jenkins/);
    assert.doesNotMatch(html, /Node actions/);
    assert.doesNotMatch(
      render({
        ...nodeDetailsScenarios.online,
        detailsAvailable: false,
        errors: ["Connection failed"],
        url: undefined
      }),
      /Open in Jenkins/
    );
  });
});

it("shows a retryable unavailable queue without claiming there are no matches", () => {
  const html = render(nodeDetailsScenarios.queueUnavailable);
  assert.match(html, /Queue unavailable/);
  assert.match(html, /Retry/);
  assert.doesNotMatch(html, /No queued builds|Queue is empty|>0<\/span>/);
  assert.match(render(nodeDetailsScenarios.idle), /No queued builds/);
});

it("previews running work on small nodes and keeps the slot grid on large nodes", () => {
  const model = nodeDetailsScenarios.online;
  const html = render(model);
  assert.match(html, /Running builds/);
  assert.match(html, /web-app » main #1483/);
  assert.match(html, /1m 40s · 42%/);
  assert.doesNotMatch(html, /executor-slot-grid/);
  const large = render({
    ...model,
    executors: Array.from({ length: 16 }, (_, i) => ({ ...model.executors[0], id: String(i) }))
  });
  assert.match(large, /executor-slot-grid/);
  assert.doesNotMatch(large, /Running builds/);
});

it("shows a low space warning in Overview", () => {
  assert.match(render(nodeDetailsScenarios.lowDisk), /Low space · 486.4 MiB free/);
});
