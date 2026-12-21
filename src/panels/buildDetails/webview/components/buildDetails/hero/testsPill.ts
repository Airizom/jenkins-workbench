import { resolveStatusBadgeClass } from "../../../../../shared/TestStatusStyles";
import type { BuildTestsSummaryViewModel } from "../../../../shared/BuildDetailsContracts";
import { describeTestOutcome } from "../testResults/testResultsUtils";

export function describeTestsPill(
  summary: BuildTestsSummaryViewModel
): { label: string; compactLabel: string; className: string } | undefined {
  if (!summary.hasAnyResults || summary.totalCount === 0) {
    return undefined;
  }
  const outcome = describeTestOutcome(summary);
  const compactLabel = summary.failedCount
    ? `${summary.failedCount.toLocaleString()} failed`
    : `${summary.totalCount.toLocaleString()} ${summary.totalCount === 1 ? "test" : "tests"}`;
  return {
    label: outcome.countsLabel,
    compactLabel,
    className: resolveStatusBadgeClass(outcome.tone)
  };
}
