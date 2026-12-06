// @vitest-environment jsdom
import assert from "node:assert/strict";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, it, vi } from "vitest";
import { ActionMenu } from "../src/panels/shared/webview/components/ActionMenu";

const run = vi.fn();
const actions = [
  { id: "edit", label: "Edit", run },
  { id: "delete", label: "Delete", disabled: true, run }
];

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let trigger: HTMLButtonElement;
let menu: HTMLDivElement;

function render(disabled = false) {
  act(() => root.render(createElement(ActionMenu, { label: "Actions", disabled, actions })));
}

function press(key: string) {
  const target = document.activeElement;
  assert.ok(target);
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  run.mockClear();
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  render();
  trigger = container.querySelector("button[aria-haspopup]") as HTMLButtonElement;
  menu = container.querySelector('[role="menu"]') as HTMLDivElement;
  trigger.focus();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("wraps keyboard focus and only runs an enabled command when activated", () => {
  const [edit, remove] = Array.from(menu.querySelectorAll("button"));
  press("ArrowUp");
  assert.equal(document.activeElement, remove);
  act(() => remove.click());
  assert.equal(menu.hidden, false);
  press("ArrowDown");
  assert.equal(document.activeElement, edit);
  press("ArrowUp");
  assert.equal(document.activeElement, remove);
  press("Home");
  assert.equal(document.activeElement, edit);
  press("End");
  assert.equal(document.activeElement, remove);
  assert.equal(run.mock.calls.length, 0);
  press("Home");
  act(() => edit.click());
  assert.equal(run.mock.calls.length, 1);
  assert.equal(menu.hidden, true);
  assert.equal(document.activeElement, trigger);
});

it("returns focus on Escape and lets Tab continue out of the menu", () => {
  for (const key of ["Escape", "Tab"]) {
    press("ArrowDown");
    assert.equal(document.activeElement, menu.firstElementChild);
    assert.equal(press(key).defaultPrevented, key === "Escape");
    assert.equal(menu.hidden, true);
    assert.equal(document.activeElement, trigger);
  }
});

it("fits the popup above a trigger near the lower right and dismisses it on resize", () => {
  vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(300);
  vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(200);
  vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue(new DOMRect(250, 150, 40, 30));
  vi.spyOn(menu, "offsetWidth", "get").mockReturnValue(100);
  vi.spyOn(menu, "offsetHeight", "get").mockReturnValue(80);
  act(() => trigger.click());
  assert.equal(menu.style.left, "-54px");
  assert.equal(menu.style.bottom, "100%");
  assert.equal(menu.style.maxHeight, "146px");
  act(() => {
    window.dispatchEvent(new Event("resize"));
  });
  assert.equal(menu.hidden, true);
  assert.equal(document.activeElement, trigger);
});

it("dismisses on an outside pointer press and stays closed after re-enabling", () => {
  act(() => trigger.click());
  act(() => {
    menu.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  });
  assert.equal(menu.hidden, false);
  act(() => {
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  });
  assert.equal(menu.hidden, true);
  act(() => trigger.click());
  render(true);
  render(false);
  assert.equal(menu.hidden, true);
});
