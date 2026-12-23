import type * as React from "react";
import { Button } from "../../../../../shared/webview/components/ui/button";
import { isAnalysisBuildResult } from "../../../../../shared/webview/lib/statusStyles";
import type {
  ArtifactAction,
  BuildDetailsCoverageStateViewModel,
  BuildDiagnosticsViewModel,
  BuildFailureArtifact,
  BuildFailureInsightsViewModel,
  BuildTestsSummaryViewModel,
  PipelineStageViewModel
} from "../../../../shared/BuildDetailsContracts";
import type { BuildDetailsTab } from "../../../hooks/useBuildDetailsTabs";
import { BuildFailureInsightsSection } from "../BuildFailureInsightsSection";
import { hasVisibleInsights } from "../buildFailureInsightsVisibility";
import type { TestDestination } from "../testResults/testResultsTypes";
import { CoverageGlanceCard } from "./CoverageGlanceCard";
import { OverviewSummaryCard } from "./OverviewSummaryCard";
import { RelatedBuildsSection, type RelatedBuildsSectionProps } from "./RelatedBuildsSection";
import { RunningProgressCard } from "./RunningProgressCard";
import { TestPassDonutCard } from "./TestPassDonutCard";

type OverviewTabProps = {
  trigger?: string;
  hasChanges?: boolean;
  hasArtifacts?: boolean;
  relatedBuilds?: RelatedBuildsSectionProps;
  resultLabel: string;
  resultClass: string;
  durationLabel: string;
  timestampLabel: string;
  hasPipelineStages: boolean;
  pipelineStages: PipelineStageViewModel[];
  consoleText: string;
  testsSummary: BuildTestsSummaryViewModel;
  coverageState: BuildDetailsCoverageStateViewModel;
  insights: BuildFailureInsightsViewModel;
  diagnostics: BuildDiagnosticsViewModel;
  hasTests: boolean;
  onNavigateTab: (tab: BuildDetailsTab, destination?: TestDestination) => void;
  onDownloadAllArtifacts: () => void;
  onArtifactAction: (action: ArtifactAction, artifact: BuildFailureArtifact) => void;
  onOpenDiagnosticSource: (targetId: string) => void;
  onShowDiagnosticProblems: () => void;
  onConfigureBuildDiagnostics: () => void;
};

function resolveOverviewLayout({
  resultClass,
  hasTests,
  testsSummary,
  coverageState,
  diagnostics,
  insights
}: OverviewTabProps) {
  const isRunning = resultClass === "running";
  const tests = hasTests && testsSummary.hasAnyResults ? testsSummary : undefined;
  // Coverage is fetched only once a build completes.
  const coverage = !isRunning && coverageState.status !== "disabled" ? coverageState : undefined;
  const hasFailures = Boolean(tests && tests.failedCount > 0);
  const prioritizeAnalysis =
    isAnalysisBuildResult(resultClass) && (diagnostics.items.length > 0 || !hasFailures);
  const showInsights = hasVisibleInsights(resultClass, insights, diagnostics, !tests);
  const showSummary = !isRunning && !tests && !coverage && !showInsights;
  return { isRunning, tests, coverage, hasFailures, prioritizeAnalysis, showInsights, showSummary };
}

function renderMetrics(
  { tests, coverage, hasFailures, prioritizeAnalysis }: ReturnType<typeof resolveOverviewLayout>,
  { hasTests, onNavigateTab }: OverviewTabProps
): React.JSX.Element | null {
  if (!tests && !coverage) return null;
  const showTests = () => onNavigateTab("tests", hasFailures ? "failed" : "all");
  const showCoverage = () => onNavigateTab("tests", "coverage");
  return (
    <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,22rem),1fr))]">
      {tests && (
        <TestPassDonutCard
          summary={tests}
          onShowTests={prioritizeAnalysis && hasFailures ? undefined : showTests}
        />
      )}
      {coverage && (
        <CoverageGlanceCard
          coverageState={coverage}
          onShowCoverage={hasTests ? showCoverage : undefined}
        />
      )}
    </div>
  );
}

function renderAnalysisAction(
  { hasFailures, prioritizeAnalysis }: ReturnType<typeof resolveOverviewLayout>,
  onNavigateTab: OverviewTabProps["onNavigateTab"]
): React.JSX.Element | null {
  if (!prioritizeAnalysis) return null;
  return (
    <Button
      variant="link"
      size="sm"
      className="text-xs"
      onClick={() => (hasFailures ? onNavigateTab("tests", "failed") : onNavigateTab("console"))}
    >
      {hasFailures ? "View failed tests" : "View console"}
    </Button>
  );
}

export function OverviewTab(props: OverviewTabProps): React.JSX.Element {
  const {
    relatedBuilds,
    resultLabel,
    resultClass,
    durationLabel,
    timestampLabel,
    hasPipelineStages,
    pipelineStages,
    consoleText,
    testsSummary,
    insights,
    diagnostics,
    hasTests,
    onNavigateTab,
    onDownloadAllArtifacts,
    onArtifactAction,
    onOpenDiagnosticSource,
    onShowDiagnosticProblems,
    onConfigureBuildDiagnostics
  } = props;
  const layout = resolveOverviewLayout(props);
  const metrics = renderMetrics(layout, props);
  return (
    <div className="space-y-3">
      {layout.isRunning ? (
        <RunningProgressCard
          pipelineStages={pipelineStages}
          consoleText={consoleText}
          hasPipelineStages={hasPipelineStages}
          onNavigateTab={onNavigateTab}
        />
      ) : null}
      {props.trigger ? (
        <div className="flex flex-wrap items-center gap-x-2 text-xs">
          <span className="text-muted-foreground">Trigger</span>
          <span className="line-clamp-2 min-w-0 wrap-anywhere">{props.trigger}</span>
          <Button
            variant="link"
            size="sm"
            className="h-auto p-0 text-xs"
            onClick={() => onNavigateTab("details")}
          >
            View details
          </Button>
        </div>
      ) : null}
      {layout.prioritizeAnalysis ? null : metrics}
      {layout.showInsights ? (
        <BuildFailureInsightsSection
          afterAnalysis={layout.prioritizeAnalysis ? metrics : null}
          analysisAction={renderAnalysisAction(layout, onNavigateTab)}
          resultClass={resultClass}
          insights={insights}
          diagnostics={diagnostics}
          showTestsSummary={!layout.tests}
          hasTestsTab={hasTests}
          testReportUnavailable={testsSummary.detailsUnavailable}
          onShowChanges={props.hasChanges ? () => onNavigateTab("changes") : undefined}
          onShowArtifacts={props.hasArtifacts ? () => onNavigateTab("artifacts") : undefined}
          onDownloadAllArtifacts={onDownloadAllArtifacts}
          onArtifactAction={onArtifactAction}
          onOpenDiagnosticSource={onOpenDiagnosticSource}
          onShowDiagnosticProblems={onShowDiagnosticProblems}
          onConfigureBuildDiagnostics={onConfigureBuildDiagnostics}
        />
      ) : null}
      {layout.showSummary ? (
        <OverviewSummaryCard
          resultLabel={resultLabel}
          resultClass={resultClass}
          durationLabel={durationLabel}
          timestampLabel={timestampLabel}
          hasPipelineStages={hasPipelineStages}
          onNavigateTab={onNavigateTab}
        />
      ) : null}
      {relatedBuilds ? <RelatedBuildsSection {...relatedBuilds} /> : null}
    </div>
  );
}
