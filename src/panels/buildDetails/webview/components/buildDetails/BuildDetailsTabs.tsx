import * as React from "react";
import { TabCountBadge } from "../../../../shared/webview/components/TabCountBadge";
import { TestStatusIcon } from "../../../../shared/webview/components/TestStatusIcon";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger
} from "../../../../shared/webview/components/ui/tabs";
import {
  AlertCircleIcon,
  GaugeIcon,
  TerminalIcon,
  TestTubeIcon,
  WorkflowIcon
} from "../../../../shared/webview/icons";
import type {
  ArtifactAction,
  BuildDetailsCoverageStateViewModel,
  BuildDiagnosticsViewModel,
  BuildFailureArtifact,
  BuildFailureInsightsViewModel,
  BuildTestCaseViewModel,
  BuildTestResultsViewModel,
  BuildTestsSummaryViewModel,
  PendingInputViewModel,
  PipelineLogTargetViewModel,
  PipelineNodeLogViewModel,
  PipelineStageViewModel
} from "../../../shared/BuildDetailsContracts";
import { useBuildDetailsTabScroll } from "../../hooks/useBuildDetailsTabScroll";
import type { BuildDetailsTab } from "../../hooks/useBuildDetailsTabs";
import { useStickyHeight } from "../../hooks/useStickyHeight";
import type { ConsoleHtmlModel } from "../../lib/consoleHtml";
import type { PendingInputProcessingAction } from "../../state/buildDetailsState";
import { resolveBuildDetailsSelectedTab } from "./buildDetailsTabsModel";
import { ConsoleOutputSection } from "./ConsoleOutputSection";
import { LoadingDot } from "./LoadingDot";
import { OverviewTab } from "./overview/OverviewTab";
import type { RelatedBuildsSectionProps } from "./overview/RelatedBuildsSection";
import { PendingInputsSection } from "./PendingInputsSection";
import { PipelineSection } from "./PipelineSection";
import type { PipelineStageRequest } from "./pipelineSectionState";
import { TestResultsSection } from "./TestResultsSection";
import type { TestDestination } from "./testResults/testResultsTypes";
import { describeTestOutcome } from "./testResults/testResultsUtils";

const TAB_TRIGGER_CLASS = "group/tab text-xs";

/**
 * Below 30rem inactive tabs collapse to icon plus status badge so every tab
 * fits without scrolling; the active tab keeps its label, and the label stays
 * in the accessible name either way.
 */
function TabLabel({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <span className="max-[30rem]:group-data-[state=inactive]/tab:sr-only">{children}</span>;
}

function PipelineTabStatus({
  failedCount,
  loading
}: {
  failedCount: number;
  loading: boolean;
}): React.JSX.Element | null {
  if (failedCount > 0) {
    return (
      <TabStatusCount
        count={failedCount}
        tone="failure"
        description={pluralize(failedCount, "failed stage", "failed stages")}
      />
    );
  }
  if (loading) {
    return (
      <span className="inline-flex items-center">
        <LoadingDot />
        <span className="sr-only">(Loading)</span>
      </span>
    );
  }
  return null;
}

/** Visible count badge with a screen-reader phrase so "Tests 2" reads as "2 failed tests". */
function TabStatusCount({
  count,
  tone,
  description
}: {
  count: number;
  tone: "warning" | "failure";
  description: string;
}): React.JSX.Element {
  return (
    <>
      <span aria-hidden="true" className="inline-flex">
        <TabCountBadge count={count} tone={tone} />
      </span>
      <span className="sr-only">({description})</span>
    </>
  );
}

function pluralize(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function TestsTabStatus({
  summary
}: {
  summary: BuildTestsSummaryViewModel;
}): React.JSX.Element | null {
  if (summary.failedCount > 0) {
    return (
      <TabStatusCount
        count={summary.failedCount}
        tone="failure"
        description={pluralize(summary.failedCount, "failed test", "failed tests")}
      />
    );
  }
  if (summary.hasAnyResults && summary.totalCount > 0) {
    const { tone } = describeTestOutcome(summary);
    return (
      <>
        <TestStatusIcon status={tone} size={12} />
        <span className="sr-only">({tone === "skipped" ? "all skipped" : "no failures"})</span>
      </>
    );
  }
  return null;
}

type BuildDetailsTabsProps = {
  relatedBuilds?: RelatedBuildsSectionProps;
  selectedTab: BuildDetailsTab;
  onTabChange: (tab: BuildDetailsTab) => void;
  hasPendingInputs: boolean;
  hasPipelineStages: boolean;
  hasTests: boolean;
  pendingInputs: PendingInputViewModel[];
  processingInputActions?: Record<string, PendingInputProcessingAction>;
  pipelineStages: PipelineStageViewModel[];
  pipelineNodeLog: PipelineNodeLogViewModel;
  pipelineNodeLogHtmlModel?: ConsoleHtmlModel;
  pipelineStagesLoading: boolean;
  stripFailedCount: number;
  /** Stage to open in the Pipeline tab, from the hero stage strip. */
  stageRequest?: PipelineStageRequest;
  buildUrl?: string;
  resultLabel: string;
  resultClass: string;
  durationLabel: string;
  timestampLabel: string;
  testsSummary: BuildTestsSummaryViewModel;
  testResults: BuildTestResultsViewModel;
  coverageState: BuildDetailsCoverageStateViewModel;
  insights: BuildFailureInsightsViewModel;
  diagnostics: BuildDiagnosticsViewModel;
  consoleText: string;
  consoleHtmlModel?: ConsoleHtmlModel;
  consoleTruncated: boolean;
  consoleMaxChars: number;
  consoleError?: string;
  followLog: boolean;
  onApproveInput: (inputId: string) => void;
  onRejectInput: (inputId: string) => void;
  onOpenPendingInputInJenkins: (inputId: string) => void;
  onRestartStage: (stageName: string) => void;
  onSelectPipelineLog: (target: PipelineLogTargetViewModel) => void;
  onClearPipelineLog: () => void;
  onExportPipelineLog: () => void;
  onToggleFollowLog: (value: boolean) => void;
  onExportLogs: () => void;
  onOpenExternal: (url: string) => void;
  onDownloadAllArtifacts: () => void;
  onArtifactAction: (action: ArtifactAction, artifact: BuildFailureArtifact) => void;
  onReloadTestResults: () => void;
  onOpenTestSource: (testCase: BuildTestCaseViewModel) => void;
  onOpenDiagnosticSource: (targetId: string) => void;
  onShowDiagnosticProblems: () => void;
  onConfigureBuildDiagnostics: () => void;
};
export function BuildDetailsTabs({
  relatedBuilds,
  selectedTab,
  onTabChange,
  hasPendingInputs,
  hasPipelineStages,
  hasTests,
  pendingInputs,
  processingInputActions,
  pipelineStages,
  pipelineNodeLog,
  pipelineNodeLogHtmlModel,
  pipelineStagesLoading,
  stripFailedCount,
  stageRequest,
  buildUrl,
  resultLabel,
  resultClass,
  durationLabel,
  timestampLabel,
  testsSummary,
  testResults,
  coverageState,
  insights,
  diagnostics,
  consoleText,
  consoleHtmlModel,
  consoleTruncated,
  consoleMaxChars,
  consoleError,
  followLog,
  onApproveInput,
  onRejectInput,
  onOpenPendingInputInJenkins,
  onRestartStage,
  onSelectPipelineLog,
  onClearPipelineLog,
  onExportPipelineLog,
  onToggleFollowLog,
  onExportLogs,
  onOpenExternal,
  onDownloadAllArtifacts,
  onArtifactAction,
  onReloadTestResults,
  onOpenTestSource,
  onOpenDiagnosticSource,
  onShowDiagnosticProblems,
  onConfigureBuildDiagnostics
}: BuildDetailsTabsProps): React.JSX.Element {
  const activeTab = resolveBuildDetailsSelectedTab(selectedTab, {
    hasPendingInputs,
    hasPipelineStages,
    hasTests
  });
  const tabsRef = useStickyHeight<HTMLDivElement>("--build-details-tabs-bar-height");
  useBuildDetailsTabScroll(activeTab, buildUrl);

  // A fresh request distinguishes a repeated shortcut from an ordinary tab
  // switch, which should preserve the reader's query, filter and position.
  const [testRequest, setTestRequest] = React.useState<{ destination: TestDestination }>();
  const navigateFromOverview = (tab: BuildDetailsTab, destination?: TestDestination) => {
    if (destination) setTestRequest({ destination });
    onTabChange(tab);
  };

  return (
    <Tabs
      value={activeTab}
      onValueChange={(value) => onTabChange(value as BuildDetailsTab)}
      className="space-y-3"
    >
      {/* Docked below the hero so tab switching stays reachable while reading a
       * long console log or test list. */}
      <div ref={tabsRef} className="build-details-tabs-bar">
        <TabsList className="w-full justify-start">
          <TabsTrigger
            value="overview"
            data-tab-value="overview"
            title="Overview"
            className={TAB_TRIGGER_CLASS}
          >
            <GaugeIcon className="h-3.5 w-3.5" />
            <TabLabel>Overview</TabLabel>
          </TabsTrigger>
          {hasPendingInputs ? (
            <TabsTrigger
              value="inputs"
              data-tab-value="inputs"
              title="Inputs"
              className={TAB_TRIGGER_CLASS}
            >
              <AlertCircleIcon className="h-3.5 w-3.5" />
              <TabLabel>Inputs</TabLabel>
              <TabStatusCount
                count={pendingInputs.length}
                tone="warning"
                description={pluralize(pendingInputs.length, "pending input", "pending inputs")}
              />
            </TabsTrigger>
          ) : null}
          {hasPipelineStages ? (
            <TabsTrigger
              value="pipeline"
              data-tab-value="pipeline"
              title="Pipeline"
              className={TAB_TRIGGER_CLASS}
            >
              <WorkflowIcon className="h-3.5 w-3.5" />
              <TabLabel>Pipeline</TabLabel>
              <PipelineTabStatus failedCount={stripFailedCount} loading={pipelineStagesLoading} />
            </TabsTrigger>
          ) : null}
          <TabsTrigger
            value="console"
            data-tab-value="console"
            title="Console"
            className={TAB_TRIGGER_CLASS}
          >
            <TerminalIcon className="h-3.5 w-3.5" />
            <TabLabel>Console</TabLabel>
          </TabsTrigger>
          {hasTests ? (
            <TabsTrigger
              value="tests"
              data-tab-value="tests"
              title={
                describeTestOutcome(testsSummary).tone === "skipped"
                  ? "Tests (all skipped)"
                  : "Tests"
              }
              className={TAB_TRIGGER_CLASS}
            >
              <TestTubeIcon className="h-3.5 w-3.5" />
              <TabLabel>Tests</TabLabel>
              <TestsTabStatus summary={testsSummary} />
            </TabsTrigger>
          ) : null}
        </TabsList>
      </div>

      <TabsContent value="overview" className="space-y-3">
        <OverviewTab
          relatedBuilds={relatedBuilds}
          resultLabel={resultLabel}
          resultClass={resultClass}
          durationLabel={durationLabel}
          timestampLabel={timestampLabel}
          hasPipelineStages={hasPipelineStages}
          pipelineStages={pipelineStages}
          consoleText={consoleText}
          testsSummary={testsSummary}
          coverageState={coverageState}
          insights={insights}
          diagnostics={diagnostics}
          hasTests={hasTests}
          onNavigateTab={navigateFromOverview}
          onDownloadAllArtifacts={onDownloadAllArtifacts}
          onArtifactAction={onArtifactAction}
          onOpenDiagnosticSource={onOpenDiagnosticSource}
          onShowDiagnosticProblems={onShowDiagnosticProblems}
          onConfigureBuildDiagnostics={onConfigureBuildDiagnostics}
        />
      </TabsContent>

      {hasPendingInputs ? (
        <TabsContent value="inputs" className="space-y-2">
          <PendingInputsSection
            pendingInputs={pendingInputs}
            processingActions={processingInputActions}
            onApprove={onApproveInput}
            onReject={onRejectInput}
            onOpenInJenkins={onOpenPendingInputInJenkins}
          />
        </TabsContent>
      ) : null}

      {hasPipelineStages ? (
        <TabsContent value="pipeline" className="space-y-2" forceMount>
          <PipelineSection
            stages={pipelineStages}
            pipelineNodeLog={pipelineNodeLog}
            pipelineNodeLogHtmlModel={pipelineNodeLogHtmlModel}
            loading={pipelineStagesLoading}
            onRestartStage={onRestartStage}
            onSelectPipelineLog={onSelectPipelineLog}
            onClearPipelineLog={onClearPipelineLog}
            onExportPipelineLog={onExportPipelineLog}
            onOpenExternal={onOpenExternal}
            isRunning={resultClass === "running"}
            isActive={activeTab === "pipeline"}
            stageRequest={stageRequest}
          />
        </TabsContent>
      ) : null}

      <TabsContent value="console" className="space-y-2" forceMount>
        <ConsoleOutputSection
          consoleText={consoleText}
          consoleHtmlModel={consoleHtmlModel}
          consoleTruncated={consoleTruncated}
          consoleMaxChars={consoleMaxChars}
          consoleError={consoleError}
          followLog={followLog}
          isRunning={resultClass === "running"}
          isActive={activeTab === "console"}
          onToggleFollowLog={onToggleFollowLog}
          onExportLogs={onExportLogs}
          onOpenExternal={onOpenExternal}
          sourceReferences={diagnostics.consoleReferences}
          onOpenDiagnosticSource={onOpenDiagnosticSource}
        />
      </TabsContent>

      {hasTests ? (
        <TabsContent value="tests" className="space-y-3" forceMount>
          <TestResultsSection
            isActive={activeTab === "tests"}
            request={testRequest}
            buildUrl={buildUrl}
            summary={testsSummary}
            results={testResults}
            coverageState={coverageState}
            onReloadWithLogs={onReloadTestResults}
            onOpenSource={onOpenTestSource}
          />
        </TabsContent>
      ) : null}
    </Tabs>
  );
}
