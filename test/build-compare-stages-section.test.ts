import assert from "node:assert/strict";
import { describe, it } from "vitest";
import type { JenkinsWorkflowRun } from "../src/jenkins/types";
import { buildStagesSection } from "../src/panels/buildCompare/BuildCompareStagesSection";

function availableWorkflowRun(value: JenkinsWorkflowRun) {
  return { status: "available" as const, value };
}

describe("buildStagesSection", () => {
  it("assigns unique keys to duplicate stage paths", () => {
    const run: JenkinsWorkflowRun = {
      stages: [
        { name: "Test", status: "SUCCESS", durationMillis: 100 },
        { name: "Test", status: "SUCCESS", durationMillis: 200 }
      ]
    };

    const section = buildStagesSection(availableWorkflowRun(run), availableWorkflowRun(run));

    assert.deepEqual(
      section.items.map((item) => item.name),
      ["Test", "Test"]
    );
    assert.equal(new Set(section.items.map((item) => item.key)).size, section.items.length);
  });

  it("marks timing deltas with a direction for matched stages", () => {
    const baseline: JenkinsWorkflowRun = {
      stages: [
        { name: "Slower", status: "SUCCESS", durationMillis: 1_000 },
        { name: "Faster", status: "SUCCESS", durationMillis: 5_000 },
        { name: "Same", status: "SUCCESS", durationMillis: 2_000 }
      ]
    };
    const target: JenkinsWorkflowRun = {
      stages: [
        { name: "Slower", status: "SUCCESS", durationMillis: 3_000 },
        { name: "Faster", status: "SUCCESS", durationMillis: 1_000 },
        { name: "Same", status: "SUCCESS", durationMillis: 2_000 }
      ]
    };

    const section = buildStagesSection(
      availableWorkflowRun(baseline),
      availableWorkflowRun(target)
    );
    const byName = new Map(section.items.map((item) => [item.name, item]));

    assert.equal(byName.get("Slower")?.deltaDirection, "slower");
    assert.match(byName.get("Slower")?.deltaLabel ?? "", /^\+/);
    assert.equal(byName.get("Faster")?.deltaDirection, "faster");
    assert.match(byName.get("Faster")?.deltaLabel ?? "", /^-/);
    assert.equal(byName.get("Same")?.deltaDirection, undefined);
    assert.equal(byName.get("Same")?.deltaLabel, "No change");
  });

  it("marks only deltas past the absolute and relative thresholds as significant", () => {
    const baseline: JenkinsWorkflowRun = {
      stages: [
        { name: "Noise", status: "SUCCESS", durationMillis: 41_000 },
        { name: "Regressed", status: "SUCCESS", durationMillis: 130_000 },
        { name: "LongStage", status: "SUCCESS", durationMillis: 600_000 },
        { name: "Faster", status: "SUCCESS", durationMillis: 120_000 }
      ]
    };
    const target: JenkinsWorkflowRun = {
      stages: [
        { name: "Noise", status: "SUCCESS", durationMillis: 48_000 },
        { name: "Regressed", status: "SUCCESS", durationMillis: 154_000 },
        { name: "LongStage", status: "SUCCESS", durationMillis: 620_000 },
        { name: "Faster", status: "SUCCESS", durationMillis: 60_000 }
      ]
    };

    const section = buildStagesSection(
      availableWorkflowRun(baseline),
      availableWorkflowRun(target)
    );
    const byName = new Map(section.items.map((item) => [item.name, item]));

    assert.equal(byName.get("Noise")?.deltaSignificant, false);
    assert.equal(byName.get("Regressed")?.deltaSignificant, true);
    assert.equal(byName.get("LongStage")?.deltaSignificant, false);
    assert.equal(byName.get("Faster")?.deltaSignificant, true);
    assert.equal(section.summaryLabel, "4 stage paths compared · 1 slower · 1 faster");
  });

  it("leaves delta direction undefined for added and removed stages", () => {
    const baseline: JenkinsWorkflowRun = {
      stages: [{ name: "Removed", status: "SUCCESS", durationMillis: 1_000 }]
    };
    const target: JenkinsWorkflowRun = {
      stages: [{ name: "Added", status: "SUCCESS", durationMillis: 1_000 }]
    };

    const section = buildStagesSection(
      availableWorkflowRun(baseline),
      availableWorkflowRun(target)
    );

    for (const item of section.items) {
      assert.equal(item.deltaLabel, undefined);
      assert.equal(item.deltaDirection, undefined);
    }
  });
});

it("does not classify ambiguous sibling reordering as a regression or new failure", async () => {
  const { isNewUnsuccessfulStage, isStageStatusRegression } = await import(
    "../src/panels/buildCompare/webview/components/buildCompare/stageDiffModel"
  );
  const run = (...statuses: string[]) =>
    availableWorkflowRun({ stages: statuses.map((status) => ({ name: "Test", status })) });
  const section = buildStagesSection(
    run("SUCCESS", "FAILURE"),
    run("FAILURE", "SUCCESS", "FAILURE")
  );
  const { resolveCompareSectionNavChip } = await import(
    "../src/panels/buildCompare/webview/components/buildCompare/compareSectionNavModel"
  );
  assert.equal(section.summaryLabel, "0 stage paths compared · 3 ambiguous");
  assert.equal(
    resolveCompareSectionNavChip("stages", { stages: section } as Parameters<
      typeof resolveCompareSectionNavChip
    >[1]).text,
    "3 ambiguous"
  );
  const { items } = section;
  assert.equal(items.length, 3);
  assert.ok(
    items.every(
      (item) => item.ambiguous && !isNewUnsuccessfulStage(item) && !isStageStatusRegression(item)
    )
  );
});

it("suppresses new failures when a duplicate ancestor disappears or returns", async () => {
  const { isNewUnsuccessfulStage } = await import(
    "../src/panels/buildCompare/webview/components/buildCompare/stageDiffModel"
  );
  const retry = (name: string) => ({ name: "Retry", children: [{ name, status: "FAILURE" }] });
  const duplicate = availableWorkflowRun({ stages: [retry("Prepare"), retry("Test")] });
  const unique = availableWorkflowRun({ stages: [retry("Test")] });
  for (const [baseline, target] of [
    [duplicate, unique],
    [unique, duplicate]
  ]) {
    const children = buildStagesSection(baseline, target).items.filter(
      (item) => item.name === "Retry / Test"
    );
    assert.equal(children.length, 2);
    assert.ok(children.every((item) => item.ambiguous && !isNewUnsuccessfulStage(item)));
  }
});
