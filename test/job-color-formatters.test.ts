import assert from "node:assert/strict";
import { describe, it } from "vitest";
import { resolveBuildResultLabel } from "../src/formatters/BuildStatusFormatters";
import {
  formatJobColorStatusLabel,
  isFailingJobColor,
  isJobColorDisabled,
  resolveJobColorStatus
} from "../src/formatters/JobColorFormatters";

describe("job color classification", () => {
  it("recognizes red regardless of case and reports animated red as running", () => {
    assert.equal(resolveJobColorStatus("ReD"), "failed");
    for (const color of ["RED_ANIME", "ReD_AnImE"]) {
      assert.equal(resolveJobColorStatus(color), "running");
      assert.equal(isFailingJobColor(color), true);
    }
  });

  it("treats grey and gray as not built rather than disabled", () => {
    for (const color of ["grey", "gray", "GREY", "grey_anime"]) {
      assert.equal(isJobColorDisabled(color), false, color);
    }
    assert.equal(resolveJobColorStatus("grey"), "notBuilt");
    assert.equal(resolveJobColorStatus("gray"), "notBuilt");
  });

  it("keeps the explicit disabled color disabled", () => {
    assert.equal(isJobColorDisabled("disabled"), true);
    assert.equal(isJobColorDisabled("disabled_anime"), true);
    assert.equal(resolveJobColorStatus("disabled"), "disabled");
  });
});

describe("job color labels", () => {
  it.each([
    ["blue", "SUCCESS"],
    ["red", "FAILURE"],
    ["yellow", "UNSTABLE"],
    ["aborted", "ABORTED"],
    ["grey", "NOT_BUILT"]
  ])("uses the build result label for %s", (color, result) => {
    const status = resolveJobColorStatus(color);
    assert.ok(status);
    assert.equal(formatJobColorStatusLabel(status), resolveBuildResultLabel(result));
  });

  it("preserves job-specific labels", () => {
    assert.equal(formatJobColorStatusLabel("disabled"), "Disabled");
    assert.equal(formatJobColorStatusLabel("running"), "Running");
    assert.equal(formatJobColorStatusLabel("unknown"), "Unknown");
  });
});
