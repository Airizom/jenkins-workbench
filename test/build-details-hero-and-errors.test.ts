import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it } from "vitest";
import { assembleBuildDetailsSections } from "../src/panels/buildDetails/BuildDetailsViewModel";
import type {
  BuildDetailsCoverageStateViewModel,
  BuildDetailsViewModel,
  BuildTestsSummaryViewModel
} from "../src/panels/buildDetails/shared/BuildDetailsContracts";
import { parseBuildDetailsOutgoingMessage } from "../src/panels/buildDetails/shared/BuildDetailsPanelMessages";
import { buildActionControls } from "../src/panels/buildDetails/webview/buildDetailsWebviewMessages";
import { buildInitialState } from "../src/panels/buildDetails/webview/state/buildDetailsState";
import { BuildDetailsErrors } from "../src/panels/buildDetails/webview/components/buildDetails/BuildDetailsErrors";
import { BuildDetailsMetaFields } from "../src/panels/buildDetails/webview/components/buildDetails/BuildDetailsMetaFields";
import {
  hasLoadedBuildHeader,
  resolveBuildDetailsErrorMode
} from "../src/panels/buildDetails/webview/components/buildDetails/buildDetailsErrorMode";
import { BuildStatusHero } from "../src/panels/buildDetails/webview/components/buildDetails/hero/BuildStatusHero";
import { describeAwaitingInput } from "../src/panels/buildDetails/webview/components/buildDetails/hero/awaitingInputSummary";
import { describeTestsPill } from "../src/panels/buildDetails/webview/components/buildDetails/hero/testsPill";
import { CoverageGlanceCard } from "../src/panels/buildDetails/webview/components/buildDetails/overview/CoverageGlanceCard";
import { TooltipProvider } from "../src/panels/shared/webview/components/ui/tooltip";

const EMPTY_TESTS: BuildTestsSummaryViewModel = {
  totalCount: 0,
  failedCount: 0,
  skippedCount: 0,
  passedCount: 0,
  summaryLabel: "No test results",
  hasAnyResults: false,
  hasDetailedResults: false,
  detailsUnavailable: false,
  logsIncluded: false,
  canLoadLogs: false
};

function renderHero(overrides: Partial<Parameters<typeof BuildStatusHero>[0]> = {}): string {
  return renderToStaticMarkup(
    createElement(
      TooltipProvider,
      null,
      createElement(BuildStatusHero, {
        displayName: "web-app » release #212",
        resultLabel: "Running",
        resultClass: "running",
        durationLabel: "1m",
        timestampLabel: "today",
        culpritsLabel: "None",
        loading: false,
        isRunning: true,
        testsSummary: EMPTY_TESTS,
        onShowTests: () => undefined,
        stageCount: 0,
        failedStageCount: 0,
        onOpenBuild: () => undefined,
        onCopyLink: () => undefined,
        keptForever: false,
        actions: ["keepForever", "editBuild", "deleteBuild"],
        actionBusy: false,
        onBuildAction: () => undefined,
        ...overrides
      })
    )
  );
}

describe("Build Details action availability", () => {
  it.each([false, true])("reflects navigation busy state (%s) in the action menu", (busy) => {
    const state = buildInitialState({
      loadToken: 12,
      actionMenu: { targetToken: 1, actions: ["stop"] },
      navigation: { canGoBack: true, canGoForward: false, busy }
    } as BuildDetailsViewModel);
    const controls = buildActionControls(state);
    const html = renderHero(controls);
    const trigger = html.match(/<button[^>]*aria-label="Build actions"[^>]*>/)?.[0];
    assert.ok(trigger);
    assert.equal(trigger.includes('aria-busy="true"'), busy);
    assert.equal(controls.request("rebuild"), undefined);
    assert.equal(controls.request("stop")?.loadToken, busy ? undefined : 12);
    assert.equal(
      buildActionControls({ ...state, activeRequestId: "pending" }).request("stop"),
      undefined
    );
  });
});

describe("BuildStatusHero", () => {
  it("keeps the full title available and lets it wrap instead of collapsing", () => {
    const html = renderHero();
    assert.match(
      html,
      /<h1[^>]*title="web-app » release #212"[^>]*><span[^>]*>web-app » release<\/span><span[^>]*> #212<\/span>/
    );
    assert.match(
      renderHero({ displayName: "Release candidate", buildNumber: 42 }),
      />Release candidate<\/span><span[^>]*> #42<\/span>/
    );
  });

  it("shows the build number once when the display name ends in whitespace", () => {
    assert.match(
      renderHero({ displayName: " app #9 ", buildNumber: 9 }),
      /<h1[^>]*title=" app #9 "[^>]*><span[^>]*> app<\/span><span[^>]*> #9<\/span><\/h1>/
    );
  });

  it.each(["Release candidate", "Release candidate #42"])(
    "preserves build zero when Jenkins names it %s",
    (displayName) => {
      const sections = assembleBuildDetailsSections({
        details: { number: 0, url: "https://jenkins.example/job/demo/0/", displayName, queueId: 7 }
      });
      const update = parseBuildDetailsOutgoingMessage({ type: "updateDetails", ...sections });
      assert.ok(update?.type === "updateDetails");
      assert.equal(update.buildNumber, 0);
      assert.equal(update.queueId, 7);
      assert.match(renderHero(update), new RegExp(`>${displayName}</span><span[^>]*> #0</span>`));
    }
  );

  it("shows both history controls once either direction is available", () => {
    const nav = { canGoBack: false, canGoForward: false, busy: false };
    const render = (navigation: typeof nav) =>
      renderHero({ navigation, onNavigateBuild: () => undefined });
    assert.doesNotMatch(render(nav), /aria-label="Build history"/);
    for (const direction of ["canGoBack", "canGoForward"]) {
      const html = render({ ...nav, [direction]: true });
      assert.match(html, />Back<\/button>/);
      assert.match(html, />Forward<\/button>/);
    }
  });

  it("shows a waiting-for-input status with a review action", () => {
    let reviewed = false;
    const html = renderHero({
      awaitingInput: { count: 1, message: "Deploy to production?" },
      onReviewInputs: () => {
        reviewed = true;
      }
    });

    assert.match(html, /id="detail-result"[^>]*>Waiting for input</);
    assert.match(html, /Build paused:/);
    assert.match(html, /Deploy to production\?/);
    assert.match(html, />Review</);
    assert.equal(reviewed, false);
  });

  it("offers a completion follow while paused and switches to Stop Following", () => {
    const paused = { count: 1, message: "Deploy?" };
    const action = { following: false, onClick: () => undefined };
    const before = renderHero({ awaitingInput: paused, followAction: action });
    assert.match(findButton(before, "Follow This Build"), /aria-pressed="false"/);
    const after = renderHero({
      awaitingInput: paused,
      followAction: { ...action, following: true }
    });
    assert.match(findButton(after, "Stop Following"), /aria-pressed="true"/);
    assert.doesNotMatch(
      renderHero({ isRunning: false, resultClass: "success" }),
      /Follow This Build/
    );
  });

  it("omits the review action when the Inputs tab is already open", () => {
    const html = renderHero({ awaitingInput: { count: 2, message: "Deploy?" } });
    assert.doesNotMatch(html, />Review</);
    assert.equal(
      describeAwaitingInput({ count: 2, message: "Deploy?" }),
      "2 inputs are waiting for a response."
    );
  });
});

function findButton(html: string, label: string): string {
  const match = html.match(new RegExp(`<button[^>]*aria-label="${label}"[^>]*>`));
  assert.ok(match, `missing button ${label}`);
  return match[0];
}

describe("BuildStatusHero build management", () => {
  it("offers keep, edit and delete in the build actions picker", () => {
    const html = renderHero({ isRunning: false, resultClass: "success" });
    assert.match(findButton(html, "Build actions"), /aria-haspopup="menu"/);
    assert.match(
      html,
      /<button[^>]*role="menuitem"(?![^>]*disabled=)[^>]*>.*?<\/svg>Keep this build forever/
    );
    assert.match(
      html,
      /<button[^>]*role="menuitem"(?![^>]*disabled=)[^>]*>.*?<\/svg>Edit display name or description/
    );
    assert.match(html, /<button[^>]*role="menuitem"(?![^>]*disabled=)[^>]*>.*?<\/svg>Delete build/);
    assert.doesNotMatch(html, /Kept forever/);
  });

  it("places Copy link just before Open in Jenkins and disables it without a build URL", () => {
    const html = renderHero({ buildUrl: "https://jenkins.example/job/app/1/" });
    const copy = findButton(html, "Copy link");
    assert.doesNotMatch(copy, / disabled=""/);
    const copyIndex = html.indexOf('aria-label="Copy link"');
    assert.ok(html.indexOf('aria-label="Build actions"') < copyIndex);
    assert.ok(copyIndex < html.indexOf('aria-label="Open in Jenkins"'));

    assert.match(findButton(renderHero(), "Copy link"), / (?:disabled=""|aria-disabled="true")/);
  });

  it("offers to release a kept build and shows its badge", () => {
    const html = renderHero({
      keptForever: true,
      actions: ["releaseKeep", "editBuild", "deleteBuild"]
    });

    assert.match(
      html,
      /<button[^>]*role="menuitem"(?![^>]*disabled=)[^>]*>.*?<\/svg>Stop keeping this build forever/
    );
    assert.match(html, /id="detail-kept-forever"[^>]*>.*Kept forever/);
  });

  it("disables delete for running builds but keeps the other actions", () => {
    const html = renderHero({ actions: ["stop", "keepForever", "editBuild"] });

    assert.match(
      html,
      /<button[^>]*role="menuitem"(?![^>]* disabled=)[^>]*aria-disabled="true"[^>]*>.*?<\/svg>Delete build \(unavailable while running\)/
    );
    assert.match(
      html,
      /<button[^>]*role="menuitem"(?![^>]*disabled=)[^>]*>.*?<\/svg>Keep this build forever/
    );
    assert.match(
      html,
      /<button[^>]*role="menuitem"(?![^>]*disabled=)[^>]*>.*?<\/svg>Edit display name/
    );
  });

  it.each([
    ["details are not loaded", { actions: [] }],
    ["a request is in progress", { actionBusy: true }]
  ])("disables every management action while %s", (_label, overrides) => {
    const html = renderHero(overrides);

    assert.match(findButton(html, "Build actions"), / (?:disabled=""|aria-disabled="true")/);
  });

  it("renders the description as plain text with preserved line breaks", () => {
    const html = renderHero({ description: 'Line one <img src=x onerror="alert(1)">\nLine two' });

    assert.match(html, /class="[^"]*whitespace-pre-line[^"]*"/);
    assert.match(html, /Line one &lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;\nLine two/);
    assert.doesNotMatch(html, /<img/);
  });

  it("omits the description block when there is none", () => {
    assert.doesNotMatch(renderHero(), /whitespace-pre-line/);
  });
});

describe("BuildStatusHero accessibility and meta", () => {
  it("names the progress bar while the build runs", () => {
    assert.match(
      renderHero(),
      /role="progressbar"[^>]*aria-label="Build in progress"|aria-label="Build in progress"[^>]*role="progressbar"/
    );
  });

  it("omits empty culprits along with their separator", () => {
    for (const culpritsLabel of ["", "None", "—"]) {
      const html = renderToStaticMarkup(
        createElement(BuildDetailsMetaFields, {
          durationLabel: "1m",
          timestampLabel: "today",
          culpritsLabel
        })
      );
      assert.doesNotMatch(html, /detail-culprits/);
      assert.equal(html.match(/>·</g)?.length, 1);
    }

    const withCulprits = renderToStaticMarkup(
      createElement(BuildDetailsMetaFields, {
        durationLabel: "1m",
        timestampLabel: "today",
        culpritsLabel: "Jane Doe"
      })
    );
    assert.match(withCulprits, /id="detail-culprits"[^>]*>.*Jane Doe/);
    assert.equal(withCulprits.match(/>·</g)?.length, 2);
  });

  it("separates test shortcuts from stage failure counts", () => {
    const summary = { ...EMPTY_TESTS, totalCount: 101, hasAnyResults: true };
    const html = renderHero({
      testsSummary: { ...summary, failedCount: 2, passedCount: 99 },
      stageCount: 8,
      failedStageCount: 3
    });
    findButton(html, "2 failed of 101 tests. Show failed tests");
    assert.match(html, /8 stages<span[^>]*> · 3 failed/);
    const clean = renderHero({ testsSummary: { ...summary, passedCount: 101 } });
    findButton(clean, "101 passed. Show all tests");
    assert.doesNotMatch(renderHero(), /Show all tests|Show failed tests/);
  });

  it("reports skipped tests without implying failures in the tests pill", () => {
    const pill = describeTestsPill({
      ...EMPTY_TESTS,
      totalCount: 926,
      skippedCount: 6,
      passedCount: 920,
      hasAnyResults: true
    });
    assert.equal(pill?.label, "920 passed · 6 skipped");
    assert.match(pill?.className ?? "", /text-success-foreground/);
  });
});

describe("BuildDetailsErrors", () => {
  it("reserves the blocking title for builds that never loaded", () => {
    assert.equal(resolveBuildDetailsErrorMode([], false), "none");
    assert.equal(resolveBuildDetailsErrorMode(["Build details: 404"], false), "blocking");
    assert.equal(resolveBuildDetailsErrorMode(["Pending inputs: 500"], true), "partial");
    assert.equal(
      hasLoadedBuildHeader({ resultLabel: "Unknown", timestampLabel: "Unknown" }),
      false
    );
    assert.equal(hasLoadedBuildHeader({ resultLabel: "Running", timestampLabel: "today" }), true);
  });

  it("lists section errors under a non-blocking heading once the build loaded", () => {
    const html = renderToStaticMarkup(
      createElement(BuildDetailsErrors, {
        errors: ["Pending inputs: HTTP 500"],
        buildLoaded: true,
        onRetry: () => undefined
      })
    );
    assert.match(html, /Some information couldn(’|'|&#x27;)t be loaded/);
    assert.doesNotMatch(html, /Unable to load build details/);
    assert.match(html, /<li>Pending inputs: HTTP 500<\/li>/);
    assert.match(html, /Retry/);
  });

  it("keeps the blocking title when nothing loaded", () => {
    const html = renderToStaticMarkup(
      createElement(BuildDetailsErrors, {
        errors: ["Build details: HTTP 404"],
        buildLoaded: false,
        onRetry: () => undefined
      })
    );
    assert.match(html, /Unable to load build details/);
  });
});

describe("CoverageGlanceCard", () => {
  const idle: BuildDetailsCoverageStateViewModel = {
    status: "idle",
    showTab: true,
    qualityGates: [],
    modifiedFiles: [],
    summaryOnly: false
  };

  it("labels the overall gate result as a quality gate, not a build status", () => {
    const html = renderToStaticMarkup(
      createElement(CoverageGlanceCard, {
        coverageState: {
          ...idle,
          status: "available",
          overallQualityGateStatusLabel: "Unstable",
          overallQualityGateStatusClass: "warning"
        }
      })
    );
    assert.match(html, />Quality gate: Unstable</);
  });

  it("links to coverage details with a matching accessible name", () => {
    const html = renderToStaticMarkup(
      createElement(CoverageGlanceCard, {
        coverageState: {
          ...idle,
          status: "available",
          qualityGates: [{ name: "Lines", statusLabel: "Passed", statusClass: "success" }]
        },
        onShowCoverage: () => undefined
      })
    );
    assert.match(html, />View coverage details</);
    assert.doesNotMatch(html, /aria-label="Open the Tests tab/);
  });

  it("omits the shortcut until there are gates or modified files to inspect", () => {
    for (const status of ["idle", "loading", "unavailable", "error", "available"] as const) {
      const html = renderToStaticMarkup(
        createElement(CoverageGlanceCard, {
          coverageState: { ...idle, status },
          onShowCoverage: () => undefined
        })
      );
      assert.doesNotMatch(html, /View coverage details/);
      if (status === "idle") assert.match(html, /Loading coverage results/);
    }
  });

  it("shows the error message with a failure border", () => {
    const html = renderToStaticMarkup(
      createElement(CoverageGlanceCard, {
        coverageState: { ...idle, status: "error", errorMessage: "HTTP 500" }
      })
    );
    assert.match(html, /Coverage data could not be loaded for this build\. HTTP 500/);
    assert.match(html, /border-failure-border-subtle/);
  });

  it("explains when coverage is unavailable", () => {
    const html = renderToStaticMarkup(
      createElement(CoverageGlanceCard, { coverageState: { ...idle, status: "unavailable" } })
    );
    assert.match(html, /Coverage data is unavailable for this build\./);
    assert.doesNotMatch(html, /border-failure-border-subtle/);
  });
});
