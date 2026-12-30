import { expect, it } from "vitest";
import { isNonNegativeSafeInteger, isPositiveSafeInteger } from "../src/shared/runtimeGuards";

it.each([
  [-1, false, false],
  [0, true, false],
  [1, true, true],
  [1.5, false, false],
  [Number.MAX_SAFE_INTEGER, true, true],
  [Number.MAX_SAFE_INTEGER + 1, false, false],
  ["1", false, false]
])("checks safe integer bounds for %j", (value, nonNegative, positive) => {
  expect(isNonNegativeSafeInteger(value)).toBe(nonNegative);
  expect(isPositiveSafeInteger(value)).toBe(positive);
});
