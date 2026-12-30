import * as assert from "node:assert/strict";
import * as vscode from "vscode";

describe("Job History webview", () => {
  it("mounts the compiled panel in the extension host with fixture history", async function () {
    this.timeout(process.env.JENKINS_HISTORY_MANUAL_SMOKE ? 150_000 : 15_000);
    const extension = vscode.extensions.getExtension("airizom.jenkins-workbench");
    assert.ok(extension);
    const load = (relative: string) =>
      // The shipped extension is one esbuild bundle; tests load the per-module tsc
      // build of the host sources from out-test/host instead.
      import(vscode.Uri.joinPath(extension.extensionUri, "out-test", "host", relative).fsPath);
    const [
      { HistoryController },
      { HistoryService },
      { resolveWebviewAssets, getWebviewAssetsRoot },
      { createTypedPanelRenderer },
      { createNonce }
    ] = await Promise.all([
      load("panels/jobHistory/HistoryController.js"),
      load("history/HistoryService.js"),
      load("panels/shared/webview/WebviewAssets.js"),
      load("panels/shared/webview/WebviewHtml.js"),
      load("panels/shared/webview/WebviewNonce.js")
    ]);
    const environment = {
      environmentId: "fixture",
      scope: "workspace",
      url: "https://jenkins.example/"
    };
    const jobUrl = `${environment.url}job/fixture/`;
    const builds = [43, 42, 41, 40, 39].map((number, index) => ({
      number,
      queueId: 100 + number,
      building: false,
      url: `${jobUrl}${number}/`,
      result: index === 1 ? "SUCCESS" : "FAILURE",
      timestamp: 1700000000000 - index * 100_000,
      duration: 18000 + index * 1000
    }));
    const getReport = (url: string) => ({
      suites: [
        {
          name: "ExampleSuite",
          cases: [
            {
              name: "newFailure",
              className: "ExampleTest",
              status: url.endsWith("43/") ? "FAILED" : "PASSED",
              age: url.endsWith("43/") ? 1 : 0,
              failedSince: url.endsWith("43/") ? 43 : 0
            },
            {
              name: "persistentFailure",
              className: "ExampleTest",
              status: "FAILED",
              age: 30,
              failedSince: 10
            },
            {
              name: "intermittentFailure",
              className: "ExampleTest",
              status: url.endsWith("42/") ? "PASSED" : "FAILED"
            }
          ]
        }
      ]
    });
    let workflowRequests = 0;
    const data = {
      getWorkflowRun: async (_environment: unknown, _url: string, build: { number: number }) => {
        workflowRequests++;
        if (workflowRequests > builds.length)
          await new Promise((resolve) => setTimeout(resolve, 50));
        const latest = build.number === 43;
        return {
          id: String(build.number),
          stages: [
            {
              id: String(build.number + 5),
              name: "Compile",
              status: "SUCCESS",
              durationMillis: latest ? 49000 : 28000
            },
            {
              id: "50",
              name: "Tests",
              status: latest ? "FAILED" : "SUCCESS",
              parallelStages: [
                { id: "51", name: "Linux", status: "SUCCESS", durationMillis: 5000 },
                {
                  id: "52",
                  name: "Windows",
                  status: latest ? "FAILED" : "SUCCESS",
                  durationMillis: 62000
                }
              ]
            },
            {
              id: "53",
              name: "Deploy",
              status: latest ? "NOT_EXECUTED" : "SUCCESS",
              durationMillis: latest ? 0 : 31000
            },
            ...Array.from({ length: 60 }, (_, i) => ({
              id: String(100 + i),
              name: `Shard ${i}`,
              status: "SUCCESS",
              durationMillis: 32000
            }))
          ]
        };
      },
      getBuildsForJob: async () => builds,
      getTestReport: async (_environment: unknown, url: string) => getReport(url)
    };
    const history = new HistoryService(data);
    const changes = new vscode.EventEmitter<void>();
    const panel = vscode.window.createWebviewPanel(
      "jenkinsWorkbench.historySmoke",
      "Job History fixture",
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [getWebviewAssetsRoot(extension.extensionUri)]
      }
    );
    let opened!: (selection: unknown[]) => void;
    const navigation = new Promise<unknown[]>((resolve) => {
      opened = resolve;
    });
    const controller = new HistoryController(panel, {
      data,
      history,
      environments: { onDidChange: changes.event },
      baseline: {
        resolve: async () => ({
          status: "available",
          label: "main",
          build: { number: 80, url: `${environment.url}job/main/80/`, timestamp: 1699999900000 },
          report: {
            status: "available",
            cases: [
              {
                key: JSON.stringify(["ExampleTest", "ExampleSuite", "persistentFailure"]),
                name: "persistentFailure",
                outcome: "failed"
              }
            ]
          }
        })
      },
      openBuild: async (...args: unknown[]) => opened(args),
      compare: async () => {},
      openJob: async () => {}
    });
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const ready = new Promise<void>((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error("Job History webview did not mount")), 10_000);
      panel.webview.onDidReceiveMessage((message) => {
        if (message?.type === "historyAction" && message.action === "ready") resolve();
      });
    });
    try {
      const nonce = createNonce();
      // Exercise the compiled React + extension-host message path under the panel's CSP.
      const driver = `<script nonce="${nonce}">
        window.addEventListener("message",event=>{
          if(event.data?.type!=="exerciseStages")return;
          let previous, centered;
          const tick=setInterval(()=>{
            const cell=document.querySelector("[data-stage-cell]");
            if(cell){
              const viewport=cell.closest("table").parentElement;
              const refresh=Array.from(document.querySelectorAll("button")).find(el=>el.textContent.includes("Refresh history"));
              if (!refresh) return;
              if (previous) {
                if (previous!==cell && document.activeElement.title.includes("Shard 29") && Math.abs(viewport.scrollLeft-centered)<2) {
                  clearInterval(tick);
                  document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:"Home",bubbles:true}));
                  document.activeElement.click();
                }
                return;
              }
              const active=document.activeElement;
              if(centered!==undefined){
                if(active.title.includes("Shard 29") && active.tabIndex===0){
                  previous=cell;
                  refresh.click();
                }
                return;
              }
              if(active.title.includes("Shard 59") && active.tabIndex===0 && viewport.scrollLeft>0){
                // Reproduce refresh while the final scrollend is still pending.
                viewport.addEventListener("scrollend", event => event.stopImmediatePropagation(), true);
                const middle=document.querySelector('[data-stage-cell][title*="Shard 29"]');
                middle.focus();
                if(!document.hasFocus()) middle.dispatchEvent(new FocusEvent("focusin",{bubbles:true}));
                middle.scrollIntoView({inline:"center",block:"nearest"});
                centered=viewport.scrollLeft;
                return;
              }
              cell.focus();
              cell.dispatchEvent(new KeyboardEvent("keydown",{key:"End",bubbles:true}));
              // In a background Extension Host, Chromium moves activeElement
              // without delivering focusin until the window regains focus.
              if(!document.hasFocus()) document.activeElement.dispatchEvent(new FocusEvent("focusin",{bubbles:true}));
              return;
            }
            const tab=Array.from(document.querySelectorAll('[role="tab"]')).find(el=>el.textContent==="Stages");
            if(tab && tab.getAttribute("aria-selected")!=="true" && !tab.disabled) {
              tab.dispatchEvent(new MouseEvent("mousedown",{bubbles:true,button:0}));
            }
          },50);
        });
      </script>`;
      panel.webview.html = createTypedPanelRenderer("build")
        .renderPanelHtml(
          {},
          {
            ...resolveWebviewAssets(panel.webview, extension.extensionUri, "jobHistory"),
            cspSource: panel.webview.cspSource,
            nonce
          }
        )
        .replace("</body>", `${driver}</body>`);
      controller.setContext(environment, jobUrl);
      await ready;
      assert.equal(workflowRequests, 0);
      await panel.webview.postMessage({ type: "exerciseStages" });
      const [, openedUrl, expected, node] = await navigation;
      assert.equal(openedUrl, builds[0].url);
      assert.deepEqual(expected, {
        buildNumber: 43,
        queueId: 143,
        requireQueueId: true,
        timestamp: builds[0].timestamp,
        completion: { result: "FAILURE" }
      });
      assert.deepEqual(node, { kind: "stage", nodeId: "48", name: "Compile" });
      assert.equal(workflowRequests, builds.length * 2);
      if (process.env.JENKINS_HISTORY_MANUAL_SMOKE && !process.env.JENKINS_HISTORY_LIVE)
        await new Promise((resolve) => setTimeout(resolve, 120_000));
    } finally {
      clearTimeout(timeout);
      controller.dispose();
      history.dispose();
      changes.dispose();
      panel.dispose();
    }
  });
});
