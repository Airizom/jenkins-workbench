import { expect, it } from "vitest";
import {
  resolveMultiDefaultValue,
  resolveSingleDefaultValue
} from "../src/ui/buildParameterPrompts/ParameterValueDefaults";

it("keeps empty presets as explicit overrides of job defaults", () => {
  expect(resolveSingleDefaultValue("", "job")).toBe("");
  expect(resolveSingleDefaultValue([], "job")).toBeUndefined();
  expect(resolveMultiDefaultValue("", ["job"])).toEqual([]);
  expect(resolveMultiDefaultValue([], ["job"])).toEqual([]);
});

it("stringifies numeric and boolean job defaults only for single values", () => {
  expect(resolveSingleDefaultValue(undefined, 0)).toBe("0");
  expect(resolveSingleDefaultValue(undefined, false)).toBe("false");
  expect(resolveMultiDefaultValue(undefined, 0)).toEqual([]);
  expect(resolveMultiDefaultValue(undefined, false)).toEqual([]);
});

it("splits presets and job defaults using the same delimiter", () => {
  expect(resolveMultiDefaultValue("a | | b", "job", "|")).toEqual(["a", "b"]);
  expect(resolveMultiDefaultValue(undefined, "a | | b", "|")).toEqual(["a", "b"]);
});
