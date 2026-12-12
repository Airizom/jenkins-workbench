import { resolveStatusBadgeClass } from "../../../../../shared/TestStatusStyles";
import type { BuildTestsSummaryViewModel } from "../../../../shared/BuildDetailsContracts";
import { describeTestOutcome } from "../testResults/testResultsUtils";

export function describeTestsPill(
  summary: BuildTestsSummaryViewModel
): { label: string; className: string } | undefined {
  if (!summary.hasAnyResults || summary.totalCount === 0) {
    return undefined;
  }
  const outcome = describeTestOutcome(summary);
  return { label: outcome.countsLabel, className: resolveStatusBadgeClass(outcome.tone) };
}
