import * as vscode from "vscode";
import { formatError } from "../../formatters/ErrorFormatters";
import { analyzeTests, failureEvidence, type HistoryBuild } from "../../history/HistoryAnalysis";
import type { HistoryBaselineResolver } from "../../history/HistoryBaseline";
import { verifiedHistoryRun } from "../../history/HistoryBuildRoute";
import type { HistoryRequest, HistoryService, StageWindow } from "../../history/HistoryService";
import { analyzeStages, type StageWorkflow } from "../../history/StageAnalysis";
import type { JenkinsDataService } from "../../jenkins/JenkinsDataService";
import type { JenkinsEnvironmentRef } from "../../jenkins/JenkinsEnvironmentRef";
import { reportedBuildDetailsUrl } from "../../jenkins/ReportedBuildUrl";
import type { JenkinsBuild } from "../../jenkins/types";
import {
  type BuildRunExpectation,
  isBuildTimestamp,
  selectedBuildRun
} from "../../shared/build/BuildCompletionEvidence";
import type { JenkinsEnvironmentStore } from "../../storage/JenkinsEnvironmentStore";
import { openJenkinsWorkbenchUrl } from "../../ui/OpenExternalUrl";
import type { PipelineNodeSelection } from "../BuildDetailsPanelLauncher";
import { pipelineLogRun } from "../buildDetails/shared/PipelineLogTargetResolution";
import { resolveEnvironmentRef } from "../shared/webview/WebviewPanelState";
import { chooseHistoryBaseline } from "./HistoryBaselinePicker";
import {
  emptyHistory,
  type HistoryAction,
  type HistorySelectionUpdate,
  type HistoryUiState,
  type HistoryViewModel,
  isHistoryAction,
  isHistoryWindowSize
} from "./shared/HistoryContracts";

function areTestsTruncated(builds: HistoryBuild[], displayedCount: number): boolean {
  if (builds.some(({ report }) => report.truncated)) return true;
  const keys = new Set<string>();
  for (const { report } of builds) {
    for (const test of report.cases) {
      keys.add(test.key);
      if (keys.size > displayedCount) return true;
    }
  }
  return false;
}

function stageRun(build: JenkinsBuild) {
  return pipelineLogRun({ ...selectedBuildRun(build), timestamp: build.timestamp });
}

export interface HistoryDependencies {
  environments: JenkinsEnvironmentStore;
  history: HistoryService;
  baseline: HistoryBaselineResolver;
  data: JenkinsDataService;
  openBuild: (
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    selectedRun?: BuildRunExpectation,
    pipelineNodeSelection?: PipelineNodeSelection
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

interface HistoryContext {
  environment: JenkinsEnvironmentRef;
  jobUrl: string;
  anchor?: JenkinsBuild;
}

/** Shared visible-panel coordinator; webview actions resolve only server-held builds. */
export class HistoryController {
  private generation = 0;
  private stagesActive = false;
  private stageRefresh?: WeakSet<StageWorkflow>;
  private loadAbort?: AbortController;
  private stageRows: StageWindow["builds"] = [];

  private cancelLoad(): void {
    this.generation++;
    this.loadAbort?.abort();
    this.loadAbort = undefined;
  }
  private pendingEnvironmentRebind?: symbol;
  private disposed = false;
  private automatic = true;
  private context?: HistoryContext;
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
        this.cancelLoad();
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
    this.cancelLoad();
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
    this.cancelLoad();
    for (const item of this.subscriptions) item.dispose();
  }
  restore(state: HistoryUiState): void {
    this.stagesActive = state.view === "stages";
    this.model.count = state.count;
    this.model.selectedBuild = state.selectedBuild;
  }
  setContext(
    environment: JenkinsEnvironmentRef,
    jobUrl: string,
    anchor?: JenkinsBuild,
    automatic = true
  ): void {
    this.cancelLoad();
    this.pendingEnvironmentRebind = undefined;
    this.context = { environment, jobUrl, anchor };
    this.stageRefresh = undefined;
    this.observations = [];
    this.stageRows = [];
    this.automatic = automatic;
    if (anchor) this.stagesActive = false;
    this.model = {
      ...emptyHistory(),
      stages: this.stagesActive ? { rows: [], columns: [] } : undefined,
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
    this.stageRows = [];
    this.cancelLoad();
    this.context = undefined;
    this.stageRefresh = undefined;
    this.model = { ...emptyHistory(), revision: this.generation };
    this.post();
  }
  private post(): void {
    if (!this.disposed) void this.panel.webview.postMessage(this.model);
  }
  private request(refresh: boolean): HistoryRequest | undefined {
    if (!this.context) return undefined;
    const generation = this.generation;
    this.loadAbort ??= new AbortController();
    return this.dependencies.history.guard({
      signal: this.loadAbort.signal,
      ...this.context,
      count: this.model.count,
      refresh,
      active: () => !this.disposed && this.panel.visible && generation === this.generation
    });
  }
  private async loadStages(request: HistoryRequest): Promise<void> {
    const abort = this.loadAbort;
    if (!abort) return;
    this.stageRows = [];
    const publish = ({ builds, truncated, omitted }: StageWindow, done = false) => {
      if (!request.active() || abort.signal.aborted) return;
      this.stageRows = builds;
      const rows = builds.map(({ build, workflow }) => ({
        number: build.number,
        result: typeof build.result === "string" ? build.result : undefined,
        timestamp: isBuildTimestamp(build.timestamp) ? build.timestamp : undefined,
        status: workflow.status,
        message: workflow.message
      }));
      const columns = analyzeStages(builds.map((item) => item.workflow));
      builds.forEach(({ build }, index) => {
        if (!stageRun(build) && builds[index].workflow.stages.length) {
          rows[index].message = [
            rows[index].message,
            "Stage logs unavailable. Jenkins supplied neither a queue ID nor a build timestamp."
          ]
            .filter(Boolean)
            .join(" ");
          for (const column of columns) column.cells[index].canOpen = false;
        }
      });
      const status = !done
        ? "loading"
        : !columns.length
          ? rows.length && rows.every((row) => row.status === "error")
            ? "error"
            : "unavailable"
          : omitted || truncated || rows.some((row) => row.status !== "available")
            ? "partial"
            : "available";
      this.model = {
        ...this.model,
        stages: { rows, columns },
        status,
        truncated,
        message: omitted
          ? "Some build summaries had invalid build numbers and were omitted."
          : undefined
      };
      this.post();
    };
    const result = await this.dependencies.history.loadStages(
      { ...request, signal: abort.signal, refreshed: this.stageRefresh },
      publish
    );
    if (request.active()) this.stageRefresh = undefined;
    publish(result, true);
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
    this.cancelLoad();
    // Hiding interrupts workers before all rows can bypass negative caches.
    // Resume that refresh without retaining workflows beyond the shared LRU.
    if (this.stagesActive && refresh) this.stageRefresh = new WeakSet();
    const request = this.request(refresh || (this.stagesActive && !!this.stageRefresh));
    if (!request) return;
    if (this.stagesActive || this.model.stages) {
      this.observations = [];
      this.stageRows = [];
      this.model = {
        ...emptyHistory(),
        jobUrl: request.jobUrl,
        environmentUrl: request.environment.url,
        selectedBuild: this.model.selectedBuild,
        count: request.count,
        stages: this.stagesActive ? { rows: [], columns: [] } : undefined
      };
    }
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
      if (this.stagesActive) return await this.loadStages(request);
      await this.loadTests(request);
    } catch (error) {
      if (request.active()) {
        this.model = { ...this.model, status: "error", message: formatError(error) };
        this.post();
      }
    }
  }
  private async loadTests(request: HistoryRequest): Promise<void> {
    const result = await this.dependencies.history.load(request);
    if (!request.active()) return;
    this.observations = result.builds;
    const tests = analyzeTests(result.builds);
    const testsTruncated = areTestsTruncated(result.builds, tests.length);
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
    if (
      this.disposed ||
      this.pendingEnvironmentRebind ||
      message.revision !== this.model.revision ||
      !this.context ||
      !this.panel.visible
    )
      return;
    if (this.model.status === "loading" && message.action === "selectBuild") return;
    const context = this.context;
    switch (message.action) {
      case "view":
        if (context.anchor || this.stagesActive === (message.view === "stages")) return;
        this.stagesActive = message.view === "stages";
        return this.load();
      case "refresh":
        this.automatic = true;
        return this.load(true);
      case "window":
        if (!isHistoryWindowSize(message.value)) return;
        this.model.count = message.value;
        return this.load();
      case "openJob":
        return this.dependencies.openJob(context.environment, context.jobUrl);
      case "openJobInJenkins":
        await openJenkinsWorkbenchUrl(context.jobUrl, "Job History");
        return;
      case "baseline":
      case "resetBaseline":
        if (!this.stagesActive) await this.changeBaseline(message.action === "resetBaseline");
        return;
      default:
        return this.handleBuildAction(context, message);
    }
  }

  private async changeBaseline(reset: boolean): Promise<void> {
    const request = this.request(false);
    if (request && (await chooseHistoryBaseline(this.panel, this.dependencies, request, reset)))
      await this.load(true);
  }

  private async handleBuildAction(
    context: HistoryContext,
    message: Exclude<HistoryAction, { action: "view" }>
  ): Promise<void> {
    const { environment, jobUrl } = context;
    if (message.action !== "openBuild") {
      const stageAction = message.action === "openStage" || message.action === "compareStages";
      if (stageAction !== this.stagesActive) return;
    }
    const rows = this.stagesActive ? this.stageRows : this.observations;
    const index = rows.findIndex((item) => item.build.number === message.value);
    const build = rows[index]?.build;
    if (!build) return;
    switch (message.action) {
      case "openStage":
        return this.openStage(context, build, index, message.key);
      case "selectBuild": {
        this.cancelLoad();
        this.model = { ...this.model, revision: this.generation, selectedBuild: build.number };
        const request = this.request(false);
        if (request) await this.select(request);
        return;
      }
      case "openBuild": {
        const target = this.stagesActive
          ? verifiedHistoryRun(environment.url, build, jobUrl).url
          : reportedBuildDetailsUrl(environment.url, build.url, build.number);
        if (target) await this.dependencies.openBuild(environment, target, selectedBuildRun(build));
        return;
      }
      case "compare":
      case "compareStages": {
        const selectedNumber =
          message.action === "compareStages" ? message.other : this.model.selectedBuild;
        const selected = rows.find((item) => item.build.number === selectedNumber)?.build;
        return this.compareBuilds(context, build, selected);
      }
    }
  }

  private async openStage(
    { environment, jobUrl }: HistoryContext,
    build: JenkinsBuild,
    index: number,
    key: string
  ): Promise<void> {
    const column = this.model.stages?.columns.find((item) => item.key === key);
    const stage = this.stageRows[index].workflow.stages.find((item) => item.key === key);
    const selectedRun = stageRun(build);
    if (!selectedRun || !stage?.nodeId || !column?.cells[index]?.canOpen) return;
    const target = verifiedHistoryRun(environment.url, build, jobUrl);
    await this.dependencies.openBuild(environment, target.url, selectedRun, {
      kind: "stage",
      nodeId: stage.nodeId,
      name: stage.name
    });
  }

  private async compareBuilds(
    { environment, jobUrl }: HistoryContext,
    build: JenkinsBuild,
    selected?: JenkinsBuild
  ): Promise<void> {
    const compare = (older: JenkinsBuild, newer: JenkinsBuild, baselineJob?: string) => {
      const first = verifiedHistoryRun(environment.url, older, baselineJob ?? jobUrl);
      const second = verifiedHistoryRun(environment.url, newer, jobUrl);
      if (first.identity === second.identity) throw new Error("Select two distinct builds.");
      const sameJob = first.job === second.job;
      const reverse = sameJob && older.number > newer.number;
      return this.dependencies.compare(
        environment,
        reverse ? second.url : first.url,
        reverse ? first.url : second.url,
        new Map([
          [
            first.url,
            {
              ...selectedBuildRun(older),
              ...(isBuildTimestamp(older.timestamp) && { timestamp: older.timestamp })
            }
          ],
          [
            second.url,
            {
              ...selectedBuildRun(newer),
              ...(isBuildTimestamp(newer.timestamp) && { timestamp: newer.timestamp })
            }
          ]
        ]),
        sameJob ? undefined : jobUrl
      );
    };
    // Within one job the older build is always the baseline, whichever row was clicked.
    if (selected && selected.url !== build.url) {
      await compare(build, selected);
    } else if (selected && this.model.baseline?.build && this.model.baseline.jobUrl)
      await compare(this.model.baseline.build, selected, this.model.baseline.jobUrl);
  }
}
