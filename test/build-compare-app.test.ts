import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it } from "vitest";
import type {
  BuildCompareBuildViewModel,
  BuildCompareViewModel,
  CompareSectionStatus
} from "../src/panels/buildCompare/shared/BuildCompareContracts";
import { BuildCompareApp } from "../src/panels/buildCompare/webview/BuildCompareApp";

type SectionKey = "tests" | "parameters" | "changesets" | "stages" | "console";

const SECTION_KEYS: SectionKey[] = ["tests", "parameters", "changesets", "stages", "console"];

function build(roleLabel: string, displayName: string): BuildCompareBuildViewModel {
  return {
    roleLabel,
    displayName,
    buildNumberLabel: displayName,
    jobDisplayName: "demo",
    buildUrl: `https://jenkins.example/job/demo/${displayName}/`,
    resultLabel: "Success",
    resultClass: "success",
    durationLabel: "1m",
    timestampLabel: "Just now"
  };
}

function createState(
  statuses: Partial<Record<SectionKey, CompareSectionStatus>>
): BuildCompareViewModel {
  const status = (key: SectionKey): CompareSectionStatus => statuses[key] ?? "identical";
  return {
    title: "Compare #1 with #2",
    baseline: build("Baseline", "#1"),
    target: build("Target", "#2"),
    tests: {
      status: status("tests"),
      summaryLabel: "Tests",
      baselineSummaryLabel: "0 tests",
      targetSummaryLabel: "0 tests",
      newFailures: [],
      stillFailing: [],
      newPasses: [],
      addedTests: [],
      removedTests: [],
      otherChanges: [],
      ambiguousTests: [],
      unchangedCount: 0
    },
    parameters: {
      status: status("parameters"),
      summaryLabel: "Parameters",
      items: [],
      unchangedCount: 0
    },
    source: {
      status: "unavailable",
      summaryLabel: "Cannot compare",
      generation: 0,
      notices: [],
      files: [],
      commits: [],
      repositories: []
    },
    changesets: {
      status: status("changesets"),
      summaryLabel: "Changes",
      baselineItems: [],
      targetItems: []
    },
    stages: {
      status: status("stages"),
      summaryLabel: "Stages",
      items: []
    },
    console: {
      status: status("console"),
      summaryLabel: "Console",
      baselineLines: [],
      targetLines: []
    },
    errors: []
  };
}

function render(state: BuildCompareViewModel): string {
  return renderToStaticMarkup(createElement(BuildCompareApp, { initialState: state }));
}

function isGloballyLoading(html: string): boolean {
  return html.includes('aria-busy="true"');
}

describe("BuildCompareApp global loading state", () => {
  for (const key of SECTION_KEYS) {
    it(`reports loading while only the ${key} section is still loading`, () => {
      const html = render(createState({ [key]: "loading" }));

      assert.equal(isGloballyLoading(html), true, `main should be aria-busy while ${key} loads`);
      assert.match(html, /role="progressbar"/, `progress bar should render while ${key} loads`);
    });
  }

  it("reports loading when console is complete but another section is still loading", () => {
    const html = render(createState({ console: "available", tests: "loading" }));

    assert.equal(isGloballyLoading(html), true);
    assert.match(html, /role="progressbar"/);
  });

  it("names the shared job once and keeps both build numbers visible", () => {
    const html = render(createState({}));

    assert.match(html, /<h1[^>]*title="#1 vs #2"[^>]*>/);
    assert.equal(html.split(">demo<").length - 1, 1);
    const heading = html.match(/<h1.*?<\/h1>/)?.[0] ?? "";
    assert.match(heading, />Baseline<.*?>#1<.*?>Target<.*?>#2</);
  });

  it("keeps long job names wrappable beside the role and number in the header and cards", () => {
    const state = createState({});
    const job = "feature".repeat(30);
    state.target.jobDisplayName = job;
    const html = render(state);

    for (const placement of [
      html.match(/<h1.*?<\/h1>/)?.[0],
      html.match(/<section aria-label="Compared builds".*?<\/section>/)?.[0]
    ]) {
      assert.ok(placement);
      assert.match(placement, />Baseline<.*?>demo<.*?>#1</);
      assert.match(placement, new RegExp(`>Target<.*?overflow-wrap:anywhere[^>]*>${job}<.*?>#2<`));
    }
  });

  it("labels each nav chip with its section title and a visible status", () => {
    const html = render(
      createState({ tests: "unavailable", parameters: "empty", changesets: "error" })
    );

    assert.match(html, /Tests<span[^>]*>·<\/span><span[^>]*>no data</);
    assert.match(html, /Parameters<span[^>]*>·<\/span><span[^>]*>no changes</);
    assert.match(html, /Jenkins Changelog<span[^>]*>·<\/span><span[^>]*>error</);
  });

  it("nests each expandable section's disclosure button inside its heading", () => {
    const html = render(createState({}));

    // Tests always has per-build counts to expand.
    assert.match(
      html,
      /<h3[^>]*><button[^>]*aria-describedby="[^"]+"[^>]*>.*?Tests<\/span><\/button><\/h3>/
    );
    // Sections with nothing to show render a plain heading instead of a dead toggle.
    for (const title of ["Parameters", "Jenkins Changelog", "Stages", "Console"]) {
      assert.match(html, new RegExp(`<h3[^>]*><span[^>]*>${title}</span></h3>`));
    }
  });

  it("collapses sections without differences by default", () => {
    const html = render(createState({ tests: "empty" }));

    assert.match(html, /<h3[^>]*><button[^>]*aria-expanded="false"[^>]*>.*?Tests<\/span>/);
    assert.doesNotMatch(html, /border-dashed[^"]*"[^>]*>.*?No changed parameters/);
  });

  it("keeps Refresh and Swap available while only the console scan runs", () => {
    const html = render(createState({ console: "loading" }));

    assert.match(html, /<button[^>]*aria-label="Refresh comparison"[^>]*>/);
    assert.doesNotMatch(html, /<button[^>]*disabled=""[^>]*aria-label="Refresh comparison"/);
    assert.doesNotMatch(html, /<button[^>]*disabled=""[^>]*aria-label="Swap sides"/);
    assert.equal(isGloballyLoading(html), true);
  });

  it("places source changes before the Jenkins changelog without blocking swap and refresh", () => {
    const model = createState({});
    model.source.status = "loading";
    const html = render(model);
    assert.match(html, /<main[^>]*aria-busy="false"/);
    assert.doesNotMatch(html, /role="progressbar"/);
    assert.ok(
      html.indexOf("Source Changes") >= 0 &&
        html.indexOf("Source Changes") < html.indexOf("Jenkins Changelog")
    );
    assert.doesNotMatch(html, /<button[^>]*disabled=""[^>]*aria-label="Refresh comparison"/);
    assert.doesNotMatch(html, /<button[^>]*disabled=""[^>]*aria-label="Swap sides"/);
    model.source.status = "error";
    assert.doesNotMatch(render(model), /Source Changes could not be compared/);
  });
  it("disables Refresh and Swap while other sections are still loading", () => {
    const html = render(createState({ tests: "loading" }));

    assert.match(html, /<button[^>]*disabled=""[^>]*aria-label="Refresh comparison"/);
    assert.match(html, /<button[^>]*disabled=""[^>]*aria-label="Swap sides"/);
  });

  it("shows a section error's message only in its section and names it in the banner", () => {
    const state = createState({ tests: "error" });
    state.tests = {
      ...state.tests,
      summaryLabel: "Test comparison unavailable",
      detail: "Target test report: Request failed with status 500."
    };
    const html = render(state);

    assert.equal(html.split("Request failed with status 500.").length - 1, 1);
    assert.equal(html.split("Test comparison unavailable").length - 1, 1);
    assert.match(html, /Tests could not be compared\. Each section below explains why\./);
  });

  it("names every failed section in one banner line", () => {
    const html = render(createState({ tests: "error", stages: "error", console: "error" }));

    assert.match(html, /Tests, Stages, and Console could not be compared\./);
  });

  it("offers to open either build when the console is too large to compare", () => {
    const html = render(createState({ console: "tooLarge" }));

    assert.match(html, />Open baseline build #1</);
    assert.match(html, />Open target build #2</);
    assert.doesNotMatch(html, /did not produce a snippet/);
  });

  it("labels build cards by start time and names their details buttons per side", () => {
    const html = render(createState({}));

    assert.match(html, /<dt[^>]*>Started<\/dt>/);
    assert.doesNotMatch(html, />Completed</);
    assert.match(html, /aria-label="Open build details for baseline build #1"/);
    assert.match(html, /aria-label="Open build details for target build #2"/);
  });

  it("reports idle once every section has finished loading", () => {
    const html = render(
      createState({
        tests: "available",
        parameters: "empty",
        changesets: "unavailable",
        stages: "error",
        console: "tooLarge"
      })
    );

    assert.equal(isGloballyLoading(html), false);
    assert.doesNotMatch(html, /role="progressbar"/);
  });
});

describe("Build Compare actions", () => {
  it("offers the shared investigation actions in the keyboard-accessible menu", () => {
    const html = render({ ...createState({}), access: "sameJob", revision: 1 });
    assert.match(html, /aria-haspopup="menu"/);
    for (const action of [
      "Change Baseline…",
      "Change Target…",
      "Compare with Previous Build",
      "Compare with Last Successful Build",
      "Open Baseline Build Details",
      "Open Target Build Details",
      "Copy Comparison Link…"
    ])
      assert.ok(html.includes(action));
    assert.doesNotMatch(html, /Open Job History/);
  });

  it("directs authorized cross-job comparisons to Job History", () => {
    const html = render({ ...createState({}), access: "history", revision: 1 });
    assert.match(html, /Open Job History/);
    assert.match(html, /Manage this cross-job baseline in Job History/);
    assert.match(html, /Open Baseline Build Details/);
    assert.doesNotMatch(html, /Change Baseline|Change Target|Copy Comparison Link/);
  });
});
