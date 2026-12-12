import * as vscode from "vscode";
import { formatOptionalLocaleTimestamp } from "../../formatters/DisplayFormatters";
import { isJobColorDisabled } from "../../formatters/JobColorFormatters";
import {
  ComparisonTargetChangedError,
  findComparisonBaselines
} from "../../history/BuildComparisonHistory";
import { HISTORY_PAGE_SIZE, HISTORY_SEARCH_LIMIT } from "../../history/HistoryService";
import { displayEnvironment } from "../../jenkins/EnvironmentLabels";
import type { JenkinsBuild, JenkinsBuildPermalink } from "../../jenkins/types";
import { buildActionUrl, resolveBuildMutationTarget } from "../../jenkins/urls";
import {
  type BuildActionGuard,
  observeBuildSource
} from "../../shared/build/BuildCompletionEvidence";
import { buildIcon, formatBuildDescription } from "../../tree/formatters";
import { BuildTreeItem } from "../../tree/TreeItems";
import { jobLabel } from "../../ui/JenkinsJobPicker";
import { type Choice, type PickerFlow, selectionError } from "../../ui/PickerFlow";
import {
  type BuildActionTarget,
  type JenkinsJobTarget,
  treeBuildActionTarget
} from "../build/BuildCommandTargets";
import { resolveLocalReplayJobSuggestion } from "../build/LocalReplayJobSuggestion";
import {
  buildTarget,
  type PickedBuild,
  readBuildNumber,
  readBuildUrl,
  readPermalink,
  requireController
} from "./BuildReferences";
import { verifyJob } from "./JobPicker";
import type { PaletteTargets } from "./PaletteTargets";

export interface BuildPickerOptions {
  running?: boolean;
  pipeline?: boolean;
  enabled?: boolean;
  kept?: boolean;
  result?: string;
  allowUrl?: boolean;
  sourceUri?: vscode.Uri;
  baselineFor?: BuildActionTarget;
  observeTarget?: BuildActionGuard;
}

type Page = { builds: JenkinsBuild[]; more: boolean; incomplete: boolean };
type Shortcut = { permalink: JenkinsBuildPermalink; resolved?: PickedBuild };
type Selection =
  | PickedBuild
  | Shortcut
  | { entry: "number"; resolved?: PickedBuild }
  | "url"
  | { page: Page };
type Row = Choice<Selection>;

export async function pickBuildJob(
  palette: PaletteTargets,
  flow: PickerFlow,
  options: BuildPickerOptions = {}
): Promise<JenkinsJobTarget> {
  const { entry, environment } = await palette.job(flow, {
    filter: (entry) =>
      (options.pipeline
        ? entry.kind === "pipeline"
        : entry.kind === "job" || entry.kind === "pipeline") &&
      (!options.enabled || (entry.buildable !== false && !isJobColorDisabled(entry.color))),
    suggestion: options.sourceUri
      ? resolveLocalReplayJobSuggestion(options.sourceUri, palette.branch)
      : undefined,
    noResultsMessage: options.pipeline
      ? "No eligible Pipelines were found."
      : "No eligible jobs were found."
  });
  if (options.enabled) await verifyJob(palette, { environment, entry }, "buildable");
  return { environment, jobUrl: entry.url, label: jobLabel(entry) };
}

function eligible(build: JenkinsBuild, options: BuildPickerOptions): boolean {
  if (options.running !== undefined && options.running !== build.building) return false;
  if (options.kept !== undefined && options.kept !== build.keepLog) return false;
  if (options.result && build.result !== options.result) return false;
  return (
    !options.baselineFor ||
    (build.number < options.baselineFor.buildNumber &&
      build.building === false &&
      !!build.result?.trim())
  );
}

async function loadPage(
  palette: PaletteTargets,
  job: JenkinsJobTarget,
  options: BuildPickerOptions,
  offset: number,
  signal: AbortSignal
): Promise<Page> {
  const { environment, jobUrl } = job;
  requireController(palette, environment);
  const request = { environment, active: () => !signal.aborted && palette.current(environment) };
  const baseline = options.baselineFor;
  if (baseline) {
    const page = await findComparisonBaselines(palette.data, palette.history, {
      ...request,
      jobUrl,
      canonicalJobUrl: jobUrl,
      targetNumber: baseline.buildNumber,
      targetQueueId: baseline.queueId,
      targetResult: baseline.result,
      mode: "pick",
      observeTarget: (build) => request.active() && (options.observeTarget?.(build) ?? true),
      pageOffset: offset,
      signal
    });
    return { builds: page.builds, more: page.bounded, incomplete: page.incomplete };
  }
  const entries = await palette.history.run(request, () =>
    palette.data.getBuildsForJob(environment, jobUrl, HISTORY_PAGE_SIZE, {
      detailLevel: "summary",
      signal,
      ...(offset > 0 && { offset, requireHistoryPage: true })
    })
  );
  if (!Array.isArray(entries) || entries.length > HISTORY_PAGE_SIZE)
    throw new Error("Jenkins returned an invalid build history page.");
  const builds = new Map<number, JenkinsBuild>();
  let incomplete = false;
  for (const entry of entries) {
    const run =
      typeof entry?.url === "string" &&
      resolveBuildMutationTarget(environment.url, entry.url, entry.number);
    if (!run || run.identity !== buildActionUrl(jobUrl, `${entry.number}/`)) {
      incomplete = true;
      continue;
    }
    if (eligible(entry, options)) builds.set(entry.number, { ...entry, url: run.url });
  }
  return {
    builds: [...builds.values()].sort((a, b) => b.number - a.number),
    more: entries.length === HISTORY_PAGE_SIZE,
    incomplete
  };
}

function separator(label: string): Row {
  return { label, kind: vscode.QuickPickItemKind.Separator };
}

function shortcuts(options: BuildPickerOptions): Row[] {
  if (options.baselineFor || options.kept !== undefined || options.result || options.running)
    return [];
  return [
    ...(options.running === false
      ? []
      : [{ label: "$(history) Latest Build", value: { permalink: "lastBuild" as const } }]),
    { label: "$(check) Latest Completed Build", value: { permalink: "lastCompletedBuild" } },
    { label: "$(pass) Last Successful Build", value: { permalink: "lastSuccessfulBuild" } },
    { label: "$(error) Last Failed Build", value: { permalink: "lastFailedBuild" } }
  ];
}

function baselineHints(builds: JenkinsBuild[], first: JenkinsBuild) {
  const hints = new Map<number, string>();
  hints.set(first.number, "Previous completed");
  const success = builds.find((build) => build.result === "SUCCESS");
  if (success)
    hints.set(
      success.number,
      success === first ? "Previous completed · Last successful" : "Last successful"
    );
  return hints;
}

function suggestions(
  palette: PaletteTargets,
  job: JenkinsJobTarget,
  options: BuildPickerOptions,
  builds: JenkinsBuild[]
) {
  const first = builds[0];
  if (options.baselineFor && first) return baselineHints(builds, first);
  const hints = new Map<number, string>();
  const item = palette.selection()[0];
  const active = palette.activeBuild();
  const selected =
    active ?? (item instanceof BuildTreeItem ? treeBuildActionTarget(item) : undefined);
  if (
    selected &&
    selected.environment.scope === job.environment.scope &&
    selected.environment.environmentId === job.environment.environmentId &&
    selected.jobUrl === job.jobUrl &&
    builds.some(
      (build) =>
        build.number === selected.buildNumber &&
        (!selected.queueId || selected.queueId === build.queueId)
    )
  ) {
    hints.set(selected.buildNumber, active ? "Build Details" : "Selected build");
  }
  return hints;
}

function choices(
  palette: PaletteTargets,
  job: JenkinsJobTarget,
  options: BuildPickerOptions,
  page: Page,
  offset: number
): Row[] {
  const rows: Row[] = [];
  const suggested = shortcuts(options);
  const recent: Row[] = [];
  const hints = suggestions(palette, job, options, page.builds);
  for (const build of page.builds) {
    const hint = hints.get(build.number);
    const detail = [hint, formatOptionalLocaleTimestamp(build.timestamp)]
      .filter(Boolean)
      .join(" · ");
    (hint ? suggested : recent).push({
      id: String(build.number),
      label: `$(${buildIcon(build).id}) #${build.number}`,
      description: formatBuildDescription(build),
      detail,
      value: buildTarget(job, build)
    });
  }
  if (suggested.length) rows.push(separator("Suggested"), ...suggested);
  if (recent.length) rows.push(separator("Recent Builds"), ...recent);
  const bounded = page.more && offset + HISTORY_PAGE_SIZE >= HISTORY_SEARCH_LIMIT;
  const note = page.incomplete
    ? "Some history entries could not be verified"
    : bounded
      ? `Latest ${HISTORY_SEARCH_LIMIT} builds searched`
      : !page.builds.length
        ? "No eligible builds found"
        : "More Options";
  rows.push(separator(note));
  if (page.more && !bounded)
    rows.push({ label: "$(ellipsis) Load More Builds…", value: { page }, alwaysShow: true });
  rows.push({
    label: "$(symbol-number) Enter Build Number…",
    value: { entry: "number" },
    alwaysShow: true
  });
  if (options.allowUrl) rows.push({ label: "$(link) Open Build by URL…", value: "url" });
  return rows;
}

function mergePage(previous: Page, page: Page) {
  const runs = new Map(previous.builds.map((run) => [run.number, run]));
  for (const build of page.builds) {
    const previousRun = runs.get(build.number);
    if (previousRun) {
      const evidence = observeBuildSource(
        {
          buildNumber: previousRun.number,
          isBuilding: previousRun.building,
          result: previousRun.result,
          queueId: previousRun.queueId
        },
        build
      );
      if (!evidence)
        throw new Error("A build changed while loading history. Refresh and select again.");
      runs.set(build.number, {
        ...build,
        queueId: evidence.queueId,
        building: evidence.isBuilding,
        result: evidence.result
      });
    } else runs.set(build.number, build);
  }
  page.builds = [...runs.values()].sort((a, b) => b.number - a.number);
  page.incomplete ||= previous.incomplete;
}

export async function pickBuild(
  palette: PaletteTargets,
  flow: PickerFlow,
  options: BuildPickerOptions = {},
  selectedJob?: JenkinsJobTarget
): Promise<PickedBuild> {
  const job = selectedJob ?? (await pickBuildJob(palette, flow, options));
  const { environment } = job;
  const context = `${job.label} · ${displayEnvironment(environment)}`;
  const baseline = options.baselineFor;
  if (!baseline) flow.title += ` — ${context}`;
  const prompt = baseline
    ? `Choose an earlier completed baseline for #${baseline.buildNumber} — ${context}`
    : `Choose a build — ${context}`;
  let previous: Page | undefined;
  for (let offset = 0; offset < HISTORY_SEARCH_LIMIT; offset += HISTORY_PAGE_SIZE) {
    const selection: Selection = await flow.pick<Selection>(
      `${baseline ? "baseline" : "build"}-${offset}`,
      prompt,
      async (signal) => {
        let page: Page;
        try {
          page = await loadPage(palette, job, options, offset, signal);
        } catch (error) {
          requireController(palette, environment);
          if (signal.aborted || error instanceof ComparisonTargetChangedError) throw error;
          // A controller may serve numbered runs but not the allBuilds projection.
          const fallback = { builds: previous?.builds ?? [], more: false, incomplete: true };
          const rows = choices(palette, job, options, fallback, offset);
          rows.push({
            label: "$(warning) Incomplete build history",
            detail: selectionError(error),
            alwaysShow: true
          });
          return rows;
        }
        requireController(palette, environment);
        if (previous) {
          mergePage(previous, page);
        }
        return choices(palette, job, options, page, offset);
      }
    );
    requireController(palette, environment);
    if (selection === "url") return readBuildUrl(palette, flow);
    if ("page" in selection) {
      previous = selection.page;
      continue;
    }
    if ("buildUrl" in selection) return selection;
    return resolveSelection(palette, flow, job, options, selection);
  }
  return flow.cancel();
}

async function resolveSelection(
  palette: PaletteTargets,
  flow: PickerFlow,
  job: JenkinsJobTarget,
  options: BuildPickerOptions,
  selection: Shortcut | { entry: "number"; resolved?: PickedBuild }
): Promise<PickedBuild> {
  const { environment } = job;
  let run: PickedBuild;
  if ("entry" in selection) {
    run = await readBuildNumber(
      palette,
      flow,
      job,
      options.baselineFor?.buildNumber,
      selection.resolved
    );
  } else {
    // Back can replay this answer after another step. A moving permalink
    // must still refer to the originally selected numbered run.
    selection.resolved ??= await readPermalink(palette, job, selection.permalink);
    run = selection.resolved;
  }
  requireController(palette, environment);
  if (options.kept === undefined) {
    if (
      !eligible(
        {
          url: run.buildUrl,
          number: run.buildNumber,
          building: run.isBuilding,
          result: run.result
        },
        options
      )
    )
      throw new Error(`${run.label} is not eligible for this action. Choose another build.`);
    selection.resolved = run;
    return run;
  }
  const state = await palette.data.getBuildManagementState(environment, run.buildUrl);
  requireController(palette, environment);
  if (!eligible({ ...state, url: run.buildUrl }, options) || state.number !== run.buildNumber) {
    throw new Error(`${run.label} is not eligible for this action. Choose another build.`);
  }
  const evidence = observeBuildSource(run, state);
  if (!evidence) throw new Error("The selected build changed. Choose another build.");
  selection.resolved = { ...run, ...evidence };
  return selection.resolved;
}
