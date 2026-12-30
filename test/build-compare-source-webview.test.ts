import { buildCompareScenarios } from "../dev/webview-preview/fixtures/buildCompare";
import { BuildCompareApp } from "../src/panels/buildCompare/webview/BuildCompareApp";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, expect, vi } from "vitest";
import {
  initialSourceModel,
  type SourceChangesModel,
  type SourceFile
} from "../src/panels/buildCompare/shared/SourceChanges";
import { SourceChangesSection } from "../src/panels/buildCompare/webview/components/buildCompare/source/SourceChangesSection";
import { SourceFiles } from "../src/panels/buildCompare/webview/components/buildCompare/source/SourceFiles";
import {
  fileTree,
  filterCommits,
  filterFiles
} from "../src/panels/buildCompare/webview/components/buildCompare/source/sourceModel";
import * as panelState from "../src/panels/buildCompare/webview/lib/buildComparePanelState";

const repo = {
  id: "app",
  repository: "github.com/example/app",
  local: true,
  baseline: "1".repeat(40),
  target: "2".repeat(40)
};
const change = {
  id: "example",
  author: "Sam Example",
  message: "Fix <widget>\nSet the layout",
  sha: "0abcd".repeat(8),
  web: true,
  timestamp: 1700000000000
};
const rename: SourceFile = {
  id: "move",
  path: "src/new.ts",
  oldPath: "src/old.ts",
  status: "renamed",
  additions: 4,
  deletions: 12
};
const actions = { busy: false, request: vi.fn(), repositoryId: repo.id };
const section = (overrides: Partial<SourceChangesModel>) =>
  renderToStaticMarkup(
    createElement(SourceChangesSection, {
      ...actions,
      section: { ...initialSourceModel(), ...overrides }
    })
  );

describe("Source Changes", () => {
  it("keeps all Build Compare development previews renderable", () => {
    for (const initialState of Object.values(buildCompareScenarios)) {
      const html = renderToStaticMarkup(createElement(BuildCompareApp, { initialState }));
      expect(html).toContain("Source Changes");
      expect(html).toContain("Jenkins Changelog");
    }
  });
  it("reports loading and gives unavailable, failed and limited comparisons an independent retry", () => {
    const loading = section({});
    expect(loading).toContain('aria-busy="true"');
    expect(loading).not.toContain("Retry source changes");
    for (const status of ["error", "unavailable", "tooLarge"] as const) {
      const html = section({ status, summaryLabel: "Cannot compare", detail: "Open locally" });
      expect(html).toContain("Open locally");
      expect(html).toContain("Retry source changes");
    }
  });

  it("renders a meaningful identical state without unnecessary controls", () => {
    const html = section({
      repositories: [{ ...repo, target: repo.baseline }],
      selectedId: repo.id,
      status: "identical",
      summaryLabel: "Same revision"
    });
    expect(html).toContain("Same revision");
    expect(html).toContain(repo.baseline);
    expect(html).not.toContain("Search commits");
    expect(html).not.toContain("Retry source changes");
  });

  it("only offers matching repositories for selection and supports multiple local clones", () => {
    const repositories = [
      { ...repo, multipleClones: true },
      { ...repo, id: "other", repository: "host/no/match", local: false }
    ];
    const html = section({ repositories, status: "available" });
    expect(html).toContain(`aria-label="Compare ${repo.repository}"`);
    expect(html).toContain("No matching local checkout");
    expect(html).not.toContain("Compare host/no/match");
    expect(html).not.toContain("Search commits");
    expect(section({ repositories, status: "available", selectedId: repo.id })).toContain(
      "Change checkout for"
    );
  });

  it("explains divergence, tested merges and truncation and bounds rendered results", () => {
    const html = section({
      repositories: [{ ...repo, targetPull: "f".repeat(40) }],
      selectedId: repo.id,
      ancestor: false,
      status: "available",
      notices: ["Showing first 500"],
      additions: 7,
      deletions: 15,
      commitCount: 512,
      files: [rename],
      fileCount: 1,
      commits: Array.from({ length: 500 }, (_, i) => ({ ...change, id: String(i) }))
    });
    for (const label of [
      "not an ancestor",
      "Tested merge",
      repo.target,
      "PR source",
      "Showing first 500",
      "Fix &lt;widget&gt;",
      "Next commits page",
      "Open commit 0abcd0abcd0a in browser",
      "+7",
      "−15"
    ])
      expect(html).toContain(label);
    expect(html.match(/Copy SHA /g)).toHaveLength(25);
  });

  it("searches the listed commits across full SHAs, authors and message bodies", () => {
    for (const query of ["  EXAMPLE", "layout", "0abcd0abcd0abcd"])
      expect(filterCommits([change], query)).toEqual([change]);
    expect(filterCommits([change], "nobody")).toEqual([]);
  });

  it("groups files without conflating a directory with a removed file at the same path", () => {
    const removed: SourceFile = { id: "removed", path: "src", status: "deleted" };
    const files = [removed, rename];
    const tree = fileTree(files);
    expect(tree.files).toEqual([removed]);
    expect(tree.folders.get("src")?.files).toEqual([rename]);
    expect(filterFiles(files, "", "all")).toBe(files);
    expect(filterFiles(files, "   ", "all")).toBe(files);
    expect(filterFiles(files, "OLD", "all")).toEqual([rename]);
    expect(filterFiles(files, "new", "renamed")).toEqual([rename]);
    expect(filterFiles(files, "old", "added")).toEqual([]);
  });

  it("restores the tree layout and collapses single-child folders without losing full diff paths", () => {
    const layout = vi
      .spyOn(panelState, "readBuildCompareUiState")
      .mockReturnValue({ sourceLayout: "tree" });
    try {
      const files: SourceFile[] = [
        { id: "a", path: "src/ui/panel/index.ts", status: "added" },
        { id: "b", path: "src/ui/panel/lib/util.ts", status: "modified" }
      ];
      const html = renderToStaticMarkup(createElement(SourceFiles, { ...actions, files }));
      expect(html).toContain('aria-label="Toggle folder src/ui/panel"');
      expect(html).toContain('aria-label="Toggle folder src/ui/panel/lib"');
      expect(html).not.toContain('aria-label="Toggle folder src"');
      for (const file of files) expect(html).toContain(`Open diff for ${file.path}`);
    } finally {
      layout.mockRestore();
    }
  });

  it("labels binary and empty files, rename transitions, stats and native actions", () => {
    const files: SourceFile[] = [
      rename,
      { id: "empty", path: "empty", status: "added", empty: true },
      {
        id: "image",
        path: "photo.jpg",
        status: "deleted",
        binary: true,
        unavailable: "Missing object."
      }
    ];
    const html = renderToStaticMarkup(createElement(SourceFiles, { ...actions, files, total: 3 }));
    for (const label of [
      "Binary",
      "Content unavailable. Missing object. Select the path to retry.",
      "Empty file",
      "Renamed",
      "src/old.ts",
      "Open diff for src/new.ts",
      "Copy path for photo.jpg",
      "+4",
      "−12"
    ])
      expect(html).toContain(label);
  });
});
