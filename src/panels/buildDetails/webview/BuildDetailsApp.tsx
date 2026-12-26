import * as React from "react";
import { HistoryProvider } from "../../jobHistory/webview/HistoryProvider";
import { HistoryView } from "../../jobHistory/webview/HistoryView";
import { PanelInitialLoadingGate } from "../../shared/webview/components/PanelInitialLoadingGate";
import { Toaster } from "../../shared/webview/components/ui/toaster";
import { TooltipProvider } from "../../shared/webview/components/ui/tooltip";
import { useOpenExternalMessage } from "../../shared/webview/hooks/useOpenExternalMessage";
import { postVsCodeMessage } from "../../shared/webview/lib/vscodeApi";
import type { BuildAction } from "../shared/BuildActionContracts";
import type {
  BuildDetailsViewModel,
  PipelineLogTargetViewModel
} from "../shared/BuildDetailsContracts";
import { EMPTY_BUILD_NAVIGATION, EMPTY_BUILD_RELATIONSHIPS } from "../shared/BuildDetailsContracts";
import type { BuildDetailsIncomingMessage } from "../shared/BuildDetailsPanelMessages";
import { isLinkedPipelineTarget } from "../shared/PipelineLogTargetResolution";
import { buildActionControls, buildFollowActionMessage } from "./buildDetailsWebviewMessages";
import { BuildDetailsErrors } from "./components/buildDetails/BuildDetailsErrors";
import { BuildDetailsScrollToTopButton } from "./components/buildDetails/BuildDetailsScrollToTopButton";
import { BuildDetailsTabs } from "./components/buildDetails/BuildDetailsTabs";
import { hasLoadedBuildHeader } from "./components/buildDetails/buildDetailsErrorMode";
import { BuildStatusHero } from "./components/buildDetails/hero/BuildStatusHero";
import type { PipelineStageRequest } from "./components/buildDetails/pipelineSectionState";
import { reconcileSkippedStages } from "./components/buildDetails/pipelineStages/reconcileSkippedStages";
import { PipelineStageStrip } from "./components/buildDetails/stageStrip/PipelineStageStrip";
import type { StageStripSegment } from "./components/buildDetails/stageStrip/stageStripModel";
import {
  buildStageStripSegments,
  countFailedSegments
} from "./components/buildDetails/stageStrip/stageStripModel";
import type { TestDestination } from "./components/buildDetails/testResults/testResultsTypes";
import { useBuildDetailsMessages } from "./hooks/useBuildDetailsMessages";
import { type BuildDetailsTab, useBuildDetailsTabs } from "./hooks/useBuildDetailsTabs";
import { usePendingInputActions } from "./hooks/usePendingInputActions";
import { useScrollToTopButton } from "./hooks/useScrollToTopButton";
import { collectionTabs, useInspection } from "./Inspection";
import { getBuildDetailsPanelUiState } from "./lib/buildDetailsPanelState";
import {
  type BuildDetailsState,
  buildDetailsReducer,
  buildInitialState,
  DEFAULT_COVERAGE_STATE,
  DEFAULT_INSIGHTS
} from "./state/buildDetailsState";

const { useCallback, useMemo, useReducer, useState } = React;

function usePanelTabs(state: BuildDetailsState, showCoverage: boolean) {
  const hasPendingInputs = state.pendingInputs.length > 0;
  const [linkedNode] = useState(() =>
    isLinkedPipelineTarget(getBuildDetailsPanelUiState().selectedPipelineLogTarget)
  );
  const hasPipelineStages =
    linkedNode || state.pipelineStages.length > 0 || state.pipelineStagesLoading;
  const hasTests = state.testState.summary.hasAnyResults || showCoverage;
  const pendingInputIds = useMemo(
    () => state.pendingInputs.map((input) => input.id),
    [state.pendingInputs]
  );
  const { selectedTab, setSelectedTab } = useBuildDetailsTabs({
    ...collectionTabs(state),
    hasPendingInputs,
    pendingInputIds,
    hasPipelineStages,
    hasTests,
    detailsLoaded: state.hasLoaded
  });
  return { selectedTab, setSelectedTab, hasTests, hasPendingInputs, hasPipelineStages };
}

function useStageStrip(state: BuildDetailsState, isRunning: boolean, isAwaitingInput: boolean) {
  // Read the completed tail once rather than scanning every live log append.
  const completedConsole = isRunning ? "" : (state.consoleHtmlModel?.text ?? state.consoleText);
  const pipelineStages = useMemo(
    () => reconcileSkippedStages(state.pipelineStages, completedConsole),
    [state.pipelineStages, completedConsole]
  );
  const stripSegments = useMemo(
    () => buildStageStripSegments(pipelineStages, isAwaitingInput),
    [pipelineStages, isAwaitingInput]
  );
  const stripFailedCount = useMemo(() => countFailedSegments(stripSegments), [stripSegments]);

  return { pipelineStages, stripSegments, stripFailedCount };
}

export function BuildDetailsApp({ initialState }: { initialState: BuildDetailsViewModel }) {
  const [state, dispatch] = useReducer(buildDetailsReducer, initialState, buildInitialState);
  const postMessage: (message: BuildDetailsIncomingMessage) => void = postVsCodeMessage;
  const handleOpenExternal = useOpenExternalMessage(postMessage);
  useBuildDetailsMessages(dispatch, initialState.loadToken);
  const [documentId] = useState(() => crypto.randomUUID());
  // The new document must install its message listener before the host republishes
  // transient navigation and relationship state after replacing the webview HTML.
  React.useEffect(() => {
    if (initialState.loadToken !== undefined)
      postVsCodeMessage({
        type: "buildDetailsReady",
        loadToken: initialState.loadToken,
        documentId
      } satisfies BuildDetailsIncomingMessage);
  }, [initialState.loadToken, documentId]);
  const { showButton, scrollToTop } = useScrollToTopButton();

  const coverageState = state.coverageState ?? DEFAULT_COVERAGE_STATE;
  const insights = state.insights ?? DEFAULT_INSIGHTS;
  const controls = buildActionControls(state);
  const isRunning = state.resultClass === "running";
  const buildUrl = state.buildUrl;
  const followMessage = buildFollowActionMessage(state);
  const followAction = followMessage && {
    following: !followMessage.following,
    onClick: () => postMessage(followMessage)
  };
  const { selectedTab, setSelectedTab, hasTests, hasPendingInputs, hasPipelineStages } =
    usePanelTabs(state, coverageState.showTab);
  const startPendingInputAction = usePendingInputActions(
    dispatch,
    postMessage,
    state.processingInputActions,
    state.loadToken,
    controls.actionTargetToken,
    state.actionMenu?.inputRevision
  );
  const awaitingInput = useMemo(
    () =>
      hasPendingInputs && isRunning
        ? { count: state.pendingInputs.length, message: state.pendingInputs[0]?.message ?? "" }
        : undefined,
    [hasPendingInputs, isRunning, state.pendingInputs]
  );

  const handleOpenBuild = () => {
    if (!buildUrl) {
      return;
    }
    handleOpenExternal(buildUrl);
  };

  const handleToggleFollowLog = (value: boolean) => {
    dispatch({ type: "setFollowLog", value });
    postMessage({ type: "toggleFollowLog", value });
  };

  // The extension host reports export, download, and reload outcomes itself,
  // so these handlers only post the request.
  const handleExportConsole = () => {
    postMessage({ type: "exportConsole" });
  };

  const handleCopyLink = () => {
    postMessage({ type: "copyBuildLink" });
  };

  const handleRetry = () => {
    postMessage({ type: "refreshBuildDetails" });
  };

  const handleBuildAction = (action: BuildAction) => {
    const message = controls.request(action);
    if (!message) return;
    dispatch({ type: "startBuildAction", requestId: message.requestId });
    postMessage(message);
  };

  // Stable identity: PipelineSection uses this callback in effect dependencies.
  const handleSelectPipelineLog = useCallback(
    (target: PipelineLogTargetViewModel) => {
      if (state.loadToken !== undefined && controls.actionTargetToken !== undefined)
        postMessage({
          type: "selectPipelineLogNode",
          target,
          loadToken: state.loadToken,
          targetToken: controls.actionTargetToken
        });
    },
    [postMessage, state.loadToken, controls.actionTargetToken]
  );

  const isAwaitingInput = awaitingInput !== undefined;
  const { pipelineStages, stripSegments, stripFailedCount } = useStageStrip(
    state,
    isRunning,
    isAwaitingInput
  );
  // Explicit shortcuts reset the filter and search even when already on Tests.
  // Ordinary tab switches preserve both.
  const [testRequest, setTestRequest] = useState<{ destination: TestDestination }>();
  const navigateTab = (tab: BuildDetailsTab, destination?: TestDestination) => {
    if (destination) setTestRequest({ destination });
    setSelectedTab(tab);
  };

  // Strip clicks go through the Pipeline tab's own selection path (expand or
  // select the stage, open its log, reveal it) rather than posting a log
  // request here, so the tab's default stage pick cannot override them.
  const [stageRequest, setStageRequest] = useState<PipelineStageRequest | undefined>();
  const handleStripStageSelect = useCallback(
    (segment: StageStripSegment) => {
      setSelectedTab("pipeline");
      setStageRequest((previous) => ({ stageKey: segment.key, id: (previous?.id ?? 0) + 1 }));
    },
    [setSelectedTab]
  );

  const { inspection, artifactRequest } = useInspection(
    state,
    selectedTab,
    controls.actions,
    handleBuildAction
  );
  if (state.loading && !state.hasLoaded) {
    return (
      <PanelInitialLoadingGate
        loading={state.loading}
        hasLoaded={state.hasLoaded}
        variant="build"
      />
    );
  }

  return (
    <HistoryProvider>
      <TooltipProvider>
        <div className="min-h-screen flex flex-col">
          <BuildStatusHero
            navigation={state.navigation ?? EMPTY_BUILD_NAVIGATION}
            onNavigateBuild={(direction) => postMessage({ type: "navigateBuild", direction })}
            displayName={state.displayName}
            buildNumber={state.buildNumber}
            actionTargetToken={controls.actionTargetToken}
            description={state.description}
            keptForever={state.keptForever}
            actions={controls.actions}
            actionBusy={controls.actionBusy}
            onBuildAction={handleBuildAction}
            resultLabel={state.resultLabel}
            resultClass={state.resultClass}
            durationLabel={state.durationLabel}
            timestampLabel={state.timestampLabel}
            culpritsLabel={state.culpritsLabel}
            loading={Boolean(state.loading)}
            isRunning={isRunning}
            followAction={followAction}
            buildUrl={buildUrl}
            testsSummary={state.testState.summary}
            onShowTests={() =>
              navigateTab("tests", state.testState.summary.failedCount > 0 ? "failed" : "all")
            }
            stageCount={stripSegments.length}
            failedStageCount={stripFailedCount}
            awaitingInput={awaitingInput}
            onReviewInputs={selectedTab === "inputs" ? undefined : () => setSelectedTab("inputs")}
            onOpenBuild={handleOpenBuild}
            onCopyLink={handleCopyLink}
          >
            <PipelineStageStrip
              segments={stripSegments}
              loading={state.pipelineStagesLoading}
              onSelectStage={handleStripStageSelect}
            />
          </BuildStatusHero>

          {/* Bottom padding keeps the floating scroll-to-top button clear of the
           * last row's controls (for example an artifact's download button). */}
          <main
            className="flex-1 mx-auto w-full max-w-6xl px-4 pt-3 pb-16"
            aria-busy={state.loading}
          >
            <BuildDetailsErrors
              errors={state.errors}
              buildLoaded={hasLoadedBuildHeader(state)}
              onRetry={handleRetry}
            />
            {/* Failure history only analyzes finished builds. */}
            {isRunning ? null : <HistoryView embedded />}
            <BuildDetailsTabs
              inspection={inspection}
              relatedBuilds={{
                relationships: state.relationships ?? EMPTY_BUILD_RELATIONSHIPS,
                navigationBusy: state.navigation?.busy,
                onExpandedChange: (expanded) =>
                  postMessage({ type: "setRelatedBuildsExpanded", expanded }),
                onRefresh: () => postMessage({ type: "refreshRelatedBuilds" }),
                onOpenBuild: (targetId) => postMessage({ type: "openRelatedBuild", targetId })
              }}
              selectedTab={selectedTab}
              onTabChange={navigateTab}
              testRequest={testRequest}
              hasPendingInputs={hasPendingInputs}
              hasPipelineStages={hasPipelineStages}
              hasTests={hasTests}
              pendingInputs={state.pendingInputs}
              processingInputActions={state.processingInputActions}
              pipelineStages={pipelineStages}
              pipelineNodeLog={state.pipelineNodeLog}
              pipelineNodeLogHtmlModel={state.pipelineNodeLogHtmlModel}
              pipelineStagesLoading={state.pipelineStagesLoading}
              pipelineRunChanged={
                state.initialRunToken !== undefined &&
                state.initialRunToken !== controls.actionTargetToken
              }
              stripFailedCount={stripFailedCount}
              stageRequest={stageRequest}
              buildUrl={buildUrl}
              resultLabel={state.resultLabel}
              resultClass={state.resultClass}
              durationLabel={state.durationLabel}
              timestampLabel={state.timestampLabel}
              testsSummary={state.testState.summary}
              testResults={state.testState.results}
              coverageState={coverageState}
              insights={insights}
              diagnostics={state.diagnostics}
              consoleText={state.consoleText}
              consoleHtmlModel={state.consoleHtmlModel}
              consoleTruncated={state.consoleTruncated}
              consoleMaxChars={state.consoleMaxChars}
              consoleError={state.consoleError}
              followLog={state.followLog}
              onApproveInput={(inputId) => startPendingInputAction(inputId, "approve")}
              onRejectInput={(inputId) => startPendingInputAction(inputId, "reject")}
              onOpenPendingInputInJenkins={(inputId) =>
                postMessage({ type: "openPendingInputInJenkins", inputId })
              }
              onRestartStage={(stageName) => {
                const loadToken = state.loadToken;
                const targetToken = controls.actionTargetToken;
                if (loadToken && targetToken)
                  postMessage({
                    type: "restartPipelineFromStage",
                    stageName,
                    loadToken,
                    targetToken
                  });
              }}
              onSelectPipelineLog={handleSelectPipelineLog}
              onClearPipelineLog={() => postMessage({ type: "clearPipelineLogNode" })}
              onExportPipelineLog={() => postMessage({ type: "exportPipelineNodeLog" })}
              onToggleFollowLog={handleToggleFollowLog}
              onExportLogs={handleExportConsole}
              onOpenExternal={handleOpenExternal}
              onDownloadAllArtifacts={() => artifactRequest({ kind: "downloadAll" })}
              onArtifactAction={(action, artifact) =>
                artifact.targetId && artifactRequest({ kind: action, targetId: artifact.targetId })
              }
              onReloadTestResults={() =>
                postMessage({ type: "reloadTestReport", includeCaseLogs: true })
              }
              onOpenTestSource={(testCase) =>
                postMessage({
                  type: "openTestSource",
                  testName: testCase.name,
                  className: testCase.className,
                  suiteName: testCase.suiteName
                })
              }
              onOpenDiagnosticSource={(targetId) =>
                postMessage({ type: "openDiagnosticSource", targetId })
              }
              onShowDiagnosticProblems={() => postMessage({ type: "showBuildDiagnosticProblems" })}
              onConfigureBuildDiagnostics={() => postMessage({ type: "configureBuildDiagnostics" })}
            />
          </main>

          {/* Hidden while a running build follows the log (the page keeps
           * jumping to the newest output), and on the Console tab, whose log
           * scrolls itself and has its own scroll-to-top control in the same
           * corner. */}
          <BuildDetailsScrollToTopButton
            show={showButton && !(isRunning && state.followLog) && selectedTab !== "console"}
            onScrollToTop={scrollToTop}
          />

          <Toaster />
        </div>
      </TooltipProvider>
    </HistoryProvider>
  );
}
