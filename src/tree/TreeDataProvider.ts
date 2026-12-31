import * as vscode from "vscode";
import { withoutBrowserSignIn } from "../jenkins/client/JenkinsAuthenticationScope";
import { type WatchedJobChange, WatchedJobChanges } from "../jenkins/data/WatchedJobChanges";
import type {
  BuildListFetchOptions,
  JenkinsDataService,
  JobSearchEntry
} from "../jenkins/JenkinsDataService";
import type { JenkinsEnvironmentRef } from "../jenkins/JenkinsEnvironmentRef";
import { corroboratesBuildUrl } from "../jenkins/ReportedBuildUrl";
import { ensureTrailingSlash } from "../jenkins/urls";
import {
  type MultibranchScanStateStore,
  multibranchScanKey
} from "../services/multibranchScan/MultibranchScanState";
import type { PendingInputRefreshCoordinator } from "../services/PendingInputRefreshCoordinator";
import { BuildParameterHistory, type ParameterVetoes } from "../shared/build/BuildParameterHistory";
import { parameterDefinitionFailure } from "../shared/build/BuildParameterProtection";
import { forwardAbort } from "../shared/forwardAbort";
import type { JenkinsEnvironmentStore } from "../storage/JenkinsEnvironmentStore";
import type { JenkinsPinStore } from "../storage/JenkinsPinStore";
import type { JenkinsWatchStore } from "../storage/JenkinsWatchStore";
import type { JenkinsStatusPoller } from "../watch/JenkinsStatusPoller";
import type { TreeActivityOptions } from "./ActivityTypes";
import type { BuildTooltipOptions } from "./BuildTooltips";
import { BuildTreeItem } from "./items/TreeBuildItems";
import { JenkinsFolderTreeItem, JobTreeItem, type PipelineTreeItem } from "./items/TreeJobItems";
import type { WorkbenchTreeElement } from "./items/WorkbenchTreeElement";
import type { BuildPageRequest } from "./loader/TreeBuildChildrenLoader";
import { decorateMultibranchScanItem } from "./MultibranchScanPresentation";
import {
  TreeBuildFollowPresentation,
  type TreeBuildFollowState
} from "./TreeBuildFollowPresentation";
import { JenkinsTreeChildrenLoader } from "./TreeChildren";
import { TreeDataProviderExpansionResolver } from "./TreeDataProviderExpansionResolver";
import { TreeDataProviderHierarchyState } from "./TreeDataProviderHierarchyState";
import type { TreeRefreshWaiter } from "./TreeDataProviderRefreshCoordinator";
import { TreeDataProviderRefreshCoordinator } from "./TreeDataProviderRefreshCoordinator";
import { TreeDataProviderSummaryState } from "./TreeDataProviderSummaryState";
import type {
  ExpansionChildIndex,
  FullEnvironmentRefreshRequest,
  InvalidateBuildArtifactsRequest,
  RefreshViewOnlyRequest,
  TreeExpansionPath,
  TreeExpansionResolveResult,
  TreeExpansionResolver,
  TreeViewSummary
} from "./TreeDataProviderTypes";
import type { JenkinsTreeFilter } from "./TreeFilter";
import type {
  JenkinsTreeRevealProvider,
  TreeBuildResolution,
  TreeBuildRevealTarget
} from "./TreeNavigator";
import { JenkinsTreeRevealResolver } from "./TreeRevealResolver";
import type { TreeViewCurationOptions } from "./TreeViewCuration";

export type { TreeRefreshWaiter } from "./TreeDataProviderRefreshCoordinator";
export type {
  FullEnvironmentRefreshRequest,
  InvalidateBuildArtifactsRequest,
  RefreshViewOnlyRequest,
  TreeExpansionPath,
  TreeExpansionResolveResult,
  TreeExpansionResolver,
  TreeViewSummary
} from "./TreeDataProviderTypes";

const BUILD_LIMIT = 20;
const REFRESH_DEBOUNCE_MS = 150;
const MANUAL_REFRESH_COOLDOWN_MS = 2000;

export class JenkinsWorkbenchTreeDataProvider
  implements
    vscode.TreeDataProvider<WorkbenchTreeElement>,
    JenkinsTreeRevealProvider,
    TreeExpansionResolver,
    vscode.Disposable
{
  private readonly _onDidChangeTreeData = new vscode.EventEmitter<
    WorkbenchTreeElement | undefined
  >();
  private readonly _onDidChangeSummary = new vscode.EventEmitter<TreeViewSummary>();
  private readonly emitSummaryChange = (summary: TreeViewSummary): void => {
    this._onDidChangeSummary.fire(summary);
  };
  private readonly childrenLoader: JenkinsTreeChildrenLoader;
  private readonly revealResolver: JenkinsTreeRevealResolver;
  private readonly refreshCoordinator: TreeDataProviderRefreshCoordinator;
  private readonly hierarchyState: TreeDataProviderHierarchyState;
  private readonly expansionResolver: TreeDataProviderExpansionResolver;
  private readonly summaryState: TreeDataProviderSummaryState;
  private readonly buildFollowPresentation: TreeBuildFollowPresentation;
  private readonly pendingInputs = new Map<
    string,
    {
      environment: JenkinsEnvironmentRef;
      changes: Map<string, boolean>;
    }
  >();
  private muteExpiry?: { at: number; timer: NodeJS.Timeout };
  private inputTimer?: NodeJS.Timeout;
  private scanSubscription: vscode.Disposable | undefined;
  private pendingInputUnsubscribe: (() => void) | undefined;

  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;
  // fallow-ignore-next-line unused-class-member -- consumed by extension runtime subscriptions
  readonly onDidChangeSummary = this._onDidChangeSummary.event;

  constructor(
    store: JenkinsEnvironmentStore,
    private readonly dataService: JenkinsDataService,
    watchStore: JenkinsWatchStore,
    pinStore: JenkinsPinStore,
    treeFilter: JenkinsTreeFilter,
    buildTooltipOptions: BuildTooltipOptions,
    buildListFetchOptions: BuildListFetchOptions,
    viewCurationOptions: TreeViewCurationOptions,
    activityOptions: TreeActivityOptions,
    pendingInputCoordinator: PendingInputRefreshCoordinator,
    private readonly scanState?: MultibranchScanStateStore,
    buildFollowTracker?: TreeBuildFollowState,
    watchObservation?: JenkinsStatusPoller["getWatchObservation"],
    private readonly invalidateWatchPresentation?: JenkinsStatusPoller["invalidatePresentation"]
  ) {
    this.buildFollowPresentation = new TreeBuildFollowPresentation(buildFollowTracker, (row) =>
      this.notifyElement(row)
    );
    const scanPresentations = new Map<string, string>();
    this.scanSubscription = scanState?.onDidChange((state) => {
      const key = multibranchScanKey(state.target);
      const presentation = JSON.stringify([
        state.phase,
        state.outcome,
        state.detail,
        state.logError
      ]);
      if (scanPresentations.get(key) !== presentation) {
        scanPresentations.set(key, presentation);
        this.notifyElement(undefined);
      }
    });
    this.hierarchyState = new TreeDataProviderHierarchyState();
    this.summaryState = new TreeDataProviderSummaryState();
    this.refreshCoordinator = new TreeDataProviderRefreshCoordinator(
      this.notifyTreeChange.bind(this),
      (ms) => vscode.window.setStatusBarMessage("$(sync) Refresh already in progress", ms)
    );

    this.childrenLoader = new JenkinsTreeChildrenLoader(
      store,
      dataService,
      watchStore,
      pinStore,
      treeFilter,
      viewCurationOptions,
      activityOptions,
      BUILD_LIMIT,
      buildTooltipOptions,
      buildListFetchOptions,
      pendingInputCoordinator,
      this.notifyElement.bind(this),
      this.notifyEnvironment.bind(this),
      (environment, summary) => {
        const folder = this.hierarchyState.notifyActivityFolderInstance(environment);
        if (folder) {
          folder.updateSummary(summary);
          this.notifyElement(folder);
        }
      },
      watchObservation,
      (expiry) => this.scheduleMuteExpiry(expiry)
    );
    this.pendingInputUnsubscribe = pendingInputCoordinator.onSummaryChange((change) => {
      const { environment, buildUrl, summary } = change;
      const key = JSON.stringify([environment.scope, environment.environmentId, environment.url]);
      let batch = this.pendingInputs.get(key);
      if (!batch) {
        batch = { environment, changes: new Map() };
        this.pendingInputs.set(key, batch);
      }
      batch.changes.set(buildUrl, summary.awaitingInput);
      // The coordinator flushes one event per URL. Apply the whole burst together.
      this.inputTimer ??= setTimeout(() => {
        this.inputTimer = undefined;
        for (const { environment, changes } of this.pendingInputs.values()) {
          this.buildFollowPresentation.updateInputs(environment, changes);
          this.childrenLoader.updatePendingInputs(environment, changes);
        }
        this.pendingInputs.clear();
      }, 0);
    });

    this.revealResolver = new JenkinsTreeRevealResolver(
      this.getChildrenForTraversal.bind(this),
      this._onDidChangeTreeData.event
    );
    this.expansionResolver = new TreeDataProviderExpansionResolver(
      this.getParent.bind(this),
      this.getChildrenForTraversal.bind(this)
    );
  }

  dispose(): void {
    clearTimeout(this.muteExpiry?.timer);
    clearTimeout(this.inputTimer);
    this.pendingInputs.clear();
    this.childrenLoader.clearViewCache();
    this.buildFollowPresentation.dispose();
    this.scanSubscription?.dispose();
    if (this.pendingInputUnsubscribe) {
      this.pendingInputUnsubscribe();
      this.pendingInputUnsubscribe = undefined;
    }
    this.refreshCoordinator.dispose();
  }

  createRefreshWaiter(): TreeRefreshWaiter {
    return this.refreshCoordinator.createRefreshWaiter();
  }

  refresh(refreshToken?: number): boolean {
    const didRefresh = this.refreshCoordinator.refresh(refreshToken, MANUAL_REFRESH_COOLDOWN_MS);
    if (!didRefresh) {
      return false;
    }

    this.clearEnvironmentCaches();
    this.emitSummary();
    return true;
  }

  fullEnvironmentRefresh(request?: FullEnvironmentRefreshRequest): boolean {
    const environmentId = request?.environmentId;
    const refreshToken = request?.refreshToken;
    if (request?.trigger === "manual") {
      if (!environmentId) {
        return this.refresh(refreshToken);
      }
      if (!this.refreshCoordinator.beginManualRefresh(refreshToken, MANUAL_REFRESH_COOLDOWN_MS)) {
        return false;
      }
      this.onEnvironmentChanged(environmentId, refreshToken);
      return true;
    }

    this.onEnvironmentChanged(environmentId || undefined, refreshToken);
    return true;
  }

  refreshView(): void {
    this.childrenLoader.clearViewCache();
    this.refreshCoordinator.scheduleRefresh(undefined, REFRESH_DEBOUNCE_MS);
    this.emitSummary();
  }

  refreshViewOnly(request?: RefreshViewOnlyRequest): void {
    if (request?.clearDataCache) {
      this.dataService.clearCache();
    }
    this.refreshView();
  }

  private notifyElement(element?: WorkbenchTreeElement): void {
    this._onDidChangeTreeData.fire(element);
  }

  /** Whether the environment is shown with a sign-in row, so none of its folders can load. */
  isSignInRequired(environment: JenkinsEnvironmentRef): boolean {
    return this.childrenLoader.isSignInRequired(environment);
  }

  refreshQueueOnly(environment: JenkinsEnvironmentRef, periodic = false): void {
    // Let a slow read publish rows and badges. Explicit refreshes still supersede it.
    if (
      this.isSignInRequired(environment) ||
      (periodic && this.childrenLoader.isQueueLoading(environment))
    ) {
      return;
    }
    this.childrenLoader.clearQueueCache(environment);
    this.notifyEnvironmentFolder(
      this.hierarchyState.notifyQueueFolderInstance(environment),
      environment
    );
  }

  refreshActivity(environment: JenkinsEnvironmentRef): void {
    if (this.isSignInRequired(environment) || this.childrenLoader.isActivityLoading(environment)) {
      return;
    }
    this.childrenLoader.refreshActivityCache(environment);
    this.notifyEnvironmentFolder(
      this.hierarchyState.notifyActivityFolderInstance(environment),
      environment
    );
  }

  // VS Code resolves fired elements by object identity against elements previously
  // returned from getChildren, so only the cached folder instance can be refreshed.
  // If the folder was never rendered, fall back to the cached environment instance
  // (or a full refresh when that is unknown too).
  private notifyEnvironmentFolder(
    folder: WorkbenchTreeElement | undefined,
    environment: JenkinsEnvironmentRef
  ): void {
    this._onDidChangeTreeData.fire(
      folder ?? this.hierarchyState.notifyEnvironmentInstance(environment)
    );
  }

  /**
   * Lists the next page of a job's builds. Only that job's builds are re-fetched, so this
   * bypasses the manual refresh cooldown. VS Code matches fired elements by identity, so
   * `job` must be the rendered instance (the row's command argument).
   */
  loadMoreBuilds(job: JobTreeItem | PipelineTreeItem, page?: BuildPageRequest): boolean {
    if (!this.childrenLoader.loadMoreBuilds(job, page)) {
      return false;
    }
    this.notifyElement(job);
    this.emitSummary();
    return true;
  }

  invalidateBuildArtifacts(request: InvalidateBuildArtifactsRequest): void {
    this.childrenLoader.invalidateBuildArtifacts(
      request.environment,
      request.buildUrl,
      request.jobScope
    );
    if (request.refreshTree ?? true) {
      this.refreshCoordinator.scheduleRefresh(undefined, REFRESH_DEBOUNCE_MS);
    }
    this.emitSummary();
  }

  updateBuildTooltipOptions(options: BuildTooltipOptions): void {
    this.childrenLoader.updateBuildTooltipOptions(options);
    this.childrenLoader.clearViewCache();
  }

  // fallow-ignore-next-line unused-class-member -- invoked through configuration reactions
  updateBuildListFetchOptions(options: BuildListFetchOptions): void {
    this.childrenLoader.updateBuildListFetchOptions(options);
    this.childrenLoader.clearViewCache();
  }

  // fallow-ignore-next-line unused-class-member -- invoked through configuration reactions
  updateViewCurationOptions(options: TreeViewCurationOptions): void {
    this.childrenLoader.updateViewCurationOptions(options);
    this.childrenLoader.clearViewCache();
  }

  // fallow-ignore-next-line unused-class-member -- invoked through configuration reactions
  updateActivityOptions(options: TreeActivityOptions): void {
    this.childrenLoader.updateActivityOptions(options);
    this.childrenLoader.clearViewCache();
  }

  refreshWatchPreferences(): void {
    clearTimeout(this.muteExpiry?.timer);
    this.muteExpiry = undefined;
    this.childrenLoader.clearWatchedRows();
    for (const folder of this.hierarchyState.watchedFolders()) this.notifyElement(folder);
  }

  private scheduleMuteExpiry(at: number) {
    const delay = at - Date.now();
    if (delay <= 0 || (this.muteExpiry && this.muteExpiry.at <= at)) return;
    clearTimeout(this.muteExpiry?.timer);
    this.muteExpiry = {
      at,
      timer: setTimeout(() => this.refreshWatchPreferences(), Math.min(delay, 2_147_483_647))
    };
  }

  async refreshWatchedJobs(
    environment: JenkinsEnvironmentRef,
    updates: readonly WatchedJobChange[]
  ): Promise<void> {
    const changes = new WatchedJobChanges(environment, updates);
    try {
      await this.dataService.invalidateWatchedJobs(environment, changes);
    } catch {
      // The account may have changed while polling. Never retain its old rows.
      this.onEnvironmentChanged(environment.environmentId);
      return;
    }
    this.childrenLoader.invalidateWatchedJobs(environment, changes);
    this.refreshCoordinator.scheduleRefresh(undefined, REFRESH_DEBOUNCE_MS);
    this.emitSummary();
  }

  onEnvironmentChanged(environmentId?: string, refreshToken?: number): void {
    this.clearEnvironmentCaches(environmentId);
    this.hierarchyState.clearEnvironment(environmentId);

    this.refreshCoordinator.scheduleRefresh(refreshToken, REFRESH_DEBOUNCE_MS);
    this.emitSummary();
  }

  private clearEnvironmentCaches(environmentId?: string): void {
    this.invalidateWatchPresentation?.(environmentId);
    if (environmentId) {
      this.dataService.clearCacheForEnvironment(environmentId);
    } else {
      this.dataService.clearCache();
    }
    this.childrenLoader.clearWatchCacheForEnvironment(environmentId);
    this.childrenLoader.clearPinCacheForEnvironment(environmentId);
    this.childrenLoader.clearChildrenCacheForEnvironment(environmentId);
  }

  resolveTreeItem(
    item: vscode.TreeItem,
    element: WorkbenchTreeElement,
    token?: vscode.CancellationToken
  ): vscode.TreeItem | Promise<vscode.TreeItem> {
    if (
      !(element instanceof BuildTreeItem) ||
      item.tooltip !== undefined ||
      token?.isCancellationRequested
    )
      return item;
    const source = element.tooltipSource;
    if (source?.signal.aborted) return item;
    if (source && element.buildUrl) {
      const run = {
        buildUrl: `${ensureTrailingSlash(source.jobUrl)}${element.buildNumber}/`,
        buildNumber: element.buildNumber,
        queueId: element.queueId,
        timestamp: element.timestamp
      };
      if (corroboratesBuildUrl(element.environment.url, run, element.buildUrl)) {
        const history = BuildParameterHistory.forService(this.dataService).retain(
          element.environment,
          run
        );
        if (element.needsDefinitions(history.names)) {
          return this.resolveParameterTooltip(item, element, source, history.names, token).finally(
            history.release
          );
        }
        history.release();
      }
    }
    item.tooltip = element.resolveTooltip();
    return item;
  }

  private async resolveParameterTooltip(
    item: vscode.TreeItem,
    element: BuildTreeItem,
    source: { jobUrl: string; signal: AbortSignal },
    protectedNames: ParameterVetoes,
    token?: vscode.CancellationToken
  ) {
    const controller = new AbortController();
    const cancellation = token?.onCancellationRequested(() => controller.abort());
    const unlink = forwardAbort(source.signal, controller);
    const { signal } = controller;
    try {
      const definitions = await withoutBrowserSignIn(() =>
        this.dataService.getJobParameters(element.environment, source.jobUrl, { signal })
      ).catch(parameterDefinitionFailure);
      if (!signal.aborted && !token?.isCancellationRequested) {
        item.tooltip = element.resolveTooltip(definitions, protectedNames);
      }
      return item;
    } finally {
      unlink();
      cancellation?.dispose();
    }
  }

  getTreeItem(element: WorkbenchTreeElement): vscode.TreeItem {
    if (element instanceof JobTreeItem) return element.toTreeItem();
    if (element instanceof JenkinsFolderTreeItem && element.folderKind === "multibranch") {
      const state = this.scanState?.get({
        environment: element.environment,
        folderUrl: element.folderUrl,
        label:
          typeof element.label === "string"
            ? element.label
            : (element.label?.label ?? "Multibranch")
      });
      if (state) {
        return decorateMultibranchScanItem(element, state);
      }
    }
    const item = this.buildFollowPresentation.getTreeItem(element);
    // Avoid storing resolved parameter text on rows reused after a tree change.
    return element instanceof BuildTreeItem && element.tooltipSource ? { ...item } : item;
  }

  // fallow-ignore-next-line unused-class-member -- invoked through watch status callbacks
  setWatchErrorCount(count: number): void {
    const didUpdate = this.summaryState.setWatchErrorCount(count);
    if (!didUpdate) {
      return;
    }
    this.emitSummary();
  }

  getParent(element: WorkbenchTreeElement): vscode.ProviderResult<WorkbenchTreeElement> {
    return this.hierarchyState.getParent(element);
  }

  async buildExpansionPath(element: WorkbenchTreeElement): Promise<TreeExpansionPath | undefined> {
    return this.expansionResolver.buildExpansionPath(element);
  }

  async resolveExpansionPath(
    path: TreeExpansionPath,
    index?: ExpansionChildIndex
  ): Promise<TreeExpansionResolveResult> {
    return this.expansionResolver.resolveExpansionPath(path, index);
  }

  async resolveJobElement(
    environment: JenkinsEnvironmentRef,
    entry: JobSearchEntry,
    active?: () => boolean
  ): Promise<JobTreeItem | undefined> {
    return this.revealResolver.resolveJobElement(environment, entry, active);
  }

  async resolveBuildElement(
    job: JobTreeItem,
    target: TreeBuildRevealTarget,
    active: () => boolean
  ): Promise<TreeBuildResolution> {
    return this.revealResolver.resolveBuildElement(
      job,
      target,
      active,
      (page) => this.loadMoreBuilds(job, page),
      () => this.childrenLoader.refreshBuildList(job)
    );
  }

  async getChildren(element?: WorkbenchTreeElement): Promise<WorkbenchTreeElement[]> {
    return this.getChildrenInternal(element);
  }

  private async getChildrenForTraversal(
    element?: WorkbenchTreeElement
  ): Promise<WorkbenchTreeElement[]> {
    return this.getChildrenInternal(element, false);
  }

  private async getChildrenInternal(
    element?: WorkbenchTreeElement,
    trackRenderedItems = true
  ): Promise<WorkbenchTreeElement[]> {
    const items = await this.childrenLoader.getChildren(element);
    const withParent = this.hierarchyState.withParent(element, items, trackRenderedItems);
    if (trackRenderedItems) {
      this.buildFollowPresentation.trackChildren(element, items);
    }
    this.emitSummary();
    return withParent;
  }

  private notifyEnvironment(environment: JenkinsEnvironmentRef): void {
    const instance = this.hierarchyState.notifyEnvironmentInstance(environment);
    this.notifyElement(instance);
    this.emitSummary();
  }

  private notifyTreeChange(element?: WorkbenchTreeElement): void {
    const refreshTokens = this.refreshCoordinator.takePendingRefreshWaiters();
    this._onDidChangeTreeData.fire(element);
    queueMicrotask(() => {
      for (const token of refreshTokens) {
        this.refreshCoordinator.resolveRefreshWaiter(token);
      }
    });
  }

  private emitSummary(): void {
    this.summaryState.emitSummary(this.childrenLoader.getSummaryTotals(), this.emitSummaryChange);
  }
}
