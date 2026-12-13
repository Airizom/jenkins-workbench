import * as React from "react";
import { Button } from "../../../../shared/webview/components/ui/button";
import type {
  BuildDetailsCoverageStateViewModel,
  BuildTestCaseViewModel,
  BuildTestResultsViewModel,
  BuildTestsSummaryViewModel
} from "../../../shared/BuildDetailsContracts";
import { LoadingDot } from "./LoadingDot";
import {
  CoverageSection,
  TestResultsEmptyState,
  TestResultsList,
  TestResultsSummaryCard,
  TestResultsToolbar,
  useTestResultsView
} from "./testResults";
import type { TestDestination } from "./testResults/testResultsTypes";
export function TestResultsSection({
  isActive = true,
  request,
  buildUrl,
  summary,
  results,
  coverageState,
  onReloadWithLogs,
  onOpenSource
}: {
  isActive?: boolean;
  request?: { destination: TestDestination };
  buildUrl?: string;
  summary: BuildTestsSummaryViewModel;
  results: BuildTestResultsViewModel;
  coverageState: BuildDetailsCoverageStateViewModel;
  onReloadWithLogs: () => void;
  onOpenSource: (testCase: BuildTestCaseViewModel) => void;
}) {
  const testResultsView = useTestResultsView({
    buildUrl,
    results,
    failedCount: summary.failedCount
  });
  const resultsRef = React.useRef<HTMLElement>(null);
  const coverageRef = React.useRef<HTMLElement>(null);
  const lastRequest = React.useRef(request);
  const { setStatusFilter, setQuery } = testResultsView;
  React.useLayoutEffect(() => {
    if (!isActive || !request || request === lastRequest.current) return;
    lastRequest.current = request;
    const { destination } = request;
    if (destination !== "coverage") {
      setStatusFilter(destination);
      setQuery("");
    }
    // Wait for the tab to be visible and the filtered rows to be committed.
    const frame = requestAnimationFrame(() => {
      const target = destination === "coverage" ? coverageRef.current : resultsRef.current;
      if (!target?.getClientRects().length) return;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "start" });
    });
    return () => cancelAnimationFrame(frame);
  }, [isActive, request, setStatusFilter, setQuery]);

  const emptyState = renderTestResultsEmptyState(
    results,
    summary,
    testResultsView.filteredItems.length,
    testResultsView.clearFilters
  );

  return (
    <section className="space-y-3">
      <TestResultsSummaryCard summary={summary} />

      <TestResultsToolbar
        isActive={isActive}
        summary={summary}
        results={results}
        statusFilter={testResultsView.statusFilter}
        query={testResultsView.query}
        onStatusFilterChange={testResultsView.setStatusFilter}
        onQueryChange={testResultsView.setQuery}
        onReloadWithLogs={onReloadWithLogs}
      />

      {results.loading && !emptyState ? (
        <div role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
          <LoadingDot />
          Loading test output…
        </div>
      ) : null}

      <section ref={resultsRef} aria-label="Test cases" tabIndex={-1}>
        {emptyState ?? (
          <TestResultsList
            summary={summary}
            filteredItems={testResultsView.filteredItems}
            visibleItems={testResultsView.visibleItems}
            autoExpandIds={testResultsView.autoExpandIds}
            hasMore={testResultsView.hasMore}
            onShowMore={testResultsView.showMore}
            onOpenSource={onOpenSource}
          />
        )}
      </section>
      <CoverageSection ref={coverageRef} coverageState={coverageState} />
    </section>
  );
}

function renderTestResultsEmptyState(
  results: BuildTestResultsViewModel,
  summary: BuildTestsSummaryViewModel,
  filteredItemCount: number,
  onClearFilters: () => void
): React.JSX.Element | undefined {
  // Keep showing existing results while a reload (for example loading test
  // output) is in flight; the placeholder is only for the first load.
  if (results.loading && results.items.length === 0) {
    return (
      <TestResultsEmptyState
        icon="loading"
        title="Loading detailed test results"
        message="Fetching Jenkins case-level data for this build."
      />
    );
  }

  if (summary.detailsUnavailable) {
    return (
      <TestResultsEmptyState
        icon="info"
        title="Detailed results unavailable"
        message="Jenkins reported test counts for this build, but case-level results are unavailable."
      />
    );
  }

  if (!summary.hasAnyResults) {
    return (
      <TestResultsEmptyState
        icon="empty"
        title="No test results"
        message="This build did not report any tests."
      />
    );
  }

  if (filteredItemCount === 0) {
    return (
      <TestResultsEmptyState
        icon="search"
        title="No matching tests"
        message="Adjust the status filter or search query to see more results."
        action={
          <Button variant="secondary" size="sm" onClick={onClearFilters}>
            Clear filters
          </Button>
        }
      />
    );
  }

  return undefined;
}
