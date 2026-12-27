import * as vscode from "vscode";
import {
  ComparisonBuildChangedError,
  type ComparisonHistoryCache,
  type ComparisonMode,
  ComparisonTargetChangedError,
  excludeComparisonRun,
  findComparisonBaselines,
  rememberComparisonRun
} from "../../history/BuildComparisonHistory";
import { HISTORY_SEARCH_LIMIT } from "../../history/HistoryService";

import { formatJobUrlLabel } from "../../jenkins/urls";
import type {
  BuildComparePanelLauncher,
  BuildComparePanelLaunchRequest
} from "../../panels/BuildComparePanelLauncher";
import { copyComparisonLink } from "../../services/links/ComparisonShareLinks";
import {
  type BuildActionGuard,
  isBuildTimestamp,
  observeBuildSource
} from "../../shared/build/BuildCompletionEvidence";
import { type PickerFlow, selectionError } from "../../ui/PickerFlow";
import { comparisonCache, pickBuild } from "../palette/BuildPicker";
import {
  buildTarget,
  isIneligibleRun,
  readComparisonNumber,
  requireController
} from "../palette/BuildReferences";
import { comparisonTargetPicker } from "../palette/BuildSelection";
import type { PaletteTargets } from "../palette/PaletteTargets";
import type { BuildActionTarget } from "./BuildCommandTargets";
import { comparisonPair, comparisonRun, comparisonSides } from "./BuildComparisonPair";

const CHOOSE_ANOTHER = "Choose Another Build…";
type Pair = BuildComparePanelLaunchRequest;

function reconcileRun(known: BuildActionTarget, candidate: BuildActionTarget) {
  const evidence = observeBuildSource(known, {
    number: candidate.buildNumber,
    queueId: candidate.queueId,
    building: candidate.isBuilding,
    result: candidate.result
  });
  return (
    evidence && { ...candidate, ...evidence, timestamp: known.timestamp ?? candidate.timestamp }
  );
}

/** A corrected input can still have supplied evidence about either side.
 * Never let a replayed picker answer bypass a later exclusion. */
function verifiedPair(
  baseline: BuildActionTarget,
  target: BuildActionTarget,
  cache?: ComparisonHistoryCache
) {
  const verify = (run: BuildActionTarget) => {
    const observed = cache?.observations.get(run.buildNumber);
    const evidence = observed && observeBuildSource(run, observed);
    if (cache?.excluded?.has(run.buildNumber) || (observed && !evidence))
      throw new ComparisonBuildChangedError(run.buildNumber);
    return { ...run, ...evidence, timestamp: run.timestamp ?? observed?.timestamp };
  };
  return comparisonPair(verify(baseline), verify(target));
}

function pickerJob(target: BuildActionTarget) {
  const { jobUrl, canonicalJobUrl } = comparisonRun(target);
  return {
    environment: target.environment,
    jobUrl,
    label: target.jobNameHint ?? formatJobUrlLabel(canonicalJobUrl, target.environment.url)
  };
}

function missingBaseline(
  mode: ComparisonMode,
  label: string,
  incomplete: boolean,
  bounded: boolean
) {
  const kind = mode === "successful" ? "successful" : mode === "failed" ? "failed" : "completed";
  if (incomplete)
    return `Jenkins returned incomplete history. An earlier ${kind} build for ${label} could not be verified.`;
  if (bounded)
    return `No earlier ${kind} build for ${label} was found within the latest ${HISTORY_SEARCH_LIMIT} builds. Older history was not searched.`;
  return `No earlier ${kind} build was found for ${label}.`;
}

/** Commands own launching. The panel only needs the selection service below. */
export class BuildComparisonWorkflow {
  constructor(
    private readonly selection: BuildComparisonSelection,
    private readonly launcher: Pick<BuildComparePanelLauncher, "show" | "beginSelection">
  ) {}

  async launch(pair: Pair) {
    this.selection.checkController(pair);
    await this.launcher.show(pair);
  }

  async open(
    target?: BuildActionTarget,
    mode: ComparisonMode = "pick",
    active: BuildActionGuard = () => true,
    signal?: AbortSignal
  ) {
    if (signal?.aborted || !active()) return;
    const intent = this.launcher.beginSelection();
    const cancel = () => intent.abort();
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      const pair = await this.selection.select(target, mode, active, intent.signal);
      if (pair && !intent.signal.aborted && active()) await this.launch(pair);
    } catch (error) {
      if (!intent.signal.aborted && active())
        void vscode.window.showErrorMessage(
          `Unable to open build comparison: ${selectionError(error)}`
        );
    } finally {
      signal?.removeEventListener("abort", cancel);
    }
  }
}

/** No launcher dependency. A selection only produces a verified candidate pair. */
export class BuildComparisonSelection {
  constructor(private readonly palette: PaletteTargets) {}

  checkController(pair: Pair) {
    requireController(this.palette, pair.environment);
  }

  async change(
    pair: Pair,
    action: "baseline" | "target" | "previous" | "successful",
    signal: AbortSignal
  ) {
    if (signal.aborted) return;
    const { baseline, target } = comparisonSides(pair);
    // Start with both committed runs, including any outside the history window.
    const cache: ComparisonHistoryCache = { pages: new Map(), observations: new Map() };
    for (const run of [baseline, target]) {
      rememberComparisonRun(cache, {
        number: run.buildNumber,
        url: run.buildUrl,
        queueId: run.queueId,
        timestamp: run.timestamp,
        building: run.isBuilding,
        result: run.result
      });
    }
    const next = await this.select(
      target,
      action === "baseline" || action === "target" ? "pick" : action,
      () => !signal.aborted,
      signal,
      action === "target" ? baseline : undefined,
      cache
    );
    if (!next || signal.aborted) return;
    // A numbered run that reappears on either side must still match the
    // committed evidence, even when the new summary omitted its queue ID.
    const sides = comparisonSides(next);
    const reconcile = (candidate: BuildActionTarget) => {
      const known = [baseline, target].find((side) => side.buildNumber === candidate.buildNumber);
      if (!known) return candidate;
      const merged = reconcileRun(known, candidate);
      if (!merged)
        throw new Error(`Build #${candidate.buildNumber} changed. Reopen the comparison.`);
      return merged;
    };
    return comparisonPair(reconcile(sides.baseline), reconcile(sides.target));
  }

  private async retainedBaseline(
    baseline: BuildActionTarget,
    cache: ComparisonHistoryCache | undefined,
    signal: AbortSignal
  ) {
    const { palette } = this;
    const { environment, buildNumber } = baseline;
    const job = pickerJob(baseline);
    try {
      const verified = await readComparisonNumber(
        palette,
        job,
        comparisonRun(baseline).canonicalJobUrl,
        buildNumber,
        signal,
        undefined,
        cache
      );
      const retained = reconcileRun(baseline, verified);
      if (retained) return retained;
    } catch (error) {
      if (signal?.aborted) return;
      requireController(palette, environment);
      if (!isIneligibleRun(error)) throw error;
    }
    excludeComparisonRun(cache, buildNumber);
    return undefined;
  }

  async copy(pair: Pair, signal: AbortSignal) {
    if (signal.aborted) return;
    comparisonSides(pair);
    requireController(this.palette, pair.environment);
    await copyComparisonLink(pair, signal, () => this.palette.current(pair.environment));
  }

  async select(
    initial: BuildActionTarget | undefined,
    mode: ComparisonMode,
    active: BuildActionGuard,
    signal?: AbortSignal,
    retain?: BuildActionTarget,
    seed?: ComparisonHistoryCache
  ): Promise<Pair | undefined> {
    const { palette } = this;
    if (initial) {
      requireController(palette, initial.environment);
      comparisonRun(initial);
    }
    const chooseSource = initial ? undefined : comparisonTargetPicker(palette);
    // Back replays the same object. Keep evidence learned from every page, including
    // when a later page fails and the user switches to manual entry.
    let accepted: ReturnType<typeof this.track> | undefined;
    let recovery = seed;
    if (initial && mode !== "pick") {
      accepted = this.track(initial, active, signal);
      recovery ??= { pages: new Map(), observations: new Map() };
      const result = await this.automatic(accepted, mode, recovery, signal);
      if (!signal?.aborted && active()) requireController(palette, initial.environment);
      if (result !== "pick") return result;
    }
    const title = retain ? "Change Target" : "Compare With Build";
    const pair = await palette.run(
      title,
      async (flow) => {
        let source = initial ?? (await chooseSource?.(flow));
        if (!source || !active()) return;
        if (retain) source = await this.pickReplacementTarget(flow, source, recovery);
        if (accepted?.source !== source) accepted = this.track(source, active, signal);
        const tracked = accepted;
        const target = tracked.current();
        if (!tracked.request.active()) return;
        const cache = () => comparisonCache(flow) ?? recovery;
        if (retain && retain.buildNumber < target.buildNumber) {
          const verified = await this.retainedBaseline(retain, cache(), flow.signal);
          if (!tracked.request.active()) return;
          if (verified) return verifiedPair(verified, tracked.current(), cache());
        }
        const job = pickerJob(target);
        flow.title = `Jenkins: ${retain ? "Choose Replacement Baseline" : "Compare With Build"} — ${job.label} #${target.buildNumber}`;
        const baseline = await pickBuild(
          palette,
          flow,
          {
            comparison: true,
            running: false,
            baselineFor: target,
            canonicalJobUrl: comparisonRun(target).canonicalJobUrl,
            recovery,
            observeTarget: tracked.observe
          },
          job
        );
        if (!tracked.request.active()) return;
        return verifiedPair(baseline, tracked.current(), cache());
      },
      signal
    );
    if (pair && accepted?.request.active()) return pair;
    return undefined;
  }

  private pickReplacementTarget(
    flow: PickerFlow,
    source: BuildActionTarget,
    recovery?: ComparisonHistoryCache
  ) {
    return pickBuild(
      this.palette,
      flow,
      {
        comparison: true,
        running: false,
        recovery,
        canonicalJobUrl: comparisonRun(source).canonicalJobUrl
      },
      pickerJob(source)
    );
  }

  private track(source: BuildActionTarget, active: BuildActionGuard, signal?: AbortSignal) {
    const environment = source.environment;
    const request = this.palette.history.guard({
      environment,
      active: () => !signal?.aborted && active() && this.palette.current(environment)
    });
    let target = source;
    const observe: BuildActionGuard = (observed) => {
      if (!request.active() || !active(observed)) return false;
      if (!observed) return true;
      const evidence = observeBuildSource(target, observed);
      if (!evidence) return false;
      target = {
        ...target,
        ...evidence,
        ...(isBuildTimestamp(observed.timestamp) &&
          !target.timestamp && { timestamp: observed.timestamp })
      };
      return true;
    };
    const current = () => ({
      ...target,
      queueId: active.evidence?.queueId ?? target.queueId,
      result: active.evidence?.result ?? target.result
    });
    return { source, request, observe, current };
  }

  private async automatic(
    tracked: ReturnType<typeof this.track>,
    mode: ComparisonMode,
    cache: ComparisonHistoryCache,
    signal?: AbortSignal
  ): Promise<Pair | "pick" | undefined> {
    const { request, observe, current } = tracked;
    const target = current();
    const { jobUrl, canonicalJobUrl, url } = comparisonRun(target);
    let choice: string | undefined;
    try {
      const result = await findComparisonBaselines(this.palette.data, this.palette.history, {
        ...request,
        cache,
        jobUrl,
        canonicalJobUrl,
        targetBuildUrl: url,
        targetNumber: target.buildNumber,
        targetQueueId: target.queueId,
        targetResult: target.result,
        observeTarget: observe,
        mode,
        signal
      });
      if (!request.active()) return;
      if (result.builds.length)
        return verifiedPair(buildTarget(pickerJob(target), result.builds[0]), current(), cache);
      choice = await vscode.window.showInformationMessage(
        missingBaseline(mode, target.label, result.incomplete, result.bounded),
        CHOOSE_ANOTHER
      );
    } catch (error) {
      if (!request.active()) return;
      if (error instanceof ComparisonTargetChangedError) throw error;
      if (error instanceof ComparisonBuildChangedError)
        excludeComparisonRun(cache, error.buildNumber, true);
      choice = await vscode.window.showErrorMessage(
        `Unable to search build history: ${selectionError(error)}`,
        CHOOSE_ANOTHER
      );
    }
    return choice === CHOOSE_ANOTHER && request.active() ? "pick" : undefined;
  }
}
