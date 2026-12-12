import * as vscode from "vscode";
import { formatOptionalLocaleTimestamp } from "../../formatters/DisplayFormatters";
import { isJobColorDisabled } from "../../formatters/JobColorFormatters";
import {
  baselineHints,
  ComparisonBuildChangedError,
  type ComparisonHistoryCache,
  ComparisonTargetChangedError,
  excludeComparisonRun,
  findComparisonBaselines,
  mergeBuildObservation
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
  readComparisonUrl,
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
  comparison?: boolean;
  recovery?: ComparisonHistoryCache;
  canonicalJobUrl?: string;
  baselineFor?: BuildActionTarget;
  observeTarget?: BuildActionGuard;
}

type Page = { builds: JenkinsBuild[]; more: boolean; incomplete: boolean; error?: string };
type Shortcut = { permalink: JenkinsBuildPermalink; resolved?: PickedBuild };
type Selection =
  | PickedBuild
  | Shortcut
  | { entry: "number"; resolved?: PickedBuild }
  | "url"
  | { page: Page };
type Row = Choice<Selection>;

// A single selection can visit the same job twice (target, then baseline).
// Re-evaluate each raw summary against the new role and its run evidence.
const comparisonPages = new WeakMap<
  PickerFlow,
  {
    key: string;
    active: () => boolean;
    cache: ComparisonHistoryCache;
  }
>();

export function comparisonCache(flow: PickerFlow) {
  const session = comparisonPages.get(flow);
  return session?.active() ? session.cache : undefined;
}

function pagesForJob(
  palette: PaletteTargets,
  flow: PickerFlow,
  job: JenkinsJobTarget,
  refresh: boolean,
  options: BuildPickerOptions
) {
  const { recovery, canonicalJobUrl } = options;
  const { environment, jobUrl } = job;
  const key = JSON.stringify([
    environment.scope,
    environment.environmentId,
    environment.url,
    canonicalJobUrl ?? jobUrl
  ]);
  const previous = comparisonPages.get(flow);
  if (previous?.key === key && previous.active()) {
    if (refresh) {
      previous.cache.pages.clear();
      previous.cache.predecessor = undefined;
    }
    return previous.cache;
  }
  const { active } = palette.history.guard({
    environment,
    active: () => !flow.signal.aborted && palette.current(environment)
  });
  const cache: ComparisonHistoryCache = (!refresh && !previous && recovery) || {
    pages: new Map(),
    observations: new Map()
  };
  comparisonPages.set(flow, { key, active, cache });
  return cache;
}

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
  signal: AbortSignal,
  cache?: ComparisonHistoryCache
): Promise<Page> {
  const { environment, jobUrl } = job;
  requireController(palette, environment);
  const request = { environment, active: () => !signal.aborted && palette.current(environment) };
  const baseline = options.baselineFor;
  if (baseline || options.comparison) {
    const page = await findComparisonBaselines(palette.data, palette.history, {
      ...request,
      jobUrl,
      canonicalJobUrl: options.canonicalJobUrl ?? jobUrl,
      targetNumber: baseline?.buildNumber,
      targetBuildUrl: baseline?.buildUrl,
      targetQueueId: baseline?.queueId,
      targetResult: baseline?.result,
      mode: "pick",
      observeTarget: (build) => request.active() && (options.observeTarget?.(build) ?? true),
      pageOffset: offset,
      cache,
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
  if (
    options.comparison ||
    options.baselineFor ||
    options.kept !== undefined ||
    options.result ||
    options.running
  )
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

function suggestions(
  palette: PaletteTargets,
  job: JenkinsJobTarget,
  options: BuildPickerOptions,
  builds: JenkinsBuild[]
) {
  if (options.baselineFor) return baselineHints(builds);
  const hints = options.comparison ? baselineHints(builds, true) : new Map<number, string>();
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
    hints.set(
      selected.buildNumber,
      [active ? "Build Details" : "Selected build", hints.get(selected.buildNumber)]
        .filter(Boolean)
        .join(" · ")
    );
  }
  return hints;
}

function manualChoices(options: BuildPickerOptions): Row[] {
  const rows: Row[] = [
    {
      label: "$(symbol-number) Enter Build Number…",
      value: { entry: "number" },
      alwaysShow: true
    }
  ];
  if (options.comparison || options.baselineFor)
    rows.push({ label: "$(link) Paste Build URL…", value: "url", alwaysShow: true });
  else if (options.allowUrl) rows.push({ label: "$(link) Open Build by URL…", value: "url" });
  return rows;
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
      description: formatBuildDescription(
        build,
        false,
        !!(options.comparison || options.baselineFor)
      ),
      detail,
      value: buildTarget(job, build)
    });
  }
  if (suggested.length)
    rows.push(separator(options.baselineFor ? "Suggested Baselines" : "Suggested"), ...suggested);
  if (recent.length) rows.push(separator("Recent Builds"), ...recent);
  rows.push(...pageOptions(options, page, offset));
  return rows;
}

function pageOptions(options: BuildPickerOptions, page: Page, offset: number): Row[] {
  const rows: Row[] = [];
  const bounded = page.more && offset + HISTORY_PAGE_SIZE >= HISTORY_SEARCH_LIMIT;
  rows.push(separator("More Options"));
  const notes = [];
  if (page.incomplete) notes.push("Incomplete build history");
  if (bounded) notes.push(`Search limited to the latest ${HISTORY_SEARCH_LIMIT} builds`);
  if (!notes.length && !page.builds.length)
    notes.push(page.more ? "No eligible builds on this page" : "No eligible builds found");
  if (page.more && !bounded)
    rows.push({ label: "$(ellipsis) Load More Builds…", value: { page }, alwaysShow: true });
  rows.push(...manualChoices(options));
  if (notes.length && !page.error) rows.push({ label: notes.join(" · "), alwaysShow: true });
  if (page.error)
    rows.push({
      label: "$(warning) Incomplete build history",
      detail: page.error,
      alwaysShow: true
    });
  return rows;
}

function mergePage(previous: Page, page: Page) {
  const runs = new Map(previous.builds.map((run) => [run.number, run]));
  for (const build of page.builds) {
    runs.set(build.number, mergeBuildObservation(runs.get(build.number), build));
  }
  page.builds = [...runs.values()].sort((a, b) => b.number - a.number);
  page.incomplete ||= previous.incomplete;
}

function invalidateChangedBuild(
  cache: ComparisonHistoryCache | undefined,
  number: number,
  offset: number
) {
  if (!cache) return;
  // Keep evidence from other pages and direct lookups through Back and recovery.
  excludeComparisonRun(cache, number, true);
  for (const [start, rows] of cache.pages) {
    if (start === offset || rows.some((row) => row?.number === number)) cache.pages.delete(start);
  }
  if (cache.predecessor?.previousBuild?.number === number) cache.predecessor = undefined;
}

function recoverPage(
  flow: PickerFlow,
  comparison: boolean,
  signal: AbortSignal,
  error: unknown,
  previous: Page | undefined,
  offset: number
): Page {
  if (signal.aborted) throw error;
  if (error instanceof ComparisonBuildChangedError) {
    if (!comparison) throw error;
    invalidateChangedBuild(comparisonCache(flow), error.buildNumber, offset);
  }
  if (error instanceof ComparisonTargetChangedError) {
    // Refreshing a page cannot restore a contradicted target.
    void vscode.window.showErrorMessage(selectionError(error));
    return flow.cancel();
  }
  // A controller may serve numbered runs but not the allBuilds projection.
  return {
    builds:
      error instanceof ComparisonBuildChangedError
        ? []
        : (previous?.builds ?? []).filter(
            (run) => !comparisonCache(flow)?.excluded?.has(run.number)
          ),
    more: false,
    incomplete: true,
    error: selectionError(error)
  };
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
  const comparison = !!(options.comparison || baseline);
  if (!baseline) flow.title += ` — ${context}`;
  const prompt = baseline
    ? `Choose an earlier completed baseline for #${baseline.buildNumber} — ${context}`
    : `Choose a build — ${context}`;
  let previous: Page | undefined;
  for (let offset = 0; offset < HISTORY_SEARCH_LIMIT; offset += HISTORY_PAGE_SIZE) {
    const selection: Selection = await flow.pick<Selection>(
      `${baseline ? "baseline" : "build"}-${offset}`,
      prompt,
      async (signal, publish, refresh) => {
        if (comparison) publish?.(manualChoices(options));
        let page: Page;
        try {
          page = await loadPage(
            palette,
            job,
            options,
            offset,
            signal,
            comparison ? pagesForJob(palette, flow, job, refresh, options) : undefined
          );
          if (previous) mergePage(previous, page);
          const excluded = comparisonCache(flow)?.excluded;
          if (excluded?.size) page.builds = page.builds.filter((run) => !excluded.has(run.number));
        } catch (error) {
          requireController(palette, environment);
          const fallback = recoverPage(flow, comparison, signal, error, previous, offset);
          return choices(palette, job, options, fallback, offset);
        }
        requireController(palette, environment);
        return choices(palette, job, options, page, offset);
      },
      undefined,
      comparison ? { continueFilter: offset > 0 } : undefined
    );
    requireController(palette, environment);
    if (selection !== "url" && "page" in selection) {
      previous = selection.page;
      continue;
    }
    return resolveSelection(palette, flow, job, options, selection);
  }
  return flow.cancel();
}

async function resolveSelection(
  palette: PaletteTargets,
  flow: PickerFlow,
  job: JenkinsJobTarget,
  options: BuildPickerOptions,
  selection: Exclude<Selection, { page: Page }>
): Promise<PickedBuild> {
  const { environment } = job;
  const comparisonJobUrl =
    options.comparison || options.baselineFor ? (options.canonicalJobUrl ?? job.jobUrl) : undefined;
  if (selection === "url")
    return comparisonJobUrl !== undefined
      ? readComparisonUrl(
          palette,
          flow,
          job,
          options.baselineFor,
          comparisonJobUrl,
          comparisonCache(flow)
        )
      : readBuildUrl(palette, flow);
  if ("buildUrl" in selection) return selection;
  let run: PickedBuild;
  if ("entry" in selection) {
    run = await readBuildNumber(
      palette,
      flow,
      job,
      options.baselineFor?.buildNumber,
      selection.resolved,
      comparisonJobUrl,
      comparisonCache(flow)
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
