import { completionTime } from "../../history/HistoryAnalysis";
import type { JenkinsEnvironmentRef } from "../../jenkins/JenkinsEnvironmentRef";
import type { JenkinsBuildDetails } from "../../jenkins/types";
import { normalizeJenkinsUrlForComparison, resolveBuildMutationTarget } from "../../jenkins/urls";
import {
  isBuildQueueId,
  isBuildTimestamp,
  matchesSelectedRun
} from "../../shared/build/BuildCompletionEvidence";
import {
  BuildParameterHistory,
  type ParameterVetoes
} from "../../shared/build/BuildParameterHistory";
import {
  hasBuildParameters,
  type InspectionDefinitions,
  parameterDefinitionFailure,
  rememberBuildParameterVetoes
} from "../../shared/build/BuildParameterProtection";
import type { BuildInspectionBackend as BuildCompareBackend } from "../shared/backend/BuildInspectionBackend";
import { buildChangesetsSection } from "./BuildCompareChangesetsSection";
import {
  buildConsoleComparisonSection,
  createLoadingConsoleComparisonSection
} from "./BuildCompareConsoleDiff";
import { loadOptionalData } from "./BuildCompareLoadState";
import type { BuildCompareOptions, BuildCompareRunExpectations } from "./BuildCompareOptions";
import {
  BuildCompareParameterSession,
  buildParametersSection
} from "./BuildCompareParametersSection";
import { historyOwnerIdentity } from "./BuildCompareRestore";
import { buildBuildViewModel } from "./BuildCompareSectionShared";
import { buildStagesSection } from "./BuildCompareStagesSection";
import { buildTestsSection } from "./BuildCompareTestsSection";
import type { BuildCompareViewModel } from "./shared/BuildCompareContracts";
import { initialSourceModel } from "./shared/SourceChanges";

interface BuildCompareLoadOptions {
  parameterSession?: BuildCompareParameterSession;
  signal?: AbortSignal;
  getCompareOptions?: () => BuildCompareOptions;
  refreshDefinitions?: boolean;
  onVerifiedPair?: (baseline: JenkinsBuildDetails, target: JenkinsBuildDetails) => void;
  compareOptions: BuildCompareOptions;
  environment: JenkinsEnvironmentRef;
  expectedRuns?: BuildCompareRunExpectations;
  isCurrent?: () => boolean;
  baselineBuildUrl: string;
  targetBuildUrl: string;
  historyJobUrl?: string;
  authorizeHistoryOwner?: (owner: string) => Promise<boolean>;
}

function verifiedRun(
  environment: JenkinsEnvironmentRef,
  url: string,
  buildNumber: number,
  details: JenkinsBuildDetails
) {
  // History and restored comparisons can use Jenkins' advertised alias
  // outside the configured proxy mount. Preserve the reachable route.
  const configured = normalizeJenkinsUrlForComparison(url, environment.url).startsWith(
    normalizeJenkinsUrlForComparison(environment.url)
  );
  const requested = resolveBuildMutationTarget(
    environment.url,
    url,
    buildNumber,
    configured ? "configured" : "reported"
  );
  const reported =
    details.url && resolveBuildMutationTarget(environment.url, details.url, details.number);
  return requested &&
    reported &&
    reported.identity === requested.identity &&
    details.number === buildNumber
    ? requested
    : undefined;
}

export function matchesRunIdentity(
  environment: JenkinsEnvironmentRef,
  url: string,
  buildNumber: number,
  details: JenkinsBuildDetails
) {
  return !!verifiedRun(environment, url, buildNumber, details);
}

function pinnedTimestamp(previous?: number, observed?: number) {
  const timestamp = isBuildTimestamp(previous) ? previous : observed;
  return isBuildTimestamp(timestamp) ? { timestamp } : {};
}

type ExpectedRun = NonNullable<ReturnType<BuildCompareRunExpectations["get"]>>;

function matchesExpectedRun(expected: ExpectedRun, details: JenkinsBuildDetails) {
  if (
    isBuildTimestamp(expected.timestamp) &&
    isBuildTimestamp(details.timestamp) &&
    expected.timestamp !== details.timestamp
  )
    return false;
  if (expected.requireQueueId && details.queueId !== expected.queueId) return false;
  if (!expected.completion && (details.building !== false || !details.result?.trim())) return false;
  if (expected.savedResult !== undefined && details.result !== expected.savedResult) return false;
  return matchesSelectedRun(expected, details);
}

function pinRunEvidence(
  options: BuildCompareLoadOptions,
  url: string,
  expected: ExpectedRun,
  details: JenkinsBuildDetails
) {
  const hasQueue = isBuildQueueId(details.queueId);
  const conflict =
    hasQueue && isBuildQueueId(expected.queueId) && details.queueId !== expected.queueId;
  options.expectedRuns?.set(url, {
    ...expected,
    ...pinnedTimestamp(expected.timestamp, details.timestamp),
    queueId: expected.queueId ?? (hasQueue ? details.queueId : undefined),
    ...(conflict && { requireQueueId: true }),
    ...(!expected.completion?.result &&
      !expected.savedResult &&
      details.building === false &&
      details.result && { savedResult: details.result })
  });
}

// Restored cross-job pairs have a reauthorized job relationship but no
// trusted completion observations. Validate timing in the original direction.
async function verifyHistoryTiming(
  options: BuildCompareLoadOptions,
  historyJobUrl: string,
  baselineDetails: JenkinsBuildDetails,
  targetDetails: JenkinsBuildDetails
) {
  const ownerOf = (url: string, number: number) => {
    const run = resolveBuildMutationTarget(options.environment.url, url, number, "configured");
    if (!run) throw new Error("Jenkins could not verify the saved build.");
    return new URL("../", run.identity).href;
  };
  const targetJob = ownerOf(options.targetBuildUrl, targetDetails.number);
  const baselineJob = ownerOf(options.baselineBuildUrl, baselineDetails.number);
  const [branch, reference, otherJob] =
    targetJob === historyOwnerIdentity(options.environment.url, historyJobUrl, "reported")
      ? ([targetDetails, baselineDetails, baselineJob] as const)
      : ([baselineDetails, targetDetails, targetJob] as const);
  const precedes = (first: typeof branch, second: typeof branch) => {
    const completed = completionTime(first);
    return (
      completed !== undefined &&
      Number.isFinite(second.timestamp) &&
      completed <= (second.timestamp ?? 0)
    );
  };
  if (
    !precedes(reference, branch) &&
    !(precedes(branch, reference) && (await options.authorizeHistoryOwner?.(otherJob)))
  )
    throw new Error(
      "The saved baseline did not finish before the target started. Reopen Job History."
    );
}

interface InspectedRun {
  details: JenkinsBuildDetails;
  run: ReturnType<typeof verifiedRun>;
  protectedNames: ParameterVetoes;
}

async function loadParameters(
  backend: BuildCompareBackend,
  options: BuildCompareLoadOptions,
  baseline: InspectedRun,
  target: InspectedRun,
  session: BuildCompareParameterSession
) {
  const { environment, signal = new AbortController().signal } = options;
  const pending = new Map<string, Promise<InspectionDefinitions>>();
  function checkCurrent() {
    signal.throwIfAborted();
    if (options.isCurrent?.() === false)
      throw new Error("The Jenkins environment changed. Reopen the comparison.");
  }
  const side = async ({ details: { actions }, run, protectedNames }: InspectedRun) => {
    if (!run || !hasBuildParameters(actions))
      return { actions, definitions: undefined, protectedNames };
    const owner = new URL("../", run.identity).href;
    let read = pending.get(owner);
    if (!read) {
      const jobUrl = new URL("../", run.url).href;
      read = backend.inspection
        .getJobParameters(environment, jobUrl, { signal, bypassCache: options.refreshDefinitions })
        .catch(parameterDefinitionFailure);
      pending.set(owner, read);
    }
    const definitions = await read;
    checkCurrent();
    rememberBuildParameterVetoes(actions, protectedNames, definitions);
    return { actions, definitions, protectedNames };
  };
  checkCurrent();
  const [left, right] = await Promise.all([side(baseline), side(target)]);
  checkCurrent();
  return buildParametersSection(
    left,
    right,
    (options.getCompareOptions?.() ?? options.compareOptions).parameterRedaction,
    session
  );
}

export async function loadBuildCompareViewModel(
  backend: BuildCompareBackend,
  options: BuildCompareLoadOptions
): Promise<BuildCompareViewModel> {
  const session = options.parameterSession ?? new BuildCompareParameterSession();
  try {
    return await loadComparison(backend, options, session);
  } finally {
    if (!options.parameterSession) session.dispose();
  }
}

async function loadComparison(
  backend: BuildCompareBackend,
  options: BuildCompareLoadOptions,
  session: BuildCompareParameterSession
) {
  function retainParameterVetoes(
    run: InspectedRun["run"],
    details: JenkinsBuildDetails,
    expected?: ExpectedRun
  ): ParameterVetoes {
    if (!run || options.signal?.aborted || options.isCurrent?.() === false)
      return new Set<string>();
    const history = BuildParameterHistory.forService(backend.inspection ?? backend).retain(
      options.environment,
      {
        buildUrl: run.identity,
        queueId: isBuildQueueId(details.queueId) ? details.queueId : expected?.queueId,
        timestamp: isBuildTimestamp(details.timestamp) ? details.timestamp : expected?.timestamp
      }
    );
    const protectedNames = session.retain(history);
    rememberBuildParameterVetoes(details.actions, protectedNames);
    return protectedNames;
  }

  const loadDetails = async (url: string) => {
    const expected = options.expectedRuns?.get(url);
    const details = await backend.status.getBuildDetails(options.environment, url, {
      includeParameters: true,
      ...(expected && { bypassCache: true })
    });
    const run = verifiedRun(
      options.environment,
      url,
      expected?.buildNumber ?? details.number,
      details
    );
    if (expected) {
      // The panel stages a separate expectation map. Pin evidence as each
      // numbered read completes, even if its peer fails before Retry.
      if (run && options.isCurrent?.()) {
        pinRunEvidence(options, url, expected, details);
      }
      if (!run || !matchesExpectedRun(expected, details)) {
        throw new Error(
          `Jenkins returned a different or incomplete build for #${expected.buildNumber}. Reopen the comparison.`
        );
      }
    }
    const protectedNames = retainParameterVetoes(run, details, expected);
    return { details, run, protectedNames };
  };
  const loadPair = async () => {
    const [baseline, target] = await Promise.allSettled([
      loadDetails(options.baselineBuildUrl),
      loadDetails(options.targetBuildUrl)
    ]);
    if (baseline.status === "rejected") throw baseline.reason;
    if (target.status === "rejected") throw target.reason;
    return [baseline.value, target.value] as const;
  };
  const [
    [baselineRun, targetRun],
    baselineTestReport,
    targetTestReport,
    baselineWorkflowRun,
    targetWorkflowRun
  ] = await Promise.all([
    loadPair(),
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

  const baselineDetails = baselineRun.details;
  const targetDetails = targetRun.details;
  if (options.historyJobUrl && !options.expectedRuns?.get(options.targetBuildUrl)?.completion) {
    await verifyHistoryTiming(options, options.historyJobUrl, baselineDetails, targetDetails);
  }

  const parameters = await loadParameters(backend, options, baselineRun, targetRun, session);
  const model: BuildCompareViewModel = {
    title: "Build Compare",
    baseline: buildBuildViewModel("Baseline", baselineDetails),
    target: buildBuildViewModel("Target", targetDetails),
    tests: buildTestsSection(baselineTestReport, targetTestReport),
    parameters,
    source: initialSourceModel(),
    changesets: buildChangesetsSection(baselineDetails, targetDetails),
    stages: buildStagesSection(baselineWorkflowRun, targetWorkflowRun),
    console: createLoadingConsoleComparisonSection(),
    errors: []
  };

  // Capture original selection constraints before promoting partial details.
  options.onVerifiedPair?.(baselineDetails, targetDetails);

  // Only a successful, current pair establishes trusted completion.
  if (options.expectedRuns && options.isCurrent?.() !== false) {
    for (const [url, details] of [
      [options.baselineBuildUrl, baselineDetails],
      [options.targetBuildUrl, targetDetails]
    ] as const) {
      // Some launches have no previously recorded queue ID. The first
      // successful pair establishes them for refresh, swap and Open Details.
      const previous = options.expectedRuns.get(url);
      options.expectedRuns.set(url, {
        buildNumber: details.number,
        ...pinnedTimestamp(previous?.timestamp, details.timestamp),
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
