import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it } from "vitest";
import {
  disclosureContentClassName,
  disclosureTriggerChildren,
  disclosureTriggerClassName
} from "../src/panels/shared/webview/components/ui/disclosure";

describe("disclosure helpers", () => {
  it("combines shared trigger and content classes with wrapper-specific classes", () => {
    const trigger = disclosureTriggerClassName("w-full", "custom-trigger").split(/\s+/);
    assert.ok(trigger.includes("group"));
    assert.ok(trigger.includes("w-full"));
    assert.ok(trigger.includes("custom-trigger"));

    const animation = "data-[state=open]:animate-open";
    const content = disclosureContentClassName(animation, "custom-content").split(/\s+/);
    assert.ok(content.includes("overflow-hidden"));
    assert.ok(content.includes(animation));
    assert.ok(content.includes("custom-content"));
  });

  it("adds the default chevron only when the primitive is not using asChild", () => {
    const defaultMarkup = renderToStaticMarkup(disclosureTriggerChildren("Details", false));
    const asChildMarkup = renderToStaticMarkup(
      disclosureTriggerChildren(createElement("button", { type: "button" }, "Details"), true)
    );

    assert.match(defaultMarkup, /^Details<svg/);
    assert.equal(asChildMarkup, '<button type="button">Details</button>');
  });
});
