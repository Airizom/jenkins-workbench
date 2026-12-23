import type * as React from "react";
import type {
  ArtifactAction,
  BuildDiagnosticsViewModel,
  BuildFailureArtifact,
  BuildFailureInsightsViewModel
} from "../../../shared/BuildDetailsContracts";
import { BuildFailureArtifactsCard } from "./buildFailure/BuildFailureArtifactsCard";
import { BuildFailureChangelogCard } from "./buildFailure/BuildFailureChangelogCard";
import { BuildFailureDiagnosticsCard } from "./buildFailure/BuildFailureDiagnosticsCard";
import { BuildFailureTestsSummaryCard } from "./buildFailure/BuildFailureTestsSummaryCard";
import {
  type InsightsVisibility,
  resolveInsightsVisibility
} from "./buildFailureInsightsVisibility";

const FAILURE_ANALYSIS_TITLE = "Failure analysis";
const BUILD_SUMMARY_TITLE = "Build summary";

const INSIGHT_GRID_CLASS = "grid grid-cols-[repeat(auto-fit,minmax(min(100%,18rem),1fr))] gap-3";

function InsightsGroup({
  id,
  title,
  action,
  children
}: {
  id: string;
  title: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <section aria-labelledby={id} className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <h2 id={id} className="text-base font-semibold">
          {title}
        </h2>
        {action}
      </div>
      <div className={INSIGHT_GRID_CLASS}>{children}</div>
    </section>
  );
}

function BuildSummaryGroup({
  insights,
  visibility,
  testsCard,
  onShowChanges,
  onShowArtifacts,
  onDownloadAllArtifacts,
  onArtifactAction
}: {
  insights: BuildFailureInsightsViewModel;
  visibility: InsightsVisibility;
  testsCard: React.ReactNode;
  onShowChanges?: () => void;
  onShowArtifacts?: () => void;
  onDownloadAllArtifacts: () => void;
  onArtifactAction: (action: ArtifactAction, artifact: BuildFailureArtifact) => void;
}): React.JSX.Element {
  return (
    <InsightsGroup id="build-details-build-summary" title={BUILD_SUMMARY_TITLE}>
      {visibility.hasChangelog ? (
        <BuildFailureChangelogCard
          partial={insights.inspection?.changesPartial}
          onShowAll={onShowChanges}
          items={insights.changelogItems}
          overflowCount={insights.changelogOverflow}
        />
      ) : null}
      {visibility.testsCardInAnalysis ? null : testsCard}
      {visibility.hasArtifacts ? (
        <BuildFailureArtifactsCard
          partial={insights.inspection?.artifactsPartial}
          onShowAll={onShowArtifacts}
          items={insights.artifacts}
          overflowCount={insights.artifactsOverflow}
          onDownloadAllArtifacts={onDownloadAllArtifacts}
          onArtifactAction={onArtifactAction}
        />
      ) : null}
    </InsightsGroup>
  );
}

type BuildFailureInsightsSectionProps = {
  resultClass?: string;
  analysisAction?: React.ReactNode;
  afterAnalysis?: React.ReactNode;
  insights: BuildFailureInsightsViewModel;
  diagnostics: BuildDiagnosticsViewModel;
  /** False when the overview already renders a test summary card above. */
  showTestsSummary: boolean;
  /** Whether a Tests tab exists for the tests card to point at. */
  hasTestsTab?: boolean;
  /** Jenkins reported counts but the case-level test report could not be loaded. */
  testReportUnavailable?: boolean;
  onShowChanges?: () => void;
  onShowArtifacts?: () => void;
  onDownloadAllArtifacts: () => void;
  onArtifactAction: (action: ArtifactAction, artifact: BuildFailureArtifact) => void;
  onOpenDiagnosticSource: (targetId: string) => void;
  onShowDiagnosticProblems: () => void;
  onConfigureBuildDiagnostics: () => void;
};

function TestsCard({
  visible,
  insights,
  hasTestsTab = true,
  testReportUnavailable = false
}: { visible: boolean } & Pick<
  BuildFailureInsightsSectionProps,
  "insights" | "hasTestsTab" | "testReportUnavailable"
>) {
  if (!visible) return null;
  return (
    <BuildFailureTestsSummaryCard
      summaryLabel={insights.testSummaryLabel}
      hasFailedTests={insights.hasFailedTests}
      hint={insights.testResultsHint}
      hasTestsTab={hasTestsTab}
      reportUnavailable={testReportUnavailable}
    />
  );
}

/**
 * Splits overview insights into a "Failure analysis" group (diagnostics, plus the failed
 * test summary when no richer test card is shown) that only appears when there is
 * something to analyze, and a stable "Build summary" group for changelog and artifacts.
 */
export function BuildFailureInsightsSection({
  resultClass = "neutral",
  analysisAction,
  afterAnalysis,
  insights,
  diagnostics,
  showTestsSummary,
  hasTestsTab,
  testReportUnavailable,
  onShowChanges,
  onShowArtifacts,
  onDownloadAllArtifacts,
  onArtifactAction,
  onOpenDiagnosticSource,
  onShowDiagnosticProblems,
  onConfigureBuildDiagnostics
}: BuildFailureInsightsSectionProps): React.JSX.Element | null {
  const visibility = resolveInsightsVisibility(
    resultClass,
    insights,
    diagnostics,
    showTestsSummary
  );

  if (!visibility.showAnalysis && !visibility.showSummary) {
    return null;
  }

  const testsCard = (
    <TestsCard
      visible={visibility.hasTests}
      insights={insights}
      hasTestsTab={hasTestsTab}
      testReportUnavailable={testReportUnavailable}
    />
  );
  return (
    <div className="space-y-3">
      {visibility.showAnalysis && (
        <InsightsGroup
          id="build-details-failure-analysis"
          title={FAILURE_ANALYSIS_TITLE}
          action={analysisAction}
        >
          <BuildFailureDiagnosticsCard
            diagnostics={diagnostics}
            onOpenSource={onOpenDiagnosticSource}
            onShowProblems={onShowDiagnosticProblems}
            onConfigure={onConfigureBuildDiagnostics}
          />
          {visibility.testsCardInAnalysis && testsCard}
        </InsightsGroup>
      )}
      {afterAnalysis}
      {visibility.showSummary && (
        <BuildSummaryGroup
          insights={insights}
          visibility={visibility}
          testsCard={testsCard}
          onShowChanges={onShowChanges}
          onShowArtifacts={onShowArtifacts}
          onDownloadAllArtifacts={onDownloadAllArtifacts}
          onArtifactAction={onArtifactAction}
        />
      )}
    </div>
  );
}
