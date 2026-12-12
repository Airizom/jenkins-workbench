import * as vscode from "vscode";
import { formatError } from "../../formatters/ErrorFormatters";
import { analyzeTests, failureEvidence, type HistoryBuild } from "../../history/HistoryAnalysis";
import type { HistoryBaselineResolver } from "../../history/HistoryBaseline";
import type { HistoryRequest, HistoryService } from "../../history/HistoryService";
import type { JenkinsDataService } from "../../jenkins/JenkinsDataService";
import type { JenkinsEnvironmentRef } from "../../jenkins/JenkinsEnvironmentRef";
import { reportedBuildDetailsUrl } from "../../jenkins/ReportedBuildUrl";
import type { JenkinsBuild } from "../../jenkins/types";
import {
  comparisonJobIdentity,
  normalizeJenkinsUrlForComparison,
  resolveBuildMutationTarget
} from "../../jenkins/urls";
import {
  type BuildRunExpectation,
  selectedBuildRun
} from "../../shared/build/BuildCompletionEvidence";
import type { JenkinsEnvironmentStore } from "../../storage/JenkinsEnvironmentStore";
import { openJenkinsWorkbenchUrl } from "../../ui/OpenExternalUrl";
import { resolveEnvironmentRef } from "../shared/webview/WebviewPanelState";
import { chooseHistoryBaseline } from "./HistoryBaselinePicker";
import {
  emptyHistory,
  type HistorySelectionUpdate,
  type HistoryUiState,
  type HistoryViewModel,
  isHistoryAction,
  isHistoryWindowSize
} from "./shared/HistoryContracts";

export interface HistoryDependencies {
  environments: JenkinsEnvironmentStore;
  history: HistoryService;
  baseline: HistoryBaselineResolver;
  data: JenkinsDataService;
  openBuild: (
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    expectedRun?: BuildRunExpectation
  ) => Promise<void>;
  compare: (
    environment: JenkinsEnvironmentRef,
    baselineBuildUrl: string,
    targetBuildUrl: string,
    expectedRuns: Map<string, BuildRunExpectation>,
    historyJobUrl?: string
  ) => Promise<void>;
  openJob: (environment: JenkinsEnvironmentRef, jobUrl: string) => Promise<void>;
}

/** Shared visible-panel coordinator; webview actions resolve only server-held builds. */
export class HistoryController {
  private generation = 0;
  private pendingEnvironmentRebind?: symbol;
  private disposed = false;
  private automatic = true;
  private context?: { environment: JenkinsEnvironmentRef; jobUrl: string; anchor?: JenkinsBuild };
  private model = emptyHistory();
  private observations: HistoryBuild[] = [];
  private readonly subscriptions: vscode.Disposable[] = [];
  constructor(
    private readonly panel: vscode.WebviewPanel,
    private readonly dependencies: HistoryDependencies
  ) {
    let wasVisible = panel.visible;
    this.subscriptions.push(
      dependencies.environments.onDidChange(() => {
        void this.rebindEnvironment();
      }),
      panel.webview.onDidReceiveMessage((message) => {
        void this.handle(message).catch((error) => {
          if (!this.disposed)
            void vscode.window.showErrorMessage(`History action failed: ${formatError(error)}`);
        });
      }),
      panel.onDidChangeViewState(() => {
        if (wasVisible === panel.visible) return;
        wasVisible = panel.visible;
        this.generation++;
        if (!panel.visible) this.pauseWhileHidden();
        // Work that hiding interrupted resumes on its own, so "paused" never sticks.
        else if (this.context && (this.automatic || this.model.pausedReason === "hidden"))
          void this.load();
      })
    );
  }
  /** Hiding cancels in-flight work; say so instead of leaving a stale "loading" state. */
  private pauseWhileHidden(): void {
    if (this.model.status !== "loading") return;
    this.model = {
      ...this.model,
      status: "paused",
      pausedReason: "hidden",
      revision: this.generation
    };
    this.post();
  }
  private async rebindEnvironment(): Promise<void> {
    const context = this.context;
    if (!context) return;
    this.generation++;
    // Visibility cancels history work, but must not discard an environment update.
    const token = Symbol();
    this.pendingEnvironmentRebind = token;
    let environment: JenkinsEnvironmentRef | undefined;
    try {
      environment = await resolveEnvironmentRef(
        this.dependencies.environments,
        context.environment
      );
    } catch {
      // A failed lookup keeps the current binding instead of blocking loads indefinitely.
      if (this.disposed || token !== this.pendingEnvironmentRebind) return;
      this.pendingEnvironmentRebind = undefined;
      if (this.automatic) void this.load();
      return;
    }
    if (this.disposed || token !== this.pendingEnvironmentRebind) return;
    if (!environment) {
      this.clear();
      return;
    }
    this.setContext(environment, context.jobUrl, context.anchor, this.automatic);
  }
  dispose(): void {
    this.disposed = true;
    this.generation++;
    for (const item of this.subscriptions) item.dispose();
  }
  restore(state: HistoryUiState): void {
    this.model.count = state.count;
    this.model.selectedBuild = state.selectedBuild;
  }
  setContext(
    environment: JenkinsEnvironmentRef,
    jobUrl: string,
    anchor?: JenkinsBuild,
    automatic = true
  ): void {
    this.generation++;
    this.pendingEnvironmentRebind = undefined;
    this.context = { environment, jobUrl, anchor };
    this.observations = [];
    this.automatic = automatic;
    this.model = {
      ...emptyHistory(),
      jobUrl,
      environmentUrl: environment.url,
      revision: this.generation,
      count: this.model.count,
      selectedBuild: this.model.selectedBuild,
      ...(anchor?.building ? { status: "paused" as const, pausedReason: "building" as const } : {})
    };
    this.post();
    if (automatic && this.panel.visible && !anchor?.building) void this.load();
  }
  clear(): void {
    this.pendingEnvironmentRebind = undefined;
    this.observations = [];
    this.generation++;
    this.context = undefined;
    this.model = { ...emptyHistory(), revision: this.generation };
    this.post();
  }
  private post(): void {
    if (!this.disposed) void this.panel.webview.postMessage(this.model);
  }
  private request(refresh: boolean): HistoryRequest | undefined {
    if (!this.context) return undefined;
    const generation = this.generation;
    return this.dependencies.history.guard({
      ...this.context,
      count: this.model.count,
      refresh,
      active: () => !this.disposed && this.panel.visible && generation === this.generation
    });
  }
  async load(refresh = false): Promise<void> {
    if (
      !this.context ||
      this.pendingEnvironmentRebind ||
      !this.panel.visible ||
      this.context.anchor?.building
    )
      return;
    this.automatic = true;
    this.generation++;
    const request = this.request(refresh);
    if (!request) return;
    this.model = {
      ...this.model,
      status: "loading",
      pausedReason: undefined,
      revision: this.generation,
      message: undefined,
      baseline: undefined
    };
    this.post();
    try {
      const result = await this.dependencies.history.load(request);
      if (!request.active()) return;
      this.observations = result.builds;
      const tests = analyzeTests(result.builds);
      const testsTruncated =
        result.builds.some((item) => item.report.truncated) ||
        new Set(result.builds.flatMap((item) => item.report.cases.map((test) => test.key))).size >
          tests.length;
      this.model = {
        ...this.model,
        builds: result.builds.map(({ build, report }) => ({
          build: {
            number: build.number,
            url: build.url,
            result: build.result,
            building: build.building,
            timestamp: build.timestamp,
            duration: build.duration
          },
          report: { status: report.status, message: report.message, truncated: report.truncated }
        })),
        truncated: result.truncated,
        testsTruncated,
        status: result.builds.length
          ? result.truncated ||
            testsTruncated ||
            result.builds.some((build) => build.report.status !== "available")
            ? "partial"
            : "available"
          : "unavailable",
        tests,
        selectedBuild: result.builds.some((item) => item.build.number === this.model.selectedBuild)
          ? this.model.selectedBuild
          : result.builds[0]?.build.number
      };
      if (this.model.selectedBuild === undefined) this.post();
      else await this.select(request, true);
    } catch (error) {
      if (request.active()) {
        this.model = { ...this.model, status: "error", message: formatError(error) };
        this.post();
      }
    }
  }
  private postSelection(): void {
    const { jobUrl, revision, selectedBuild, evidence, baseline, baselineOutcomes } = this.model;
    const message: HistorySelectionUpdate = {
      type: "historySelection",
      jobUrl,
      revision,
      selectedBuild,
      evidence,
      baseline,
      baselineOutcomes
    };
    if (!this.disposed) void this.panel.webview.postMessage(message);
  }
  private async select(request: HistoryRequest, full = false): Promise<void> {
    const index = this.model.builds.findIndex(
      (item) => item.build.number === this.model.selectedBuild
    );
    const selected = this.observations[index];
    if (!selected) return;
    const previous = this.observations[index + 1]?.report;
    const previousOutcomes = new Map(
      previous?.status === "available" ? previous.cases.map((test) => [test.key, test.outcome]) : []
    );
    const displayedKeys = new Set(this.model.tests.map((test) => test.key));
    const evidence: HistoryViewModel["evidence"] = {};
    for (const test of selected.report.cases) {
      if (test.outcome !== "failed" || !displayedKeys.has(test.key)) continue;
      const value = failureEvidence(test, selected.build.number, previousOutcomes.get(test.key));
      if (value) evidence[test.key] = value;
    }
    this.model = { ...this.model, evidence, baseline: undefined, baselineOutcomes: undefined };
    if (full) this.post();
    else this.postSelection();
    const baseline = await this.dependencies.baseline.resolve(request, selected.build);
    if (!request.active()) return;
    const { report, ...baselineSummary } = baseline;
    this.model = {
      ...this.model,
      baseline: baselineSummary,
      baselineOutcomes:
        report?.status === "available"
          ? Object.fromEntries(
              report.cases
                .filter((test) => displayedKeys.has(test.key))
                .map((test) => [test.key, test.outcome])
            )
          : undefined
    };
    this.postSelection();
  }
  private async handle(message: unknown): Promise<void> {
    if (!isHistoryAction(message)) return;
    if (message.action === "ready") {
      this.post();
      return;
    }
    if (message.revision !== this.model.revision || !this.context || !this.panel.visible) return;
    if (this.model.status === "loading" && message.action === "selectBuild") return;
    const { environment, jobUrl } = this.context;
    if (message.action === "refresh") {
      this.automatic = true;
      await this.load(true);
      return;
    }
    if (message.action === "window" && isHistoryWindowSize(message.value)) {
      this.model.count = message.value;
      await this.load();
      return;
    }
    if (message.action === "openJob") {
      await this.dependencies.openJob(environment, jobUrl);
      return;
    }
    if (message.action === "openJobInJenkins") {
      await openJenkinsWorkbenchUrl(jobUrl, "Job History");
      return;
    }
    if (message.action === "baseline" || message.action === "resetBaseline") {
      const request = this.request(false);
      if (
        request &&
        (await chooseHistoryBaseline(
          this.panel,
          this.dependencies,
          request,
          message.action === "resetBaseline"
        ))
      )
        await this.load(true);
      return;
    }
    const build = this.observations.find((item) => item.build.number === message.value)?.build;
    if (!build) return;
    if (message.action === "selectBuild") {
      this.generation++;
      this.model = { ...this.model, revision: this.generation, selectedBuild: build.number };
      const request = this.request(false);
      if (request) await this.select(request);
    } else if (message.action === "openBuild") {
      const target = reportedBuildDetailsUrl(environment.url, build.url, build.number);
      if (target) await this.dependencies.openBuild(environment, target, selectedBuildRun(build));
    } else if (message.action === "compare") {
      const selected = this.observations.find(
        (item) => item.build.number === this.model.selectedBuild
      )?.build;
      const verifiedRun = (run: JenkinsBuild, owner: string) => {
        const route = resolveBuildMutationTarget(environment.url, run.url, run.number);
        const job = comparisonJobIdentity(environment.url, owner);
        if (route) {
          const parent = new URL("../", route.identity).href;
          if (job === parent) return { ...route, job };
          // Some plugins provide no classic route. Require the exact trusted
          // Job History parent and its literal numbered endpoint on this server.
          const literal = normalizeJenkinsUrlForComparison(owner, environment.url);
          if (
            !job &&
            literal === parent &&
            route.url === route.identity &&
            route.url === normalizeJenkinsUrlForComparison(run.url, environment.url)
          )
            return { ...route, job: literal };
        }
        throw new Error(
          "Jenkins could not verify the build belongs to the selected Job History job."
        );
      };
      const compare = (older: JenkinsBuild, newer: JenkinsBuild, baselineJob?: string) => {
        const first = verifiedRun(older, baselineJob ?? jobUrl);
        const second = verifiedRun(newer, jobUrl);
        if (first.identity === second.identity) throw new Error("Select two distinct builds.");
        const sameJob = first.job === second.job;
        const reverse = sameJob && older.number > newer.number;
        return this.dependencies.compare(
          environment,
          reverse ? second.url : first.url,
          reverse ? first.url : second.url,
          new Map([
            [first.url, selectedBuildRun(older)],
            [second.url, selectedBuildRun(newer)]
          ]),
          sameJob ? undefined : jobUrl
        );
      };
      // Within one job the older build is always the baseline, whichever row was clicked.
      if (selected && selected.url !== build.url) {
        const [older, newer] =
          build.number < selected.number ? [build, selected] : [selected, build];
        await compare(older, newer);
      } else if (selected && this.model.baseline?.build && this.model.baseline.jobUrl)
        await compare(this.model.baseline.build, selected, this.model.baseline.jobUrl);
    }
  }
}
