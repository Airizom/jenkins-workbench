import { describe, expect, it } from "vitest";
import {
  readOptionalBoundedString,
  readRequiredBoundedString
} from "../src/buildDiagnostics/BuildDiagnosticProfileValidation";
import type { DiagnosticProfileValidationIssue } from "../src/buildDiagnostics/BuildDiagnosticTypes";

describe.each([
  { name: "optional", read: readOptionalBoundedString, required: false },
  { name: "required", read: readRequiredBoundedString, required: true }
])("$name bounded strings", ({ read, required }) => {
  it.each([
    [undefined, undefined, required ? "Expected a string." : undefined],
    ["", undefined, required ? "Value must not be empty." : undefined],
    [" abc ", "abc", undefined],
    ["abcd", undefined, "Value must contain at most 3 characters."]
  ])("validates %j", (value, expected, message) => {
    const issues: DiagnosticProfileValidationIssue[] = [];
    expect(read(value, "field", issues, 3)).toBe(expected);
    expect(issues).toEqual(message ? [{ path: "field", message, severity: "error" }] : []);
  });
});
