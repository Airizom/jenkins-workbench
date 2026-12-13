import * as assert from "node:assert/strict";
import * as vscode from "vscode";

describe("Node Details webview", () => {
  it("reveals shortcut targets, scrolls JSON and keeps the reader's log position", async function () {
    this.timeout(20_000);
    const extension = vscode.extensions.getExtension("airizom.jenkins-workbench");
    assert.ok(extension);
    const load = (file: string) =>
      import(
        vscode.Uri.joinPath(extension.extensionUri, "out-test", "host", "panels", file).fsPath
      );
    const { resolveWebviewAssets, getWebviewAssetsRoot } = await load(
      "shared/webview/WebviewAssets.js"
    );
    const { createNonce } = await load("shared/webview/WebviewNonce.js");
    const { renderNodeDetailsHtml } = await load("nodeDetails/NodeDetailsRenderer.js");
    const { buildNodeDetailsViewModel } = await load("nodeDetails/NodeDetailsViewModel.js");
    const state = buildNodeDetailsViewModel({
      details: {
        displayName: "agent",
        offline: false,
        temporarilyOffline: false,
        monitorData: { sample: Array(100).fill("metric") }
      },
      advancedLoaded: true,
      errors: []
    });
    const panel = vscode.window.createWebviewPanel(
      "jenkinsWorkbench.nodeDetailsSmoke",
      "Node Details navigation",
      vscode.ViewColumn.Active,
      { enableScripts: true, localResourceRoots: [getWebviewAssetsRoot(extension.extensionUri)] }
    );
    const { webview } = panel;
    const nonce = createNonce();
    // Constrain the strip independently of the size of the test window.
    const probe = `
      <style>[role="tablist"] { max-width: 280px }</style>
      <script nonce="${nonce}">
        const api = acquireVsCodeApi();
        window.acquireVsCodeApi = () => api;
        window.addEventListener("load", async () => {
          const waitFor = async (check, label) => {
            const deadline = performance.now() + 3000;
            while (!check()) {
              if (performance.now() > deadline) throw new Error("Timed out waiting for " + label);
              await new Promise(done => setTimeout(done, 20));
            }
          };
          const button = name => [...document.querySelectorAll("button")].find(b => b.textContent.startsWith(name));
          const sendLog = text => window.dispatchEvent(new MessageEvent("message", {data: {
            type:"updateNodeAgentLog", payload:{text, following:true, loading:false, omitted:false}
          }}));
          try {
            document.body.classList.add("vscode-reduce-motion");
            await waitFor(() => button("Open diagnostics"), "overview");
            button("Open diagnostics").click();
            await waitFor(() => {
              const selected = document.querySelector('[role="tab"][aria-selected="true"]');
              const strip = document.querySelector('[role="tablist"]');
              return selected?.textContent === "Diagnostics" && (document.hidden || selected === document.activeElement)
                && selected.getBoundingClientRect().right <= strip.getBoundingClientRect().right + 1;
            }, "visible Diagnostics tab");
            button("Raw JSON").click();
            const region = () => document.querySelector('[aria-label="Raw node JSON"]');
            await waitFor(() => region()?.scrollHeight > region()?.clientHeight, "scrollable JSON");
            region().scrollTop = region().scrollHeight;
            if (region().scrollTop <= 0) throw new Error("JSON did not scroll");
            button("Agent Log").dispatchEvent(new MouseEvent("mousedown", { bubbles:true, button:0 }));
            await waitFor(() => document.querySelector("textarea"), "agent log");
            const log = document.querySelector("textarea");
            const lines = "agent output\\n".repeat(400);
            sendLog(lines);
            await waitFor(() => log.scrollTop > 100, "initial follow");
            log.scrollTop = 32;
            log.dispatchEvent(new Event("scroll"));
            await waitFor(() => button("Jump to latest"), "reading older output");
            sendLog(lines + "new line");
            await waitFor(() => log.value.endsWith("new line"), "new output");
            const position = log.scrollTop;
            button("Jump to latest").click();
            await waitFor(() => log.scrollHeight - log.scrollTop - log.clientHeight <= 2, "jump to latest");
            api.postMessage({type:"nodeProbe",position});
          } catch (error) {
            api.postMessage({type:"nodeProbe",error:String(error)});
          }
        });
      </script>`;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = new Promise<unknown>((resolve, reject) => {
        timer = setTimeout(() => reject(new Error("No Node Details probe response")), 15_000);
        webview.onDidReceiveMessage((message) => {
          if (message?.type === "nodeProbe") resolve(message);
        });
      });
      const html = renderNodeDetailsHtml(state, {
        ...resolveWebviewAssets(webview, extension.extensionUri, "nodeDetails"),
        cspSource: webview.cspSource,
        nonce
      });
      webview.html = html.replace("<body>", `<body>${probe}`);
      assert.deepEqual(await result, { type: "nodeProbe", position: 32 });
    } finally {
      clearTimeout(timer);
      panel.dispose();
    }
  });
});
