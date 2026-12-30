import { describe, expect, it } from "vitest";
import {
  analyzeStages,
  normalizeStageWorkflow,
  type StageWorkflow
} from "../src/history/StageAnalysis";
import type { JenkinsWorkflowStage } from "../src/jenkins/types";
import { buildStagesSection } from "../src/panels/buildCompare/BuildCompareStagesSection";

const normalize = (...stages: JenkinsWorkflowStage[]) => normalizeStageWorkflow({ stages });
const named = (name: string) => ({ name, status: "SUCCESS" });
const sample = (status: string, durationMillis?: number) =>
  normalize({ name: "Test", status, durationMillis });
const durations = (...values: number[]) =>
  analyzeStages(values.map((value) => sample("SUCCESS", value)))[0];

describe("pipeline stage alignment", () => {
  it("separates ancestry, literal path delimiters and dynamic names independently of node ids", () => {
    const parallel = (id: string) => ({
      ...named("Pack"),
      id,
      parallelStages: ["Windows", "Linux"].map((name) => ({
        ...named(name),
        children: [{ ...named("Test"), id: id + name }]
      }))
    });
    const latest = normalize(parallel("3"), named("Pack / Linux / Test"), named("Shard 5"));
    const older = normalize(named("Shard 4"), parallel("9"));
    const columns = analyzeStages([latest, older]);
    expect(columns.map((column) => column.path)).toEqual([
      "Shard 4",
      "Pack",
      "Pack / Windows",
      "Pack / Windows / Test",
      "Pack / Linux",
      "Pack / Linux / Test",
      '"Pack / Linux / Test"',
      "Shard 5"
    ]);
    expect(columns[5].available).toBe(2);
    expect(columns[6].cells[1].status).toBe("absent");
    expect(columns[0].cells[0].status).toBe("absent");
    expect(columns[5].cells[1].canOpen).toBe(true);
    expect(JSON.stringify(columns)).not.toContain("9Linux");
    expect(older.stages.find((stage) => stage.key === columns[5].key)?.nodeId).toBe("9Linux");
  });
  it("preserves newest order and inserts older groups beside surviving neighbors", () => {
    const row = (...names: string[]) => normalize(...names.map(named));
    const columns = analyzeStages([
      row("Build", "New", "Test"),
      row("Test", "Build", "Old"),
      row("A", "B", "Test"),
      row("Other")
    ]);
    expect(columns.map((c) => c.path)).toEqual(["Build", "Old", "New", "A", "B", "Test", "Other"]);
    expect(columns[0].available).toBe(2);
    expect(columns[5].available).toBe(3);
    expect(columns[1].cells.map((c) => c.status)).toEqual([
      "absent",
      "success",
      "absent",
      "absent"
    ]);
  });
  it("keeps duplicate siblings and children navigable without comparing ambiguous occurrences", () => {
    const branch = (id: string) => ({
      ...named("Retry"),
      id,
      branches: [{ ...named("Prepare"), id: `${id}p` }]
    });
    const rows = [normalize(branch("1"), branch("2")), normalize(branch("3"))];
    const columns = analyzeStages(rows);
    expect(columns.map((c) => c.path)).toEqual([
      "Retry [1]",
      "Retry [1] / Prepare",
      "Retry [2]",
      "Retry [2] / Prepare"
    ]);
    expect(new Set(columns.map((c) => c.key)).size).toBe(4);
    expect(columns.every((c) => c.cells[0].ambiguous && c.cells[0].canOpen)).toBe(true);
    expect(columns.map((c) => c.available)).toEqual([1, 1, 0, 0]);
    expect(columns[2].failureRate).toBeUndefined();
    const compareRun = (durationMillis: number) => ({
      status: "available" as const,
      value: { stages: [1, 2].map(() => ({ ...named("Test"), durationMillis })) }
    });
    const comparison = buildStagesSection(compareRun(30000), compareRun(60000));
    expect(comparison.items).toHaveLength(2);
    expect(comparison.items.every((item) => item.deltaLabel === undefined)).toBe(true);
  });
  it("distinguishes explicitly empty completed workflows from missing or unfinished data", () => {
    const empty = normalizeStageWorkflow({ status: "SUCCESS", stages: [] });
    expect(empty.status).toBe("available");
    const [column] = analyzeStages([
      empty,
      normalizeStageWorkflow({ status: "SUCCESS" }),
      normalizeStageWorkflow({ status: "IN_PROGRESS", stages: [] }),
      sample("SUCCESS")
    ]);
    expect(column.cells.map((c) => c.status)).toEqual([
      "absent",
      "unavailable",
      "unavailable",
      "success"
    ]);
    expect(column.available).toBe(1);
  });
  it("handles malformed, partial, failed, missing and loading observations without inferring skips", () => {
    const broken = normalize(null as unknown as JenkinsWorkflowStage, named("Compile"));
    const unnamed = normalize({ status: "SUCCESS" });
    const failed: StageWorkflow = { status: "error", stages: [] };
    const loading: StageWorkflow = { status: "loading", stages: [] };
    expect(broken.status).toBe("partial");
    expect(unnamed.stages[0].ambiguous).toBe(true);
    expect(normalizeStageWorkflow(undefined).status).toBe("unavailable");
    expect(normalizeStageWorkflow({ durationMillis: 100 }).status).toBe("unavailable");
    const [column] = analyzeStages([
      sample("NOT_EXECUTED"),
      broken,
      normalize(named("Compile")),
      sample("IN_PROGRESS"),
      failed,
      loading,
      normalizeStageWorkflow(undefined)
    ]);
    expect(column.cells.map((c) => c.status)).toEqual([
      "skipped",
      "unavailable",
      "absent",
      "unknown",
      "error",
      "loading",
      "unavailable"
    ]);
    expect(column.available).toBe(0);
    expect(column.medianMs).toBeUndefined();
  });
  it("distinguishes nonblank names with surrounding whitespace, including ancestors", () => {
    const original = normalize({ ...named("Build"), durationMillis: 20000 });
    const latest = normalize({ ...named(" Build "), durationMillis: 50000 });
    const columns = analyzeStages([latest, original, original, original]);
    expect(columns.map((column) => column.available)).toEqual([1, 3]);
    expect(columns[0].path).toBe('" Build "');
    expect(columns[0].regressions).toBe(0);
    const parent = (name: string) => ({ ...named(name), children: [named("Test")] });
    const siblings = analyzeStages([normalize(parent(" CI "), parent("CI"), parent("CI"))]);
    expect(siblings.map((column) => column.available)).toEqual([1, 1, 0, 0, 0, 0]);
  });
  it("excludes links to nodes claimed by nested step descendants", () => {
    const workflow = normalize(
      { ...named("Deploy"), id: "1", steps: [{ id: "10" }] },
      {
        ...named("Test"),
        id: "2",
        stageFlowNodes: [{ id: "20", children: [{ steps: [{ id: "10" }] }] }]
      }
    );
    expect(workflow.stages.map((stage) => stage.nodeId)).toEqual([undefined, undefined]);
  });
  it("disables stage links when a step shares the same execution node", () => {
    const workflow = normalize(
      { ...named("Test"), id: "10" },
      {
        ...named("Release"),
        id: "12",
        children: [{ ...named("Deploy"), id: "11", steps: [{ ...named("Ship"), id: "10" }] }]
      },
      { ...named("Report"), id: "13" }
    );
    expect(workflow.stages.map((stage) => stage.nodeId)).toEqual([
      undefined,
      undefined,
      undefined,
      "13"
    ]);
  });
  it("retains timing metadata, rejects duplicate node ids and excludes stale unfinished runs", () => {
    const run = normalizeStageWorkflow({
      status: "IN_PROGRESS",
      stages: [
        {
          ...named("Build"),
          id: "1",
          execDurationMillis: 234,
          startTimeMillis: 55,
          pauseDurationMillis: 33
        },
        { ...named("Test"), id: "1" }
      ]
    });
    const [column] = analyzeStages([run]);
    expect(column.cells[0]).toMatchObject({
      status: "success",
      canOpen: false,
      incomplete: true,
      durationMs: 234,
      startTimeMs: 55,
      pauseMs: 33
    });
    expect(column.available).toBe(0);
  });
});

describe("stage statistics", () => {
  it("uses only eligible observations for rates and valid timings for medians", () => {
    const [column] = analyzeStages([
      sample("failed", 30),
      sample("SUCCESS", 0),
      sample("UNSTABLE", 40),
      sample("ERROR", 10),
      sample("SUCCESS", -1),
      sample("SUCCESS", Number.NaN),
      sample("SUCCESS", Number.POSITIVE_INFINITY),
      sample("ABORTED", 50),
      sample("NOT_BUILT", 50),
      sample("SKIPPED", 50),
      sample("?", 50)
    ]);
    expect(column).toMatchObject({
      available: 7,
      failed: 2,
      unstable: 1,
      failureRate: 2 / 7,
      medianMs: 20,
      durationCount: 4,
      regressions: 0
    });
    expect(column.cells.slice(-4).map((c) => c.status)).toEqual([
      "aborted",
      "skipped",
      "skipped",
      "unknown"
    ]);
    expect(durations(1, 100, 5).medianMs).toBe(5);
  });
  it("requires two uninterrupted success/failure transitions", () => {
    const intermittent = (...statuses: string[]) =>
      analyzeStages(statuses.map((s) => sample(s)))[0].intermittent;
    expect(intermittent("FAILURE", "SUCCESS", "SUCCESS", "FAILURE")).toBe(true);
    const pair = [sample("FAILURE"), sample("SUCCESS")];
    expect(
      analyzeStages([...pair, normalizeStageWorkflow(undefined), ...pair])[0].intermittent
    ).toBe(false);
    expect(intermittent("FAILURE", "FAILURE", "SUCCESS")).toBe(false);
    expect(intermittent("FAILURE", "SUCCESS", "UNSTABLE", "SUCCESS", "FAILURE")).toBe(false);
    expect(intermittent("FAILURE", "SUCCESS", "SKIPPED", "FAILURE")).toBe(false);
  });
  it("does not include the evaluated or newer run and requires three eligible earlier timings", () => {
    const [column] = analyzeStages([
      sample("SUCCESS", 45000),
      sample("FAILURE", 35000),
      sample("SKIPPED", 10000),
      sample("SUCCESS", 20000),
      sample("SUCCESS", 30000),
      sample("SUCCESS", 10000)
    ]);
    expect(column.cells[0]).toMatchObject({
      baselineCount: 4,
      baselineMs: 25000,
      deltaMs: 20000,
      regression: true
    });
    expect(column.cells[1]).toMatchObject({
      baselineCount: 3,
      baselineMs: 20000,
      deltaMs: 15000,
      regression: true
    });
    expect(column.cells[3].baselineCount).toBe(2);
    expect(column.cells[3].baselineMs).toBeUndefined();
    expect(column.regressions).toBe(2);
    expect(durations(500000, 10, 20).regressions).toBe(0);
  });
  it.each([
    [150000, 165000, 1],
    [150001, 165001, 0],
    [10, 15009, 0],
    [0, 15000, 1],
    [90000, 10000, 0]
  ])("applies absolute and relative significance from %i to %i", (baseline, target, count) => {
    expect(durations(target, baseline, baseline, baseline).regressions).toBe(count);
  });
});

it("normalizes a whitespace-only stage name for log navigation", () => {
  const workflow = normalizeStageWorkflow({
    stages: [{ name: "   ", id: "17", status: "SUCCESS" }]
  });
  expect(workflow.stages[0]).toMatchObject({ name: "Stage", ambiguous: true, nodeId: "17" });
});
