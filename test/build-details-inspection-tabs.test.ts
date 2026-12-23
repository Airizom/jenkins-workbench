import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { useBuildDetailsTabs } from "../src/panels/buildDetails/webview/hooks/useBuildDetailsTabs";
import { collectionTabs, useInspection } from "../src/panels/buildDetails/webview/Inspection";
import {
  buildInitialState,
  DEFAULT_INSIGHTS
} from "../src/panels/buildDetails/webview/state/buildDetailsState";
import type { BuildDetailsViewModel } from "../src/panels/buildDetails/shared/BuildDetailsContracts";

vi.mock("../src/panels/shared/webview/lib/vscodeApi", () => ({
  getVsCodeState: () => undefined,
  postVsCodeMessage: vi.fn(),
  setVsCodeState: vi.fn()
}));

function InspectionTabs({
  hasChanges,
  hasArtifacts
}: {
  hasChanges: boolean;
  hasArtifacts: boolean;
}) {
  const inspection = { generation: 1, hasChanges, hasArtifacts };
  const state = buildInitialState({
    loading: false,
    loadToken: 1,
    insights: { ...DEFAULT_INSIGHTS, inspection }
  } as BuildDetailsViewModel);
  const { availableTabs, selectedTab } = useBuildDetailsTabs({
    ...collectionTabs(state),
    hasPendingInputs: false,
    hasPipelineStages: false,
    hasTests: false
  });
  const view = useInspection(state, selectedTab, [], vi.fn()).inspection;
  return createElement(
    "nav",
    null,
    availableTabs.map((tab) =>
      createElement(
        "span",
        { key: tab, "data-tab-value": tab },
        tab === "changes" ? view.changes : tab === "artifacts" ? view.artifacts : tab
      )
    )
  );
}

it("shows collection tabs only when the build summary reports the collection", () => {
  function render(hasChanges: boolean, hasArtifacts: boolean) {
    return renderToStaticMarkup(createElement(InspectionTabs, { hasChanges, hasArtifacts }));
  }
  const changes = render(true, false);
  expect(changes).toContain("Loading source and changes");
  expect(changes).toContain('data-tab-value="changes"');
  expect(changes).not.toContain('data-tab-value="artifacts"');
  const artifacts = render(false, true);
  expect(artifacts).toContain("Artifact browser");
  expect(artifacts).toContain('data-tab-value="artifacts"');
  expect(artifacts).not.toContain('data-tab-value="changes"');
});
