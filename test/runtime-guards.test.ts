import assert from "node:assert/strict";
import { describe, it } from "vitest";
import {
  isNonNegativeSafeInteger,
  parseSetLoadingOutgoingMessage
} from "../src/shared/runtimeGuards";

it("accepts only nonnegative safe integers", () => {
  assert.ok(isNonNegativeSafeInteger(0));
  assert.ok(isNonNegativeSafeInteger(Number.MAX_SAFE_INTEGER));
  for (const value of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1, NaN, Infinity, "0"]) {
    assert.equal(isNonNegativeSafeInteger(value), false);
  }
});

describe("parseSetLoadingOutgoingMessage", () => {
  it("accepts boolean values", () => {
    assert.deepEqual(parseSetLoadingOutgoingMessage({ type: "setLoading", value: true }), {
      type: "setLoading",
      value: true
    });
    assert.deepEqual(parseSetLoadingOutgoingMessage({ type: "setLoading", value: false }), {
      type: "setLoading",
      value: false
    });
  });

  it("rejects non-boolean or missing values", () => {
    assert.equal(parseSetLoadingOutgoingMessage({ type: "setLoading", value: "false" }), undefined);
    assert.equal(parseSetLoadingOutgoingMessage({ type: "setLoading", value: 0 }), undefined);
    assert.equal(parseSetLoadingOutgoingMessage({ type: "setLoading", value: 1 }), undefined);
    assert.equal(parseSetLoadingOutgoingMessage({ type: "setLoading" }), undefined);
  });

  it("rejects other message types", () => {
    assert.equal(parseSetLoadingOutgoingMessage({ type: "other", value: true }), undefined);
  });
});
