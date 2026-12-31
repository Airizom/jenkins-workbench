import * as assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as vscode from "vscode";

function memento() {
  const values = new Map<string, unknown>();
  return {
    get: (key: string, fallback?: unknown) => values.get(key) ?? fallback,
    update: async (key: string, value: unknown) => {
      values.set(key, value);
    },
    keys: () => [...values.keys()],
    setKeysForSync: () => {}
  };
}
async function until(check: () => Promise<boolean> | boolean, message: string, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert.fail(message);
}

describe("local Jenkins history", () => {
  (process.env.JENKINS_HISTORY_LIVE ? it : it.skip)(
    "validates real reports, baseline timing and all five panels",
    async function () {
      this.timeout(process.env.JENKINS_HISTORY_MANUAL_SMOKE ? 360_000 : 60_000);
      const extension = vscode.extensions.getExtension("airizom.jenkins-workbench");
      assert.ok(extension);
      const load = (relative: string) =>
        // The shipped extension is one esbuild bundle; tests load the per-module tsc
        // build of the host sources from out-test/host instead.
        import(vscode.Uri.joinPath(extension.extensionUri, "out-test", "host", relative).fsPath);
      const [
        { createExtensionContainer },
        { registerExtensionProviders },
        config,
        analysis,
        { NodeDetailsPanel },
        { NodeCapacityPanel }
      ] = await Promise.all([
        load("extension/container/ExtensionContainer.js"),
        load("extension/ExtensionServices.js"),
        load("extension/ExtensionConfig.js"),
        load("history/HistoryAnalysis.js"),
        load("panels/NodeDetailsPanel.js"),
        load("panels/NodeCapacityPanel.js")
      ]);
      const secrets = new Map<string, string>();
      const subscriptions: vscode.Disposable[] = [];
      const context = {
        extensionUri: extension.extensionUri,
        subscriptions,
        workspaceState: memento(),
        globalState: memento(),
        extensionMode: vscode.ExtensionMode.Test,
        secrets: {
          get: async (key: string) => secrets.get(key),
          store: async (key: string, value: string) => {
            secrets.set(key, value);
          },
          delete: async (key: string) => {
            secrets.delete(key);
          }
        }
      };
      const settings = config.getExtensionConfiguration();
      const container = createExtensionContainer((registry: unknown) =>
        registerExtensionProviders(registry, context, {
          extensionUri: extension.extensionUri,
          cacheTtlMs: 1000,
          maxCacheEntries: 200,
          requestTimeoutMs: 15000,
          statusRefreshIntervalSeconds: 10,
          watchErrorThreshold: 3,
          queuePollIntervalSeconds: 10,
          buildTooltipOptions: config.getBuildTooltipOptions(settings),
          buildListFetchOptions: config.getBuildListFetchOptions(settings),
          treeViewCurationOptions: config.getTreeViewCurationOptions(settings),
          activityOptions: config.getTreeActivityOptions(settings),
          artifactActionOptionsProvider: () => ({ downloadRoot: "artifacts" }),
          artifactPreviewOptionsProvider: () => ({ maxBytes: 1_000_000 }),
          artifactPreviewCacheOptions: { maxEntries: 20, maxTotalBytes: 1_000_000, ttlMs: 60_000 },
          buildCompareOptionsProvider: () => config.getBuildCompareOptions(settings),
          currentBranchPullRequestJobNamePatterns:
            config.getCurrentBranchPullRequestJobNamePatterns(settings),
          jenkinsfileIntelligenceConfig: config.getJenkinsfileIntelligenceConfig(settings),
          jenkinsfileValidationConfig: config.getJenkinsfileValidationConfig(settings)
        })
      );
      const url = process.env.JENKINS_HISTORY_URL ?? "http://127.0.0.1:8080/";
      assert.ok(
        ["127.0.0.1", "localhost"].includes(new URL(url).hostname),
        "Live fixture tests must use a local Jenkins instance"
      );
      const environment = { environmentId: "history-live-test", scope: "workspace", url };
      const store = container.get("environmentStore");
      await store.addEnvironment("workspace", { id: environment.environmentId, url });
      await store.setAuthConfig("workspace", environment.environmentId, {
        type: "basic",
        username: process.env.JENKINS_HISTORY_USER ?? "admin",
        token: process.env.JENKINS_HISTORY_TOKEN ?? "11decafbaddecafbaddecafbaddecafbad"
      });
      const data = container.get("dataService");
      const clientProvider = container.get("clientProvider");
      const allowInsecureTls = process.env.JENKINS_HISTORY_ALLOW_INSECURE_TLS === "1";
      const history = container.get("historyService");
      const baseline = container.get("historyBaselineResolver");
      const jobUrl = new URL("job/Workbench%20History%20Validation/job/feature/", url).href;
      const request = { environment, jobUrl, count: 20, active: () => true };
      try {
        if (allowInsecureTls) {
          assert.equal(new URL(url).protocol, "https:", "The TLS fixture must use HTTPS");
          const secureClient = await clientProvider.getClient(environment);
          await assert.rejects(
            () => secureClient.getRootJobs(),
            (error: unknown) => {
              assert.match(String(error), /self[- ]signed certificate/i);
              return true;
            },
            "A self-signed Jenkins certificate must fail before explicit opt-in"
          );
          await store.updateEnvironment("workspace", environment.environmentId, {
            allowInsecureTls: true
          });
        }
        const watches = container.get("watchStore");
        const tree = container.get("treeDataProvider");
        const watch = {
          environmentId: environment.environmentId,
          jobUrl,
          jobKind: "pipeline",
          jobName: "feature",
          notifications: { mutedUntil: "indefinite" }
        };
        await watches.addWatch(environment.scope, watch);
        try {
          const instance = (await tree.getChildren()).find(
            (row: { environmentId?: string }) => row.environmentId === environment.environmentId
          );
          assert.ok(instance);
          const folder = (await tree.getChildren(instance)).find(
            (row: vscode.TreeItem) => row.contextValue === "watchedRoot"
          );
          assert.ok(folder);
          await until(
            async () =>
              (await tree.getChildren(folder)).some(
                (row: vscode.TreeItem) =>
                  row.contextValue?.includes("watched") && /muted/i.test(String(row.description))
              ),
            "Muted watched job did not load"
          );
          const [row] = await tree.getChildren(folder);
          await until(
            async () =>
              (await tree.getChildren(row)).some(
                (item: { buildNumber?: number }) => typeof item.buildNumber === "number"
              ),
            "Watched history did not expand"
          );
        } finally {
          await watches.removeWatch(environment.scope, environment.environmentId, jobUrl);
        }
        const { searchCommits } = await load("commitSearch/CommitSearch.js");
        const search = await searchCommits(
          {
            environment,
            scope: { kind: "job", url: jobUrl },
            sha: "0".repeat(40),
            limits: { maxJobs: 1, maxBuildsPerJob: 3, maxRequests: 1, timeoutSeconds: 10 },
            signal: new AbortController().signal
          },
          { data, history }
        );
        assert.equal(search.requests, 1);
        assert.equal(search.builds, 3, search.issues.join(", "));
        assert.equal(search.matches.length, 0);
        const anchorNumber = process.env.JENKINS_HISTORY_ANCHOR_BUILD;
        if (anchorNumber !== undefined) {
          assert.ok(
            Number.isSafeInteger(Number(anchorNumber)) && Number(anchorNumber) > 0,
            "JENKINS_HISTORY_ANCHOR_BUILD must be a positive build number"
          );
        }
        const anchor =
          anchorNumber === undefined
            ? undefined
            : await data.getBuildDetails(environment, `${jobUrl}${Number(anchorNumber)}/`);
        const result = await history.load({ ...request, anchor });
        assert.ok(result.builds.length >= 3, "Run dev/jenkins/history-validation.groovy first");
        const target = result.builds[0];
        // Reconcile a previously running follow using a real terminal Run API response.
        const follows = container.get("followStore");
        const tracker = container.get("buildCompletionTracker");
        if (config.getPersistFollowedBuilds()) {
          const run = target.build;
          const completions: number[] = [];
          subscriptions.push(
            tracker.onDidNotifyCompletion((notice: { buildNumber: number }) =>
              completions.push(notice.buildNumber)
            )
          );
          assert.ok(
            await follows.replace([], {
              id: "offline",
              environment,
              buildNumber: run.number,
              buildUrl: `${jobUrl}${run.number}/`,
              queueId: run.queueId,
              timestamp: run.timestamp
            })
          );
          await tracker.restore();
          await until(
            () => completions.length > 0 && follows.list().length === 0,
            "Persisted completion was not reconciled"
          );
          await tracker.restore();
          assert.deepEqual(completions, [run.number]);
        }
        const tests = analysis.analyzeTests(result.builds);
        const intermittent = tests.find((test: { name: string }) => test.name === "intermittent");
        assert.equal(intermittent?.intermittent, true);
        const fresh = target.report.cases.find(
          (test: { name: string }) => test.name === "newFailure"
        );
        const persistent = target.report.cases.find(
          (test: { name: string }) => test.name === "persistent"
        );
        assert.equal(analysis.failureEvidence(fresh, target.build.number).kind, "new");
        assert.equal(analysis.failureEvidence(persistent, target.build.number).kind, "continuing");
        const base = await baseline.resolve(request, target.build);
        assert.equal(base.label, "main");
        assert.equal(base.status, "available");
        assert.ok(base.build.timestamp + base.build.duration <= target.build.timestamp);
        assert.equal(
          base.report.cases.find((test: { name: string }) => test.name === "persistent")?.outcome,
          "failed"
        );
        const historical = await history.load({ ...request, anchor: result.builds[1].build });
        assert.ok(
          historical.builds.every(
            (item: { build: { number: number } }) =>
              item.build.number <= result.builds[1].build.number
          )
        );
        const withoutTests = await history.load({
          ...request,
          jobUrl: new URL("job/Workbench%20-%20Failure/", url).href
        });
        assert.ok(withoutTests.builds.length > 0);
        assert.equal(withoutTests.builds[0].report.status, "unavailable");
        const capJobUrl = new URL("job/Workbench%20History%20Lookup%20Cap/", url).href;
        const oldBuild = await data.getBuildDetails(environment, `${capJobUrl}1/`);
        const capped = await history.load({ ...request, jobUrl: capJobUrl, anchor: oldBuild });
        assert.equal(capped.truncated, true);
        assert.equal(capped.builds.length, 1);
        assert.equal(capped.builds[0].build.number, 1);
        const compact = await data.getTestReport(environment, target.build.url, {
          projection: "history"
        });
        assert.equal(compact.suites[0].cases[0].errorDetails, undefined);
        assert.ok(compact.suites[0].name);
        const artifact = await data.getArtifact(environment, target.build.url, "artifact.txt");
        assert.ok(Buffer.from(artifact.data).toString().includes("History validation artifact"));
        const previews = container.get("artifactPreviewProvider");
        const previewUri = previews.registerArtifact(artifact.data, "artifact.txt");
        assert.equal(
          Buffer.from(previews.readFile(previewUri)).toString(),
          Buffer.from(artifact.data).toString()
        );
        const downloadWorkspace = await mkdtemp(join(tmpdir(), "jenkins-history-download-"));
        try {
          const saved = await container.get("artifactStorageService").downloadArtifact({
            environment,
            buildUrl: target.build.url,
            buildNumber: target.build.number,
            relativePath: "artifact.txt",
            workspaceRoot: downloadWorkspace,
            downloadRoot: "artifacts"
          });
          assert.equal(
            await readFile(saved.targetPath, "utf8"),
            Buffer.from(artifact.data).toString()
          );
        } finally {
          await rm(downloadWorkspace, { recursive: true, force: true });
        }
        const queues = await data.getQueueItems(environment);
        assert.ok(Array.isArray(queues));
        const roots = await data.getJobCollection(environment, { scope: { kind: "root" } });
        assert.ok(roots.length > 0);
        data.clearCache();
        assert.ok(
          (await data.getJobCollection(environment, { scope: { kind: "root" } })).length > 0
        );
        await NodeCapacityPanel.show({
          dataService: data,
          environment,
          extensionUri: extension.extensionUri
        });
        const nodes = await data.getNodes(environment);
        assert.ok(nodes.length > 0);
        const { resolveNodeUrl } = await load("jenkins/urls.js");
        const nodeUrl = resolveNodeUrl(url, nodes[0]);
        assert.ok(nodeUrl);
        await NodeDetailsPanel.show({
          dataService: data,
          environment,
          nodeUrl,
          extensionUri: extension.extensionUri
        });
        await container.get("buildComparePanelLauncher").show({
          environment,
          baselineBuildUrl: result.builds[1].build.url,
          targetBuildUrl: target.build.url
        });
        await container
          .get("buildDetailsPanelLauncher")
          .show({ environment, buildUrl: target.build.url });
        await container.get("jobHistoryPanelLauncher").show(environment, jobUrl);
        const provider = container.get("treeDataProvider");
        assert.ok((await provider.getChildren()).length > 0);
        provider.refresh();
        assert.ok((await provider.getChildren()).length > 0);
        if (process.env.JENKINS_HISTORY_LIVE_COMPLETION) {
          const watches = container.get("watchStore");
          await watches.addWatch("workspace", {
            environmentId: environment.environmentId,
            jobUrl,
            jobName: "History validation",
            jobKind: "pipeline"
          });
          const poller = container.get("poller");
          await poller.poll();
          const trigger = await data.triggerBuildWithParameters(
            environment,
            jobUrl,
            new URLSearchParams({ DELAY_SECONDS: "12" })
          );
          assert.ok(trigger.queueLocation);
          let running: { number: number; url: string; building: boolean } | undefined;
          await until(async () => {
            const builds = await data.getBuildsForJob(environment, jobUrl, 1, {
              bypassCache: true
            });
            running = builds[0];
            return Boolean(running && running.number > target.build.number && running.building);
          }, "Validation build did not start");
          assert.ok(running);
          await container
            .get("buildDetailsPanelLauncher")
            .show({ environment, buildUrl: running.url });
          await data.triggerBuildWithParameters(
            environment,
            jobUrl,
            new URLSearchParams({ DELAY_SECONDS: "0" })
          );
          await until(
            async () =>
              (await data.getQueueItems(environment)).some(
                (item: { taskUrl?: string }) => item.taskUrl === jobUrl
              ),
            "Second validation build was not visible in the queue"
          );
          const { BuildDetailsPanel } = await load("panels/BuildDetailsPanel.js");
          await until(
            () => {
              const panel = BuildDetailsPanel.currentPanel;
              return (
                panel?.controller.getCurrentDetails()?.building === false &&
                panel.historyController?.model.builds[0]?.build.number === running?.number &&
                panel.historyController?.model.status !== "loading"
              );
            },
            "Visible completion did not load failure history",
            45_000
          );
          await poller.poll();
          const watched = await watches.listWatchedJobs();
          assert.ok(watched[0].lastCompletedBuildNumber >= running.number);
          poller.dispose();
        }
        if (process.env.JENKINS_HISTORY_MANUAL_SMOKE)
          await new Promise((resolve) => setTimeout(resolve, 300_000));
        if (allowInsecureTls) {
          await store.updateEnvironment("workspace", environment.environmentId, {
            allowInsecureTls: false
          });
          const restoredClient = await clientProvider.getClient(environment);
          await assert.rejects(
            () => restoredClient.getRootJobs(),
            (error: unknown) => {
              assert.match(String(error), /self[- ]signed certificate/i);
              return true;
            },
            "Certificate verification must resume after the exception is revoked"
          );
        }
      } finally {
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
        for (const disposable of subscriptions.reverse()) disposable.dispose();
      }
    }
  );
});
