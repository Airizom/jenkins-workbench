import * as assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import * as vscode from "vscode";

function sourceFixture() {
  const repositories = ["api", "client"].map((name) => ({
    repository: `github.com/demo/${name}`,
    id: randomUUID(),
    baseline: "a".repeat(40),
    target: "b".repeat(40),
    local: true
  }));
  const empty = { repositories: [], notices: [], commits: [], files: [] };
  const error = { ...empty, generation: 1, status: "error", summaryLabel: "Git read failed" };
  const choose = {
    ...empty,
    generation: 2,
    status: "available",
    summaryLabel: "Choose a repository",
    repositories
  };
  const result = {
    ...choose,
    generation: 3,
    summaryLabel: "2 commits and 2 changed files",
    selectedId: repositories[1].id,
    commitCount: 2,
    fileCount: 2,
    commits: ["Mina", "Jack"].map((author, i) => ({
      id: randomUUID(),
      author,
      timestamp: 1700000000000,
      sha: (i ? "b" : "c").repeat(40),
      message: i ? "Update client" : "Add pagination\n\nRetain search terms across pages",
      web: true
    })),
    files: [
      {
        id: randomUUID(),
        status: "renamed",
        path: "src/client.ts",
        oldPath: "src/legacy.ts",
        additions: 4,
        deletions: 2
      },
      { id: randomUUID(), status: "added", path: "img/icon.png", binary: true }
    ]
  };
  return { error, choose, result };
}

// Drive only the compiled panel, crossing the real message bridge for every host action.
function probe(nonce: string) {
  return `<script nonce="${nonce}">
    const api = acquireVsCodeApi();
    window.acquireVsCodeApi = () => api;
    window.addEventListener('load', async () => {
      const wait = async (check, name) => {
        const until = performance.now() + 5000;
        while (!check()) {
          if (performance.now() > until) throw new Error('Timed out waiting for ' + name);
          await new Promise(done => setTimeout(done, 20));
        }
      };
      const source = () => document.getElementById('compare-section-source');
      const control = name => source().querySelector('[aria-label="' + name + '"]');
      const button = text => [...source().querySelectorAll('button')].find(b => b.textContent.trim() === text);
      const search = (name, text) => {
        const field = control(name);
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, text);
        field.dispatchEvent(new Event('input', { bubbles: true }));
      };
      try {
        document.body.classList.add("vscode-reduce-motion");
        await wait(() => source() && button('Retry source changes'), 'independent retry');
        const jump = [...document.querySelectorAll('nav button')].find(b => b.textContent.includes('Source Changes'));
        jump.click();
        if (document.hasFocus() && document.activeElement !== source().querySelector('h3 button')) {
          throw new Error('Section navigation lost focus');
        }
        if (document.querySelector('[aria-label="Swap sides"]').disabled ||
            document.querySelector('[aria-label="Refresh comparison"]').disabled) {
          throw new Error('Git error blocked comparison actions');
        }
        if (!document.getElementById('compare-section-changesets').textContent.includes('Recorded by Jenkins')) {
          throw new Error('Missing Jenkins changelog');
        }
        button('Retry source changes').click();
        const repo = 'Compare github.com/demo/client';
        await wait(() => control(repo), 'repository choices');
        control(repo).click();
        await wait(() => control('Search commits'), 'commits');
        search('Search commits', 'Mina');
        await wait(() => !source().textContent.includes('Update client'), 'author filter');
        control('Details for commit cccccccccccc').click();
        await wait(() => source().textContent.includes('Retain search terms'), 'commit details');
        control('Copy SHA cccccccccccc').click();
        const files = [...source().querySelectorAll('[role="tab"]')].find(t => t.textContent.includes('Changed Files'));
        files.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        const client = () => control('Open diff for src/client.ts');
        const image = () => control('Open diff for img/icon.png');
        await wait(() => client() && image(), 'changed files');
        search('Search changed files', 'legacy');
        await wait(() => client() && !image(), 'old path filter');
        search('Search changed files', '');
        await wait(image, 'cleared search');
        const status = control('File status');
        status.value = 'renamed';
        status.dispatchEvent(new Event('change', { bubbles: true }));
        await wait(() => client() && !image(), 'status filter');
        button('Tree').click();
        await wait(() => control('Toggle folder src'), 'folder tree');
        const folder = control('Toggle folder src');
        if (folder.getAttribute('aria-expanded') === 'true') {
          folder.click();
          await wait(() => !client(), 'collapsed folder');
        }
        folder.click();
        await wait(client, 'expanded folder');
        source().style.width = '360px';
        const colors = new Set();
        for (const [theme, color] of [['light', '#102030'], ['dark', '#cccccc'], ['high-contrast', '#ffffff']]) {
          document.body.classList.remove('vscode-light', 'vscode-dark', 'vscode-high-contrast', 'vscode-high-contrast-light');
          document.body.classList.add('vscode-' + theme);
          document.documentElement.style.setProperty('--vscode-editor-foreground', color);
          document.documentElement.style.setProperty('--vscode-editor-background', theme === 'light' ? '#ffffff' : '#000000');
          // Allow the shared contrast adjustment observer to update panel colors.
          await Promise.resolve();
          colors.add(getComputedStyle(source().querySelector('h3')).color);
          if (source().scrollWidth > source().clientWidth + 1) throw new Error('Source Changes overflow in ' + theme);
        }
        if (colors.size !== 3) throw new Error('Source Changes did not follow the theme');
        control('Copy path for src/client.ts').click();
        client().click();
        await wait(() => api.getState()?.compareUi?.sourceView === 'files' &&
          api.getState()?.compareUi?.sourceLayout === 'tree', 'saved view and layout');
        if (/client.ts|pagination|Mina|github.com/.test(JSON.stringify(api.getState()))) {
          throw new Error('Source data leaked into persisted state');
        }
        api.postMessage({ type: 'probeComplete' });
      } catch (error) {
        api.postMessage({ type: 'probeComplete', error: String(error) });
      }
    });
  </script>`;
}

describe("Build Compare webview", () => {
  it("retries Git independently, selects a repository and sends scoped commit and file actions", async function () {
    this.timeout(40_000);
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
    const { renderBuildCompareHtml } = await load("buildCompare/BuildCompareRenderer.js");
    const { loadBuildCompareViewModel } = await load("buildCompare/BuildCompareViewModel.js");
    const panelState = {
      scope: "workspace",
      environmentId: "smoke",
      baselineBuildUrl: "https://jenkins.example/job/app/1/",
      targetBuildUrl: "https://jenkins.example/job/app/3/"
    };
    const model = await loadBuildCompareViewModel(
      {
        status: {
          getBuildDetails: async (_environment: unknown, url: string) => ({
            url,
            number: url === panelState.baselineBuildUrl ? 1 : 3,
            building: false,
            result: "SUCCESS",
            changeSet: { items: [{ msg: "Recorded by Jenkins" }] }
          }),
          getWorkflowRun: async () => undefined
        },
        tests: { getTestReport: async () => undefined }
      },
      {
        ...panelState,
        environment: { ...panelState, url: "https://jenkins.example/" },
        compareOptions: {
          parameterRedaction: { allowList: [], denyList: [], maskPatterns: [], maskValue: "***" }
        }
      }
    );

    const panel = vscode.window.createWebviewPanel(
      "jenkinsWorkbench.buildCompareSmoke",
      "Build Compare source navigation",
      vscode.ViewColumn.Active,
      { enableScripts: true, localResourceRoots: [getWebviewAssetsRoot(extension.extensionUri)] }
    );
    const nonce = createNonce();
    const { webview } = panel;
    const { error, choose, result } = sourceFixture();
    const revision = 7;
    const update = (source: unknown, version = revision) =>
      webview.postMessage({ type: "updateSourceChanges", revision: version, source });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const received: unknown[] = [];
      const done = new Promise<void>((resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error("Build Compare did not finish navigation")),
          35_000
        );
        webview.onDidReceiveMessage((message) => {
          if (message?.type === "buildCompareReady") void update(error);
          if (message?.type === "sourceAction") {
            received.push(message);
            if (message.request.kind === "retry") void update(choose);
            if (message.request.kind === "select") {
              void update(result);
              // Both an old generation and another comparison must be ignored.
              void update(error);
              void update({ ...error, generation: 4 }, revision - 1);
            }
          }
          if (message?.type === "probeComplete") {
            if (message.error) reject(new Error(message.error));
            else resolve();
          }
        });
      });
      const html = renderBuildCompareHtml(
        { ...model, revision },
        {
          ...resolveWebviewAssets(webview, extension.extensionUri, "buildCompare"),
          cspSource: webview.cspSource,
          panelState,
          nonce
        }
      );
      webview.html = html.replace("<body>", `<body>${probe(nonce)}`);
      await done;
      const action = (generation: number, request: unknown) => ({
        type: "sourceAction",
        revision,
        generation,
        request
      });
      const repositoryId = result.selectedId;
      assert.deepEqual(received, [
        action(1, { kind: "retry" }),
        action(2, { kind: "select", repositoryId }),
        action(3, { kind: "copySha", repositoryId, targetId: result.commits[0].id }),
        action(3, { kind: "copyPath", repositoryId, targetId: result.files[0].id }),
        action(3, { kind: "diff", repositoryId, targetId: result.files[0].id })
      ]);
    } finally {
      clearTimeout(timer);
      panel.dispose();
    }
  });
});
