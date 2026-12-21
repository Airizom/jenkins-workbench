import * as assert from "node:assert/strict";
import * as vscode from "vscode";

describe("Build Details webview", () => {
  it("restores tab positions but honors explicit test and coverage shortcuts", async function () {
    this.timeout(20_000);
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
    // Ensure both tabs have scrollable content regardless of the host window size.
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
          const select = async name => {
            tab(name).dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
            await waitFor(() => tab(name).getAttribute("aria-selected") === "true", name);
          };
          const click = label => {
            const button = [...document.querySelectorAll('button')].find(b => b.textContent === label);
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
          15_000
        );
        webview.onDidReceiveMessage((message) => {
          if (message?.type === "navigation") resolve(message);
        });
      });
      const html = createTypedPanelRenderer("build").renderPanelHtml(state, {
        ...resolveWebviewAssets(webview, extension.extensionUri, "buildDetails"),
        cspSource: webview.cspSource,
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
