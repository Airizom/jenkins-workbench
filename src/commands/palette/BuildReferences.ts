import { displayEnvironment } from "../../jenkins/EnvironmentLabels";
import type { JenkinsBuild, JenkinsBuildPermalink } from "../../jenkins/types";
import { buildActionUrl, formatJobUrlLabel } from "../../jenkins/urls";
import type { PipelineNodeSelection } from "../../panels/BuildDetailsPanelLauncher";
import { isBuildQueueId, observeBuildSource } from "../../shared/build/BuildCompletionEvidence";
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
    queueId: isBuildQueueId(run.queueId) ? run.queueId : undefined,
    sourceUrlKind: "configured"
  };
}

export async function readBuildNumber(
  palette: PaletteTargets,
  flow: PickerFlow,
  job: JenkinsJobTarget,
  before?: number,
  previous?: PickedBuild
) {
  const value = await flow.input(
    "build-number",
    `Enter a build number for ${job.label}`,
    (input) => {
      const reference = classifyOpenBuildInput(input);
      if (reference.kind !== "number") return "Enter a positive build number.";
      if (before !== undefined && reference.buildNumber >= before)
        return `Choose a build earlier than #${before}.`;
      return undefined;
    }
  );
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
  const details = await palette.data.getBuildDetails(job.environment, url, {
    statusOnly: true,
    bypassCache: true
  });
  requireController(palette, job.environment);
  if (details.number !== number || (typeof details.building !== "boolean" && !details.result)) {
    throw new Error(`Jenkins could not verify ${job.label} #${number}. Select another build.`);
  }
  return buildTarget(job, { ...details, url });
}

export async function readPermalink(
  palette: PaletteTargets,
  job: JenkinsJobTarget,
  permalink: JenkinsBuildPermalink
) {
  const { environment, jobUrl } = job;
  requireController(palette, environment);
  const build = await palette.data.getBuildPermalink(environment, jobUrl, permalink);
  requireController(palette, environment);
  if (!build)
    throw new Error(
      `No ${permalink.replace(/([A-Z])/g, " $1").toLowerCase()} found for ${job.label}.`
    );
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
  if (!observed) throw new Error("The selected build changed. Choose another build.");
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
