import type { JenkinsEnvironmentRef } from "../../jenkins/JenkinsEnvironmentRef";
import { normalizeJenkinsUrlForComparison, resolveBuildMutationTarget } from "../../jenkins/urls";
import { isBuildQueueId, matchesSelectedRun } from "../../shared/build/BuildCompletionEvidence";
import type { BuildInspectionBackend as BuildCompareBackend } from "../shared/backend/BuildInspectionBackend";
import { buildChangesetsSection } from "./BuildCompareChangesetsSection";
import {
  buildConsoleComparisonSection,
  createLoadingConsoleComparisonSection
} from "./BuildCompareConsoleDiff";
import { loadOptionalData } from "./BuildCompareLoadState";
import type { BuildCompareOptions, BuildCompareRunExpectations } from "./BuildCompareOptions";
import { buildParametersSection } from "./BuildCompareParametersSection";
import { buildBuildViewModel } from "./BuildCompareSectionShared";
import { buildStagesSection } from "./BuildCompareStagesSection";
import { buildTestsSection } from "./BuildCompareTestsSection";
import type { BuildCompareViewModel } from "./shared/BuildCompareContracts";

interface BuildCompareLoadOptions {
  compareOptions: BuildCompareOptions;
  environment: JenkinsEnvironmentRef;
  expectedRuns?: BuildCompareRunExpectations;
  isCurrent?: () => boolean;
  baselineBuildUrl: string;
  targetBuildUrl: string;
}

export async function loadBuildCompareViewModel(
  backend: BuildCompareBackend,
  options: BuildCompareLoadOptions
): Promise<BuildCompareViewModel> {
  const loadDetails = async (url: string) => {
    const expected = options.expectedRuns?.get(url);
    const details = await backend.status.getBuildDetails(options.environment, url, {
      includeParameters: true,
      ...(expected && { bypassCache: true })
    });
    if (expected) {
      // History and restored comparisons can use Jenkins' advertised alias
      // outside the configured proxy mount. Preserve the reachable route.
      const configured = normalizeJenkinsUrlForComparison(url, options.environment.url).startsWith(
        normalizeJenkinsUrlForComparison(options.environment.url)
      );
      const requested = resolveBuildMutationTarget(
        options.environment.url,
        url,
        expected.buildNumber,
        configured ? "configured" : "reported"
      );
      const reported =
        details.url &&
        resolveBuildMutationTarget(options.environment.url, details.url, details.number);
      if (
        !requested ||
        !reported ||
        reported.identity !== requested.identity ||
        !matchesSelectedRun(expected, details)
      ) {
        throw new Error(
          `Jenkins returned a different or incomplete build for #${expected.buildNumber}. Reopen the comparison.`
        );
      }
    }
    return details;
  };
  const [
    baselineDetails,
    targetDetails,
    baselineTestReport,
    targetTestReport,
    baselineWorkflowRun,
    targetWorkflowRun
  ] = await Promise.all([
    loadDetails(options.baselineBuildUrl),
    loadDetails(options.targetBuildUrl),
    loadOptionalData(() =>
      backend.tests.getTestReport(options.environment, options.baselineBuildUrl)
    ),
    loadOptionalData(() =>
      backend.tests.getTestReport(options.environment, options.targetBuildUrl)
    ),
    loadOptionalData(() =>
      backend.status.getWorkflowRun(options.environment, options.baselineBuildUrl)
    ),
    loadOptionalData(() =>
      backend.status.getWorkflowRun(options.environment, options.targetBuildUrl)
    )
  ]);

  const model: BuildCompareViewModel = {
    title: "Build Compare",
    baseline: buildBuildViewModel("Baseline", baselineDetails),
    target: buildBuildViewModel("Target", targetDetails),
    tests: buildTestsSection(baselineTestReport, targetTestReport),
    parameters: buildParametersSection(
      baselineDetails,
      targetDetails,
      options.compareOptions.parameterRedaction
    ),
    changesets: buildChangesetsSection(baselineDetails, targetDetails),
    stages: buildStagesSection(baselineWorkflowRun, targetWorkflowRun),
    console: createLoadingConsoleComparisonSection(),
    errors: []
  };

  // Commit newly learned identity only for the successful, current pair. A
  // failed or superseded refresh must not change the last good comparison.
  if (options.expectedRuns && options.isCurrent?.() !== false) {
    for (const [url, details] of [
      [options.baselineBuildUrl, baselineDetails],
      [options.targetBuildUrl, targetDetails]
    ] as const) {
      // History and revived panels have no search expectations. The first
      // successful pair establishes them for refresh, swap and Open Details.
      const previous = options.expectedRuns.get(url);
      options.expectedRuns.set(url, {
        buildNumber: details.number,
        queueId: isBuildQueueId(details.queueId) ? details.queueId : previous?.queueId,
        completion:
          details.building === false
            ? { result: details.result ?? previous?.completion?.result }
            : previous?.completion
      });
    }
  }
  return model;
}

export function loadBuildCompareConsoleViewModel(
  backend: BuildCompareBackend,
  options: BuildCompareLoadOptions & { signal?: AbortSignal }
): Promise<BuildCompareViewModel["console"]> {
  return buildConsoleComparisonSection(
    backend,
    options.compareOptions.console,
    options.environment,
    options.baselineBuildUrl,
    options.targetBuildUrl,
    options.signal
  );
}
