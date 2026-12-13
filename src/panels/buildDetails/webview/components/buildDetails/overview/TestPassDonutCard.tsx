import type * as React from "react";
import { ToneMetricCard } from "../../../../../shared/webview/components/ToneMetricCard";
import { Button } from "../../../../../shared/webview/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle
} from "../../../../../shared/webview/components/ui/card";
import { TestTubeIcon } from "../../../../../shared/webview/icons";
import type { BuildTestsSummaryViewModel } from "../../../../shared/BuildDetailsContracts";
import {
  describeTestOutcome,
  formatPassRate,
  getTestDistribution,
  type TestOutcomeSummary
} from "../testResults/testResultsUtils";

type TestPassDonutCardProps = {
  summary: BuildTestsSummaryViewModel;
  onShowTests?: () => void;
};
export function TestPassDonutCard({
  summary,
  onShowTests
}: TestPassDonutCardProps): React.JSX.Element {
  const distribution = getTestDistribution(summary);
  const outcome = describeTestOutcome(summary);
  const hasFailures = summary.failedCount > 0;

  return (
    <Card>
      <CardHeader className="flex-row items-center gap-2 pb-3">
        <TestTubeIcon className="h-4 w-4" />
        <CardTitle>Tests</CardTitle>
      </CardHeader>
      <CardContent className="pb-4">
        {summary.totalCount > 0 ? (
          <div className="flex flex-wrap items-center gap-4">
            {/* A handful of failures is a sliver on a green ring, so failed runs
             * lead with the count instead; clean runs show the pass-rate ring. */}
            {hasFailures ? null : (
              <TestPassDonut summary={summary} outcome={outcome} distribution={distribution} />
            )}
            <div className="flex min-w-[240px] flex-1 flex-col gap-3">
              {hasFailures ? (
                <p className="m-0 flex flex-wrap items-baseline gap-x-2">
                  <span className="text-lg font-semibold text-failure-foreground">
                    {summary.failedCount.toLocaleString()} failed
                  </span>
                  <span className="text-xs text-muted-foreground">
                    of {summary.totalCount.toLocaleString()} · {outcome.passRateLabel}
                  </span>
                </p>
              ) : null}
              <div className="grid grid-cols-3 gap-2">
                <ToneMetricCard label="Failed" value={summary.failedCount} tone="failed" showDot />
                <ToneMetricCard
                  label="Skipped"
                  value={summary.skippedCount}
                  tone="skipped"
                  showDot
                />
                <ToneMetricCard label="Passed" value={summary.passedCount} tone="passed" showDot />
              </div>
            </div>
          </div>
        ) : (
          <div className="rounded border border-border bg-muted-soft px-3 py-2 text-xs text-muted-foreground">
            {summary.summaryLabel}
          </div>
        )}
        {onShowTests ? (
          <Button
            variant="link"
            size="sm"
            className="mt-3 text-xs"
            onClick={onShowTests}
            title="Opens the Tests tab"
          >
            {hasFailures ? "View failed tests" : "View test results"}
          </Button>
        ) : null}
      </CardContent>
    </Card>
  );
}

/** Big number plus caption in the donut hole (the donut only renders for runs without failures). */
function describeDonutCenter(
  summary: BuildTestsSummaryViewModel,
  outcome: TestOutcomeSummary
): { value: string; caption: string; className: string } {
  if (outcome.passRate === undefined) {
    return {
      value: summary.skippedCount.toLocaleString(),
      caption: "skipped",
      className: "fill-foreground"
    };
  }
  return {
    value: `${formatPassRate(outcome.passRate, 0)}%`,
    caption: "passed",
    className: "fill-foreground"
  };
}

function TestPassDonut({
  summary,
  outcome,
  distribution
}: {
  summary: BuildTestsSummaryViewModel;
  outcome: TestOutcomeSummary;
  distribution: ReturnType<typeof getTestDistribution>;
}): React.JSX.Element {
  const { skippedPct, passedPct } = distribution;
  const segments = [
    { pct: passedPct, start: 0, className: "text-success" },
    { pct: skippedPct, start: passedPct, className: "text-warning" }
  ];
  const center = describeDonutCenter(summary, outcome);
  const label = `Tests ${outcome.passRateLabel.toLowerCase()}: ${summary.passedCount} passed, ${summary.skippedCount} skipped`;

  return (
    <svg viewBox="0 0 40 40" className="h-28 w-28 shrink-0" role="img" aria-label={label}>
      <circle
        cx="20"
        cy="20"
        r="16"
        fill="none"
        stroke="currentColor"
        strokeWidth="5"
        className="text-muted"
      />
      {segments.map((segment) =>
        segment.pct > 0 ? (
          <circle
            key={segment.className}
            cx="20"
            cy="20"
            r="16"
            fill="none"
            stroke="currentColor"
            strokeWidth="5"
            pathLength={100}
            strokeDasharray={`${segment.pct} ${100 - segment.pct}`}
            strokeDashoffset={-segment.start}
            className={`donut-segment ${segment.className}`}
            style={{ transform: "rotate(-90deg)", transformOrigin: "center" }}
          />
        ) : null
      )}
      <text
        x="20"
        y="18.5"
        textAnchor="middle"
        dominantBaseline="central"
        className={`${center.className} font-semibold`}
        style={{ fontSize: "9px" }}
      >
        {center.value}
      </text>
      <text
        x="20"
        y="25.5"
        textAnchor="middle"
        dominantBaseline="central"
        className="fill-muted-foreground"
        style={{ fontSize: "4px" }}
      >
        {center.caption}
      </text>
    </svg>
  );
}
