import * as assert from "node:assert/strict";
import * as vscode from "vscode";

describe("compiled webview theming", () => {
  it("updates status and ANSI colors in place and suppresses state animations", async function () {
    this.timeout(15_000);
    const extension = vscode.extensions.getExtension("airizom.jenkins-workbench");
    assert.ok(extension);
    const load = (name: string) =>
      import(
        vscode.Uri.joinPath(
          extension.extensionUri,
          "out-test",
          "host",
          "panels",
          "shared",
          "webview",
          name
        ).fsPath
      );
    const { resolveWebviewAssets, getWebviewAssetsRoot } = await load("WebviewAssets.js");
    const { createTypedPanelRenderer } = await load("WebviewHtml.js");
    const { createNonce } = await load("WebviewNonce.js");
    const panel = vscode.window.createWebviewPanel(
      "jenkinsWorkbench.themeSmoke",
      "Theme checks",
      vscode.ViewColumn.Active,
      { enableScripts: true, localResourceRoots: [getWebviewAssetsRoot(extension.extensionUri)] }
    );
    const nonce = createNonce();
    const { webview } = panel;
    // Use the shipped CSS and scripts. Override only this document's variables,
    // leaving the user's workbench settings and other tests alone.
    const probe = `
      <div id="probe" data-state="active" class="data-[state=active]:animate-fade-up">
        <pre class="console-output"><span class="console-ansi-fg-0">Black</span><span class="console-ansi-bg-0"><span class="console-ansi-fg-0">Nested</span></span>
          <mark class="console-match console-match--active">Active</mark>
          <mark class="console-match">Other</mark>
        </pre>
      </div>
      <script nonce="${nonce}">
        const api = acquireVsCodeApi();
        window.acquireVsCodeApi = () => api;
        window.addEventListener("load", async () => {
          const root = document.documentElement.style;
          const color = selector => getComputedStyle(document.querySelector(selector)).color;
          document.body.classList.remove("vscode-reduce-motion");
          const animationName = () => getComputedStyle(document.querySelector("#probe")).animationName;
          const originalAnimation = animationName();
          document.body.classList.add("vscode-reduce-motion");
          root.setProperty("--vscode-jenkinsWorkbench-status.success", "#ff00fe");
          root.setProperty("--vscode-editor-findMatchBackground", "#9e6a03");
          root.setProperty("--vscode-editor-findMatchForeground", "#cccccc");
          root.setProperty("--vscode-editor-findMatchHighlightBorder", "#f38518");
          root.setProperty("--vscode-terminal-ansiBlack", "#000000");
          root.setProperty("--vscode-terminal-background", "#000000");
          await Promise.resolve();
          const active = color("#probe .console-match--active");
          const otherBorder = getComputedStyle(document.querySelector("#probe mark:last-child")).outlineColor;
          const dark = color("#probe .console-ansi-fg-0");
          root.setProperty("--vscode-terminal-background", "#ffffff");
          root.setProperty("--vscode-terminal-foreground", "#123456");
          await Promise.resolve();
          api.postMessage({
            type: "themeProbe",
            success: getComputedStyle(document.body).getPropertyValue("--success").trim(),
            originalAnimation,
            animation: animationName(),
            active,
            otherBorder,
            terminalText: color("#probe .console-output"),
            dark,
            light: color("#probe .console-ansi-fg-0"),
            nested: color("#probe .console-ansi-bg-0 span")
          });
        });
      </script>`;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = new Promise<Record<string, string>>((resolve, reject) => {
        timeout = setTimeout(() => reject(new Error("Webview did not report colors")), 10_000);
        webview.onDidReceiveMessage((message) => {
          if (message?.type === "themeProbe") resolve(message);
        });
      });
      const html = createTypedPanelRenderer("build").renderPanelHtml(
        { loading: true },
        {
          ...resolveWebviewAssets(webview, extension.extensionUri, "buildDetails"),
          cspSource: webview.cspSource,
          nonce
        }
      );
      webview.html = html.replace("<body>", `<body>${probe}`);
      const values = await result;
      assert.equal(values.success, "#ff00fe");
      assert.notEqual(values.originalAnimation, "none");
      assert.equal(values.animation, "none");
      assert.notEqual(values.active, "rgb(204, 204, 204)");
      assert.equal(values.otherBorder, "rgb(243, 133, 24)");
      assert.equal(values.terminalText, "rgb(18, 52, 86)");
      assert.equal(values.light, "rgb(0, 0, 0)");
      assert.notEqual(values.dark, values.light);
      assert.equal(values.nested, values.dark);
    } finally {
      clearTimeout(timeout);
      panel.dispose();
    }
  });
});
