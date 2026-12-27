import * as vscode from "vscode";
import { parseWorkbenchDeepLinkText } from "../../extension/WorkbenchDeepLinks";
import {
  ComparisonBuildChangedError,
  type ComparisonHistoryCache,
  excludeComparisonRun,
  rememberComparisonRun
} from "../../history/BuildComparisonHistory";
import { resolveBuildReferenceUrl } from "../../jenkins/BuildReferenceParser";
import { withoutBrowserSignIn } from "../../jenkins/client/JenkinsAuthenticationScope";
import { displayEnvironment } from "../../jenkins/EnvironmentLabels";
import { JenkinsActionError, JenkinsRequestError } from "../../jenkins/errors";
import type { JenkinsDataService } from "../../jenkins/JenkinsDataService";
import type { JenkinsBuild, JenkinsBuildPermalink } from "../../jenkins/types";
import {
  buildActionUrl,
  comparisonJobIdentity,
  formatJobUrlLabel,
  resolveBuildMutationTarget
} from "../../jenkins/urls";
import type { PipelineNodeSelection } from "../../panels/BuildDetailsPanelLauncher";
import {
  isBuildQueueId,
  isBuildTimestamp,
  observeBuildSource
} from "../../shared/build/BuildCompletionEvidence";
import type { PickerFlow } from "../../ui/PickerFlow";
import type { BuildActionTarget, JenkinsJobTarget } from "../build/BuildCommandTargets";
import {
  classifyOpenBuildInput,
  resolvePastedReference,
  resolvePermalinkRun
} from "../build/BuildLinkHandlers";
import type { PaletteTargets } from "./PaletteTargets";

export function requireController(
  palette: PaletteTargets,
  environment: JenkinsJobTarget["environment"]
) {
  if (!palette.current(environment))
    throw new Error("The selected Jenkins environment changed. Select it again.");
}

export type PickedBuild = BuildActionTarget & { pipelineNodeSelection?: PipelineNodeSelection };

/** Preserve the configured endpoint and the source-run evidence separately from its human label. */
export function buildTarget(job: JenkinsJobTarget, run: JenkinsBuild): PickedBuild {
  return {
    environment: job.environment,
    buildUrl: run.url,
    buildNumber: run.number,
    jobUrl: job.jobUrl,
    jobNameHint: job.label,
    label: `${job.label} #${run.number} · ${displayEnvironment(job.environment)}`,
    isBuilding: run.building,
    result: run.result,
    ...(isBuildTimestamp(run.timestamp) && { timestamp: run.timestamp }),
    queueId: isBuildQueueId(run.queueId) ? run.queueId : undefined,
    sourceUrlKind: "configured"
  };
}

export async function readBuildNumber(
  palette: PaletteTargets,
  flow: PickerFlow,
  job: JenkinsJobTarget,
  before?: number,
  previous?: PickedBuild,
  comparisonJobUrl?: string,
  cache?: ComparisonHistoryCache
) {
  const prompt = `Enter a build number for ${job.label}`;
  const validate = (input: string) => {
    const reference = classifyOpenBuildInput(input);
    if (reference.kind !== "number") return "Enter a positive build number.";
    return baselineOrderError(reference.buildNumber, before);
  };
  if (comparisonJobUrl) {
    return flow.input("build-number", prompt, validate, undefined, async (text, signal) => {
      const reference = classifyOpenBuildInput(text);
      if (reference.kind !== "number") throw new Error("Enter a positive build number.");
      return readComparisonNumber(
        palette,
        job,
        comparisonJobUrl,
        reference.buildNumber,
        signal,
        before,
        cache
      );
    });
  }
  const value = await flow.input("build-number", prompt, validate);
  const reference = classifyOpenBuildInput(value);
  if (reference.kind !== "number") return flow.cancel();
  const number = reference.buildNumber;
  // Back can replay the accepted input while choosing a comparison baseline.
  if (previous?.buildNumber === number) return previous;
  return readNumberedBuild(palette, job, number, buildActionUrl(job.jobUrl, `${number}/`));
}

async function readNumberedBuild(
  palette: PaletteTargets,
  job: JenkinsJobTarget,
  number: number,
  url: string
) {
  requireController(palette, job.environment);
  const details = await verifiedDetails(palette.data, job, number, url);
  requireController(palette, job.environment);
  return buildTarget(job, { ...details, url });
}

class UnverifiedBuildError extends Error {}

export function isIneligibleRun(error: unknown) {
  return (
    error instanceof UnverifiedBuildError ||
    error instanceof ComparisonBuildChangedError ||
    ((error instanceof JenkinsActionError || error instanceof JenkinsRequestError) &&
      [403, 404, 410].includes(error.statusCode ?? 0)) ||
    (error instanceof JenkinsActionError && ["not_found", "forbidden"].includes(error.code))
  );
}

async function verifiedDetails(
  data: Pick<JenkinsDataService, "getBuildDetails">,
  job: JenkinsJobTarget,
  number: number,
  url: string,
  expectedQueueId?: number
) {
  const details = await data.getBuildDetails(job.environment, url, {
    statusOnly: true,
    bypassCache: true
  });
  // Queue identity is independent of whether Jenkins returned a final status.
  if (
    details.number === number &&
    isBuildQueueId(expectedQueueId) &&
    isBuildQueueId(details.queueId) &&
    details.queueId !== expectedQueueId
  )
    throw new ComparisonBuildChangedError(number);
  if (details.number !== number || (typeof details.building !== "boolean" && !details.result)) {
    throw new UnverifiedBuildError(
      `Jenkins could not verify ${job.label} #${number}. Select another build.`
    );
  }
  return details;
}

export async function verifyComparisonNumber(
  data: Pick<JenkinsDataService, "getBuildDetails">,
  job: JenkinsJobTarget,
  number: number,
  canonicalJobUrl = job.jobUrl,
  expectedQueueId?: number
): Promise<PickedBuild> {
  const url = buildActionUrl(job.jobUrl, `${number}/`);
  const details = await withoutBrowserSignIn(() =>
    verifiedDetails(data, job, number, url, expectedQueueId)
  );
  if (details.building === true)
    throw new UnverifiedBuildError(`Build #${number} is still running.`);
  if (details.building !== false || typeof details.result !== "string" || !details.result.trim())
    throw new UnverifiedBuildError(`Jenkins could not verify completion of build #${number}.`);
  const reported =
    details.url && resolveBuildMutationTarget(job.environment.url, details.url, number);
  if (!reported || reported.identity !== buildActionUrl(canonicalJobUrl, `${number}/`))
    throw new UnverifiedBuildError(
      `Jenkins could not verify the job and identity of build #${number}.`
    );
  return buildTarget(job, { ...details, url });
}

function baselineOrderError(number: number, before?: number) {
  if (before === number) return "The baseline and target identify the same build.";
  if (before !== undefined && number > before) return `Choose a build earlier than #${before}.`;
  return undefined;
}

/** Always request the selected job's trusted endpoint, never the pasted path. */
export async function readComparisonNumber(
  palette: PaletteTargets,
  job: JenkinsJobTarget,
  canonicalJobUrl: string,
  number: number,
  signal: AbortSignal,
  before?: number,
  cache?: ComparisonHistoryCache
) {
  const error = baselineOrderError(number, before);
  if (error) throw new Error(error);
  try {
    const build = await palette.history.run(
      { environment: job.environment, active: () => !signal.aborted },
      () => {
        requireController(palette, job.environment);
        return verifyComparisonNumber(
          palette.data,
          job,
          number,
          canonicalJobUrl,
          cache?.observations.get(number)?.queueId
        );
      }
    );
    requireController(palette, job.environment);
    if (!cache) return build;
    const previous = cache.observations.get(number);
    if (
      cache.conflicts?.has(number) &&
      isBuildQueueId(previous?.queueId) &&
      !isBuildQueueId(build.queueId)
    )
      throw new ComparisonBuildChangedError(number);
    const observed = rememberComparisonRun(cache, {
      number,
      url: build.buildUrl,
      queueId: build.queueId,
      timestamp: build.timestamp,
      building: build.isBuilding,
      result: build.result
    });
    cache.excluded?.delete(number);
    cache.conflicts?.delete(number);
    return buildTarget(job, observed);
  } catch (error) {
    if (!signal.aborted && isIneligibleRun(error))
      excludeComparisonRun(cache, number, error instanceof ComparisonBuildChangedError);
    throw error;
  }
}

function comparisonReference(text: string) {
  const link = parseWorkbenchDeepLinkText(text);
  if (link?.ok) {
    const scheme = new URL(text).protocol.slice(0, -1);
    if (!["vscode", "vscode-insiders", "cursor", "windsurf", vscode.env.uriScheme].includes(scheme))
      throw new Error("Unsupported editor URL scheme.");
    if (link.action !== "build") throw new Error("Paste a Workbench build link.");
  }
  const reference = classifyOpenBuildInput(text);
  if (reference.kind === "invalid") throw new Error(reference.message);
  if (reference.kind !== "url")
    throw new Error("Paste a Jenkins build URL or Workbench build link.");
  return reference.url;
}

export function readComparisonUrl(
  palette: PaletteTargets,
  flow: PickerFlow,
  job: JenkinsJobTarget,
  baselineFor?: BuildActionTarget,
  canonicalJobUrl = job.jobUrl,
  cache: ComparisonHistoryCache = { pages: new Map(), observations: new Map() }
) {
  return flow.input(
    "comparison-url",
    `Paste a Jenkins URL or Workbench build link for ${job.label}`,
    undefined,
    undefined,
    async (text, signal) => {
      const url = comparisonReference(text);
      requireController(palette, job.environment);
      const match = await palette.urls.resolveComparison(url, job.environment);
      if (!match || signal.aborted) return flow.cancel();
      requireController(palette, job.environment);
      const reference = resolveBuildReferenceUrl(url, match.environmentUrl);
      if (reference.kind === "invalid") throw new Error(reference.message);
      if (reference.kind !== "build" && reference.kind !== "permalink")
        throw new Error("Paste a numbered Jenkins build URL or a supported permalink.");
      // Jenkins may spell a matrix configuration literally on the verified
      // request route while its canonical identity uses an encoded segment.
      if (
        comparisonJobIdentity(match.environmentUrl, reference.jobUrl, "configured") !==
        canonicalJobUrl
      )
        throw new Error("The supplied build belongs to a different Jenkins job.");
      const pinned =
        reference.kind === "permalink"
          ? await palette.history.run(
              { environment: job.environment, active: () => !signal.aborted },
              () =>
                withoutBrowserSignIn(() =>
                  readPermalink(palette, job, reference.permalink, canonicalJobUrl, cache, signal)
                )
            )
          : undefined;
      if (signal.aborted) return flow.cancel();
      const number = reference.kind === "build" ? reference.buildNumber : pinned?.buildNumber;
      if (number === undefined) throw new Error("Jenkins could not identify the selected build.");
      return readComparisonNumber(
        palette,
        job,
        canonicalJobUrl,
        number,
        signal,
        baselineFor?.buildNumber,
        cache
      );
    }
  );
}

function recordPermalink(
  job: JenkinsJobTarget,
  build: JenkinsBuild,
  comparisonJobUrl?: string,
  cache?: ComparisonHistoryCache,
  signal?: AbortSignal
) {
  const { environment, jobUrl } = job;
  if (comparisonJobUrl && build.url) {
    const run = resolveBuildMutationTarget(environment.url, build.url, build.number);
    if (!run || run.identity !== buildActionUrl(comparisonJobUrl, `${build.number}/`))
      throw new Error("Jenkins returned a different build for this permalink.");
  }
  if (cache && !signal?.aborted)
    rememberComparisonRun(cache, { ...build, url: buildActionUrl(jobUrl, `${build.number}/`) });
}

export async function readPermalink(
  palette: PaletteTargets,
  job: JenkinsJobTarget,
  permalink: JenkinsBuildPermalink,
  comparisonJobUrl?: string,
  cache?: ComparisonHistoryCache,
  signal?: AbortSignal
) {
  const { environment, jobUrl } = job;
  requireController(palette, environment);
  const build = await palette.data.getBuildPermalink(environment, jobUrl, permalink);
  requireController(palette, environment);
  if (!build)
    throw new Error(
      `No ${permalink.replace(/([A-Z])/g, " $1").toLowerCase()} found for ${job.label}.`
    );
  recordPermalink(job, build, comparisonJobUrl, cache, signal);
  const { buildUrl, confirmed } = await resolvePermalinkRun(
    { dataService: palette.data },
    environment,
    jobUrl,
    build
  );
  requireController(palette, environment);
  if (!buildUrl) throw new Error("Jenkins did not identify a numbered build for this shortcut.");
  const target = buildTarget(job, { ...build, url: buildUrl });
  if (!confirmed) return target;
  const observed = observeBuildSource(target, {
    number: confirmed.buildNumber,
    queueId: confirmed.queueId,
    building: confirmed.completion ? false : undefined,
    result: confirmed.completion?.result
  });
  if (!observed) {
    if (!signal?.aborted) excludeComparisonRun(cache, build.number, true);
    throw new Error("The selected build changed. Choose another build.");
  }
  if (cache && !signal?.aborted)
    rememberComparisonRun(cache, {
      ...build,
      url: buildUrl,
      queueId: observed.queueId,
      building: observed.isBuilding,
      result: observed.result
    });
  return { ...target, ...observed };
}

/** Only navigation accepts a URL pointing to another job or controller. */
export async function readBuildUrl(
  palette: PaletteTargets,
  flow: PickerFlow
): Promise<PickedBuild> {
  const input = await flow.input(
    "build-url",
    "Paste a Jenkins build URL or Workbench link",
    (value) =>
      classifyOpenBuildInput(value).kind === "url"
        ? undefined
        : "Enter a Jenkins build URL or Workbench link."
  );
  const reference = classifyOpenBuildInput(input);
  if (reference.kind !== "url") return flow.cancel();
  const match = await palette.urls.resolve(reference.url);
  if (!match || flow.signal.aborted) return flow.cancel();
  requireController(palette, match.environment);
  const result = await resolvePastedReference({ dataService: palette.data }, reference.url, match);
  requireController(palette, match.environment);
  if (result.kind === "invalid") throw new Error(result.message);
  if (result.kind === "job")
    throw new Error("This URL identifies a job. Choose a numbered build or a permalink.");
  const { environment } = match;
  const job = {
    environment,
    jobUrl: result.jobUrl,
    label: formatJobUrlLabel(result.jobUrl, environment.url)
  };
  const target =
    result.kind === "permalink"
      ? await readPermalink(palette, job, result.permalink)
      : result.selectedRun
        ? buildTarget(job, {
            url: result.buildUrl,
            number: result.buildNumber,
            queueId: result.selectedRun.queueId,
            building: result.selectedRun.completion ? false : undefined,
            result: result.selectedRun.completion?.result
          })
        : await readNumberedBuild(palette, job, result.buildNumber, result.buildUrl);
  return { ...target, pipelineNodeSelection: reference.nodeSelection };
}
