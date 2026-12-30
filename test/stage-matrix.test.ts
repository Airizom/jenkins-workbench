import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { analyzeStages, normalizeStageWorkflow } from "../src/history/StageAnalysis";
import {
  normalizeStageUi,
  type StageMatrix
} from "../src/panels/jobHistory/shared/StageHistoryContracts";
import { StageMatrixTable } from "../src/panels/jobHistory/webview/StageMatrixTable";
import {
  describeStageCell,
  moveMatrixFocus,
  stageSummary,
  stageLabels
} from "../src/panels/jobHistory/webview/stageMatrixPresentation";
import { TooltipProvider } from "../src/panels/shared/webview/components/ui/tooltip";

const matrix: StageMatrix = {
  rows: [43, 42, 41, 40].map((number) => ({ number, status: "available" })),
  columns: analyzeStages(
    ["FAILURE", "SUCCESS", "FAILURE", "SUCCESS"].map((status, index) =>
      normalizeStageWorkflow({
        stages: [
          {
            id: "17",
            name: "Build",
            durationMillis: index === 0 ? 35000 : 20000,
            status,
            startTimeMillis: 1700000000000,
            pauseDurationMillis: 1500
          },
          { name: "Deploy", status: "SKIPPED" }
        ]
      })
    )
  )
};

describe("Stage matrix", () => {
  it("offers a single restored tab stop among cells and accessible controls on each row", () => {
    const markup = renderToStaticMarkup(
      createElement(
        TooltipProvider,
        null,
        createElement(StageMatrixTable, {
          matrix,
          ui: normalizeStageUi({
            compare: [43, 42],
            focusedBuild: 42,
            focusedStage: matrix.columns[1].key
          }),
          loading: false,
          restoreFocus: { current: false },
          onBuild: () => {},
          onStage: () => {},
          onChange: () => {}
        })
      )
    );
    expect(markup).toContain('aria-label="Pipeline stage history"');
    expect(markup).toContain('aria-sort="descending"');
    expect(markup).toContain('scope="row"');
    expect(markup).toContain('aria-label="Select build #43 for comparison"');
    expect(markup).toContain('aria-label="Open build #43 details"');
    expect(markup.indexOf("Open build #43 details")).toBeLessThan(
      markup.indexOf("Open build #42 details")
    );
    expect(markup).toContain("2/4 failed · 50%");
    expect(markup).toContain("Intermittent");
    expect(markup).toContain("1 slower");
    const cells = markup.match(/<button [^>]*data-stage-cell[^>]*>/g) ?? [];
    expect(cells).toHaveLength(8);
    const tabStops = cells.filter((cell) => cell.toLowerCase().includes('tabindex="0"'));
    expect(tabStops).toHaveLength(1);
    expect(tabStops[0]).toContain("#42 · Deploy · Skipped");
    expect(tabStops[0]).toContain('aria-disabled="true"');
    expect(cells[0]).toContain("#43 · Build · Failed · 35s");
    expect(cells[0]).toContain("Open stage log");
  });
  it("explains sample sizes, ambiguous observations and regression baselines", () => {
    const {
      rows,
      columns: [column]
    } = matrix;
    expect(stageSummary(column)).toContain("4 of 4 eligible outcomes");
    expect(stageSummary(column)).not.toContain("Regression detection needs");
    expect(stageSummary({ ...column, durationCount: 3 })).toContain(
      "Regression detection needs 3 earlier timings"
    );
    expect(describeStageCell(rows[0], column.path, column.cells[0])).toContain(
      "+15s vs median 20s from 3 earlier timings"
    );
    expect(describeStageCell(rows[1], column.path, column.cells[1])).toContain(
      "Insufficient history for regression detection (2 of 3 earlier timings)"
    );
    expect(
      describeStageCell(rows[1], column.path, { ...column.cells[1], ambiguous: true })
    ).toContain("Excluded from statistics");
    expect(
      describeStageCell({ ...rows[1], message: "Check permissions." }, column.path, {
        canOpen: false,
        status: "error"
      })
    ).toContain("Check permissions.");
    expect(new Set(Object.values(stageLabels)).size).toBe(Object.keys(stageLabels).length);
  });
  it("moves within the matrix without intercepting activation or Tab", () => {
    const move = (key: string, r = 1, c = 1) => moveMatrixFocus(key, r, c, 3, 5);
    expect(move("Home")).toEqual([1, 0]);
    expect(move("End")).toEqual([1, 4]);
    expect(move("ArrowUp")).toEqual([0, 1]);
    expect(move("ArrowDown")).toEqual([2, 1]);
    expect(move("ArrowRight")).toEqual([1, 2]);
    expect(move("ArrowLeft")).toEqual([1, 0]);
    expect(move("ArrowLeft", 0, 0)).toEqual([0, 0]);
    expect(move("ArrowRight", 0, 4)).toEqual([0, 4]);
    expect(move("ArrowDown", 2, 4)).toEqual([2, 4]);
    expect(move("Enter")).toBeUndefined();
    expect(move("Tab")).toBeUndefined();
    for (const key of ["altKey", "ctrlKey", "metaKey"]) {
      const modifiers = { altKey: false, ctrlKey: false, metaKey: false, [key]: true };
      expect(moveMatrixFocus("Home", 1, 1, 3, 5, modifiers)).toBeUndefined();
    }
  });
});
