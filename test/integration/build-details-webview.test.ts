import * as assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import * as vscode from "vscode";

// Supply only the requested page, so the probe must round-trip through the
// webview message bridge to see the last item in either collection.
function inspectionFixture(
  section: string,
  { page = 0, offset = 0 }: { page?: number; offset?: number }
) {
  switch (section) {
    case "metadata":
      return {
        fields: [{ label: "Environment", value: "Smoke controller" }],
        navigation: [],
        causes: [{ label: "Manual", user: "Smoke user" }],
        causeCount: 1,
        causeOffset: 0
      };
    case "execution":
      return {
        timing: { running: false, duration: 3000 },
        inventory: "idle",
        queue: "idle",
        assignedLabels: [],
        allocations: [],
        canBrowseWorkspace: false,
        partial: false
      };
    case "parameters":
      return {
        status: "available",
        total: 2,
        matched: 2,
        offset: 0,
        items: [
          {
            name: "NOTES",
            status: "visible",
            kind: "String",
            id: randomUUID(),
            value: "line 1\nline 2",
            length: 13
          },
          { name: "TOKEN", status: "masked", replacement: "[redacted]" }
        ]
      };
    case "changes":
      return {
        status: "available",
        sourcePage: 0,
        sourceCount: 0,
        sources: [],
        total: 26,
        matched: 26,
        page,
        query: "",
        rows: Array.from({ length: page === 0 ? 25 : 1 }, (_, i) => ({
          targetId: randomUUID(),
          message: `Change number ${page * 25 + i + 1}`,
          actions: [],
          fileCount: 0,
          expandable: false
        }))
      };
    case "artifacts":
      return {
        status: "available",
        total: 51,
        matches: 51,
        offset,
        flat: false,
        query: "",
        breadcrumbs: [],
        items: Array.from({ length: offset === 0 ? 50 : 1 }, (_, i) => {
          const name = `report-${offset + i + 1}.txt`;
          return { targetId: randomUUID(), name, relativePath: name };
        })
      };
    default:
      throw new Error(`Unexpected inspection section ${section}`);
  }
}

describe("Build Details webview", () => {
  it("restores tabs and scroll positions, pages collections and honors test shortcuts", async function () {
    this.timeout(40_000);
    const extension = vscode.extensions.getExtension("airizom.jenkins-workbench");
    assert.ok(extension);
    const load = (file: string) =>
      import(
        vscode.Uri.joinPath(
          extension.extensionUri,
          "out-test",
          "host",
          "panels",
          "shared",
          "webview",
          file
        ).fsPath
      );
    const { resolveWebviewAssets, getWebviewAssetsRoot } = await load("WebviewAssets.js");
    const { createTypedPanelRenderer } = await load("WebviewHtml.js");
    const { createNonce } = await load("WebviewNonce.js");
    const panel = vscode.window.createWebviewPanel(
      "jenkinsWorkbench.buildDetailsSmoke",
      "Build Details navigation",
      vscode.ViewColumn.Active,
      { enableScripts: true, localResourceRoots: [getWebviewAssetsRoot(extension.extensionUri)] }
    );
    const { webview } = panel;
    const nonce = createNonce();
    const state = {
      loadToken: 1,
      insights: {
        inspection: { generation: 1, hasArtifacts: true, hasChanges: true },
        changelogItems: [],
        changelogOverflow: 0,
        artifacts: [],
        artifactsOverflow: 0,
        testSummaryLabel: "",
        hasFailedTests: true
      },
      resultClass: "failure",
      testState: {
        summary: {
          hasAnyResults: true,
          totalCount: 2,
          passedCount: 1,
          failedCount: 1,
          skippedCount: 0
        },
        results: {
          loading: false,
          items: [
            { id: "1", name: "Failed case", status: "failed", statusLabel: "Failed" },
            { id: "2", name: "Passing case", status: "passed", statusLabel: "Passed" }
          ]
        }
      },
      coverageState: {
        status: "available",
        showTab: true,
        modifiedFiles: [],
        qualityGates: [{ name: "Lines", statusLabel: "Passed", statusClass: "success" }]
      }
    };
    // Ensure all tabs have scrollable content regardless of the host window size.
    const probe = `
      <style>[role="tabpanel"] { min-height: 200vh }</style>
      <script nonce="${nonce}">
        // Electron suspends animation frames and scroll events when the
        // extension host window is occluded, even for its active editor.
        if (document.hidden) {
          window.requestAnimationFrame = callback => setTimeout(() => callback(performance.now()), 16);
          window.cancelAnimationFrame = clearTimeout;
        }
        const api = acquireVsCodeApi();
        window.acquireVsCodeApi = () => api;
        window.addEventListener("load", async () => {
          const waitFor = async (condition, description) => {
            const deadline = performance.now() + 3000;
            while (!condition()) {
              if (performance.now() > deadline) throw new Error("Timed out waiting for " + description);
              await new Promise(done => setTimeout(done, 20));
            }
          };
          const tab = name => document.querySelector('[data-tab-value="' + name + '"]');
          const shows = text => {
            const selected = document.querySelector('[data-tab-value][aria-selected="true"]');
            return document.getElementById(selected?.getAttribute("aria-controls"))?.textContent.includes(text);
          };
          const select = async name => {
            tab(name).dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
            await waitFor(() => tab(name).getAttribute("aria-selected") === "true", name);
          };
          const click = (label, root = document) => {
            const button = [...root.querySelectorAll('button')].find(b => b.textContent === label);
            if (!button) throw new Error("Missing button " + label);
            button.click();
          };
          const filter = () => document.querySelector('[aria-label="Filter tests by status"] [data-state="on"]').textContent;
          const revealed = label => {
            const target = document.querySelector('section[aria-label="' + label + '"]');
            const inset = parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop);
            const top = target.getBoundingClientRect().top;
            // Background windows can scroll but cannot always receive focus.
            return Math.abs(top - inset) < 8 && (document.hidden || document.activeElement === target);
          };
          try {
            document.body.classList.add("vscode-reduce-motion");
            await waitFor(() => tab("tests"), "tab bar");
            await waitFor(() => tab("details").getAttribute("aria-selected") === "true" &&
              shows("Smoke user"), "restored Details tab");
            api.postMessage({type: "beforeExpand"});
            click("Build Parameters");
            await waitFor(() => document.querySelector('[aria-label="Copy value of NOTES"]'), "expanded parameters");
            if (document.querySelector('[aria-label="Copy value of TOKEN"]') ||
                !shows("[redacted]")) throw new Error("Unsafe parameter controls");
            tab("changes").dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
            await waitFor(() => tab("changes").getAttribute("aria-selected") === "true" &&
              shows("Change number 25"), "keyboard selection of Changes");
            document.querySelector('[aria-label="Next changelog page"]').click();
            await waitFor(() => shows("Change number 26"), "second changelog page");
            await select("artifacts");
            const file = number => document.querySelector('[aria-label="Select report-' + number + '.txt"]');
            await waitFor(() => file(50), "artifact list");
            file(50).click();
            click("Next", document.querySelector('[aria-label="Artifact browser"]'));
            await waitFor(() => file(51), "second artifact page");
            await select("details");
            await select("artifacts");
            await waitFor(() => file(51) && shows("Download selected (1)") &&
              api.getState()?.buildDetailsUi?.selectedTab === "artifacts", "restored artifact page and selection");
            if (/report-51|line 1|Change number/.test(JSON.stringify(api.getState()))) {
              throw new Error("Inspection data was persisted");
            }
            await select("overview");
            window.scrollTo(0, 120);
            window.dispatchEvent(new Event("scroll"));
            await select("tests");
            const firstVisit = scrollY;
            click("Passed (1)");
            await waitFor(() => filter() === "Passed (1)", "passed filter");
            await select("overview");
            const restored = scrollY;
            click("View coverage details");
            await waitFor(() => revealed("Coverage"), "coverage");
            const preserved = filter();
            await select("overview");
            click("View failed tests");
            await waitFor(() => revealed("Test cases"), "test list");
            const selected = filter();
            click("Passed (1)");
            await waitFor(() => filter() === "Passed (1)", "passed filter before header shortcut");
            const shortcut = document.querySelector('header button[aria-label*="Show failed tests"]');
            shortcut.click();
            await waitFor(() => revealed("Test cases") && filter() === "Failed (1)", "header shortcut on Tests");
            await select("overview");
            shortcut.click();
            await waitFor(() => revealed("Test cases") && tab("tests").getAttribute("aria-selected") === "true", "header shortcut from Overview");
            api.postMessage({type:"navigation", firstVisit, restored, preserved, selected});
          } catch(error) {
            api.postMessage({type:"navigation",error:String(error)});
          }
        });
      </script>`;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = new Promise<unknown>((resolve, reject) => {
        timeout = setTimeout(
          () => reject(new Error("Build Details did not report navigation")),
          35_000
        );
        let expanded = false;
        webview.onDidReceiveMessage((message) => {
          if (message?.type === "beforeExpand") expanded = true;
          if (message?.type === "inspectBuild") {
            const { section, loadToken, generation, request } = message;
            if (!expanded && ["parameters", "changes", "artifacts"].includes(section)) {
              reject(new Error(`Loaded ${section} before it was opened`));
              return;
            }
            void webview.postMessage({
              type: "inspectionResult",
              loadToken,
              generation,
              section,
              model: inspectionFixture(section, request)
            });
          }
          if (message?.type === "navigation") resolve(message);
        });
      });
      const html = createTypedPanelRenderer("build").renderPanelHtml(state, {
        ...resolveWebviewAssets(webview, extension.extensionUri, "buildDetails"),
        cspSource: webview.cspSource,
        panelState: {
          scope: "workspace",
          environmentId: "smoke",
          buildUrl: "https://jenkins.example/job/test/99/",
          buildDetailsUi: { selectedTab: "details" }
        },
        nonce
      });
      webview.html = html.replace("<body>", `<body>${probe}`);
      assert.deepEqual(await result, {
        type: "navigation",
        firstVisit: 0,
        restored: 120,
        preserved: "Passed (1)",
        selected: "Failed (1)"
      });
    } finally {
      clearTimeout(timeout);
      panel.dispose();
    }
  });
});
