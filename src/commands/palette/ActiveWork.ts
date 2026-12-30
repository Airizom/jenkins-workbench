import * as vscode from "vscode";
import { formatQueueDuration } from "../../formatters/DurationFormatters";
import { displayEnvironment } from "../../jenkins/EnvironmentLabels";
import type { JenkinsEnvironmentRef } from "../../jenkins/JenkinsEnvironmentRef";
import { decodeJenkinsJobName } from "../../jenkins/JenkinsJobNames";
import { parseJobUrl } from "../../jenkins/urls";
import { isBuildQueueId, matchesStopRun } from "../../shared/build/BuildCompletionEvidence";
import { runWithConcurrency } from "../../shared/concurrency";
import { QueueItemTreeItem } from "../../tree/TreeItems";
import { type JenkinsJobSelection, jobLabel } from "../../ui/JenkinsJobPicker";
import { handlePendingInputAction } from "../../ui/PendingInputActions";
import { type Choice, type PickerFlow, selectionError } from "../../ui/PickerFlow";
import type { BuildCommandRefreshHost } from "../build/BuildCommandTypes";
import type { QueueSelection } from "../bulk/BulkActionTargets";
import { withActionErrorMessage } from "../CommandUtils";
import {
  discoverRunning,
  type RunningAction,
  type RunningTarget,
  sameEnvironment,
  workMessage
} from "./ActiveDiscovery";
import { type PickedBuild, readBuildNumber } from "./BuildReferences";
import type { PaletteTargets } from "./PaletteTargets";

type Publish<T> = (choices: Choice<T>[]) => void;
type Collect<T> = (
  environment: JenkinsEnvironmentRef,
  emit: (item: Choice<T>) => void,
  warn: (message: string) => void
) => Promise<void>;

/** Keep successful controllers selectable when a peer is slow or unavailable. */
async function collect<T>(
  environments: JenkinsEnvironmentRef[],
  signal: AbortSignal,
  publish: Publish<T>,
  read: Collect<T>
) {
  const rows: Choice<T>[] = [];
  const warnings = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const render = () => [
    ...rows.filter((row) => row.value !== undefined),
    ...[...warnings].map((message) => ({ label: `$(warning) ${message}`, alwaysShow: true }))
  ];
  const emit = (item: Choice<T>) => {
    if (signal.aborted) return;
    rows.push(item);
    if (rows.length === 1) publish(render());
    else
      timer ??= setTimeout(() => {
        timer = undefined;
        if (!signal.aborted) publish(render());
      }, 75);
  };
  try {
    await runWithConcurrency(environments, 2, async (environment) => {
      if (signal.aborted) return;
      const warn = (message: string) =>
        warnings.add(`${displayEnvironment(environment)} · ${message}`);
      try {
        await read(environment, emit, warn);
      } catch (error) {
        if (!signal.aborted) warn(selectionError(error));
      }
    });
    return render();
  } finally {
    clearTimeout(timer);
  }
}

function queueLoader(palette: PaletteTargets, mode: "open" | "cancel" | "follow") {
  const selected = palette.selection().filter((item) => item instanceof QueueItemTreeItem);
  return async (signal: AbortSignal, publish: Publish<QueueSelection>) => {
    const environments = await palette.environments();
    return collect(environments, signal, publish, async (environment, emit) => {
      const entries = await palette.data.getQueueItems(environment);
      for (const { id: queueId, taskUrl, name, inQueueSince, reason } of entries) {
        if (signal.aborted) return;
        if (!isBuildQueueId(queueId) || (mode === "open" && !taskUrl)) continue;
        if (mode === "follow" && palette.tracker.isFollowingQueueItem(environment, queueId))
          continue;
        const suggested = selected.some(
          (item) => sameEnvironment(item.environment, environment) && item.queueId === queueId
        );
        const label = decodeJenkinsJobName(
          (taskUrl && parseJobUrl(taskUrl, environment.url)?.fullPath.join(" / ")) || name
        );
        const elapsed = formatQueueDuration(inQueueSince);
        emit({
          id: JSON.stringify([environment.scope, environment.environmentId, queueId]),
          label: `${label} · Queue #${queueId}`,
          description: [
            displayEnvironment(environment),
            elapsed && `Waiting ${elapsed}`,
            suggested ? "Selected" : undefined
          ]
            .filter(Boolean)
            .join(" · "),
          detail: workMessage(reason),
          value: { environment, taskUrl, label, queueId, inQueueSince }
        });
      }
    });
  };
}

export function pickQueue(
  palette: PaletteTargets,
  flow: PickerFlow,
  mode: "open" | "follow" = "open"
) {
  return flow.pick(
    "queue",
    "Select a queued item",
    queueLoader(palette, mode),
    "No eligible queued items were found."
  );
}

export function pickQueueForCancellation(palette: PaletteTargets, flow: PickerFlow) {
  return flow.many(
    "queue",
    "Select queued items to cancel",
    queueLoader(palette, "cancel"),
    "No queued items were found."
  );
}

const FIND_JOB = "job";
type RunChoice = RunningTarget | typeof FIND_JOB | { numberEntry: true; resolved?: PickedBuild };

function runningLoader(
  palette: PaletteTargets,
  action: RunningAction,
  queueIds: Map<string, number | null>,
  job?: JenkinsJobSelection,
  exact?: PickedBuild
) {
  return async (signal: AbortSignal, publish: Publish<RunChoice>) => {
    const environments = job ? [job.environment] : await palette.environments();
    const empty =
      action === "input"
        ? "No builds are awaiting input."
        : "No eligible running builds were found.";
    function choices(items: Choice<RunningTarget>[]): Choice<RunChoice>[] {
      const sorted = [...items].sort(
        (a, b) => Number(!!b.value?.suggested) - Number(!!a.value?.suggested)
      );
      if (exact || !environments.length) return sorted;
      if (job)
        return [
          ...sorted,
          {
            label: "$(symbol-number) Enter Build Number…",
            detail: sorted.length ? undefined : empty,
            alwaysShow: true,
            value: { numberEntry: true }
          }
        ];
      const missing = !sorted.some((choice) => choice.value);
      return [
        ...sorted,
        {
          label: "$(search) Find running builds by job…",
          detail: missing ? (items.length ? "Some runs could not be loaded." : empty) : undefined,
          value: FIND_JOB,
          alwaysShow: true
        }
      ];
    }
    const rows = await collect<RunningTarget>(
      environments,
      signal,
      (items) => publish(choices(items)),
      (env, emit, warn) =>
        discoverRunning(
          palette,
          env,
          action,
          signal,
          (item) => {
            const build = item.value;
            if (build)
              item.id = JSON.stringify([
                env.scope,
                env.environmentId,
                build.buildUrl,
                build.queueId
              ]);
            emit(item);
          },
          warn,
          job?.entry,
          exact,
          queueIds
        )
    );
    return choices(rows);
  };
}

function selectedRuns(palette: PaletteTargets, choices: RunChoice[]) {
  const builds = choices.filter(
    (choice): choice is RunningTarget => choice !== FIND_JOB && "buildUrl" in choice
  );
  if (!builds.length) return [];
  if (builds.length !== choices.length) throw new Error("Select builds or Find by Job separately.");
  if (builds.some((build) => !palette.current(build.environment)))
    throw new Error("The selected environment changed. Please try again.");
  return builds;
}

async function pickNumberedRun(
  palette: PaletteTargets,
  flow: PickerFlow,
  job: JenkinsJobSelection,
  choices: RunChoice[]
) {
  const choice = choices[0];
  if (choices.length !== 1 || choice === FIND_JOB || !("numberEntry" in choice))
    throw new Error("Choose Enter Build Number separately.");
  const label = jobLabel(job.entry);
  flow.title += ` — ${label} · ${displayEnvironment(job.environment)}`;
  choice.resolved = await readBuildNumber(
    palette,
    flow,
    { label, environment: job.environment, jobUrl: job.entry.url },
    undefined,
    choice.resolved
  );
  return choice.resolved;
}

// PickerFlow re-enters the callback on Back. Keep observations only for that flow.
const queueEvidence = new WeakMap<PickerFlow, Map<string, number | null>>();

export async function pickRunning(
  palette: PaletteTargets,
  flow: PickerFlow,
  action: RunningAction
): Promise<RunningTarget[]> {
  const queueIds = queueEvidence.get(flow) ?? new Map<string, number | null>();
  queueEvidence.set(flow, queueIds);
  const multiple = action !== "input" && action !== "follow";
  const empty =
    action === "input" ? "No builds are awaiting input." : "No eligible running builds were found.";
  const chooseRuns = async (key: string, load: ReturnType<typeof runningLoader>) => {
    return multiple
      ? await flow.many(key, "Select running builds", load, empty)
      : [
          await flow.pick(
            key,
            action === "input" ? "Select a build awaiting input" : "Select a running build",
            load,
            empty
          )
        ];
  };
  let job: JenkinsJobSelection | undefined;
  let exact: PickedBuild | undefined;
  for (;;) {
    const key = exact ? "numbered-run" : job ? "job-runs" : "runs";
    const load = runningLoader(palette, action, queueIds, job, exact);
    const choices = await chooseRuns(key, load);
    if (!choices.length) return flow.cancel();
    const builds = selectedRuns(palette, choices);
    if (builds.length) return builds;
    if (job) {
      exact = await pickNumberedRun(palette, flow, job, choices);
      continue;
    }
    job = await palette.job(flow, {
      filter: (entry) => action === "stop" || action === "follow" || entry.kind === "pipeline",
      placeholder: "Select a job to check its running builds"
    });
  }
}

export async function pickPendingInput(
  palette: PaletteTargets,
  refreshHost: BuildCommandRefreshHost,
  action: "approve" | "reject"
) {
  const selected = await palette.run(
    action === "approve" ? "Approve Input" : "Reject Input",
    async (flow) => {
      const [build] = await pickRunning(palette, flow, "input");
      const inputs = build.pending?.inputs ?? [];
      const idCounts = new Map<string, number>();
      for (const { id } of inputs) {
        if (id) idCounts.set(id, (idCounts.get(id) ?? 0) + 1);
      }
      const label = `${build.label} · ${displayEnvironment(build.environment)}`;
      const input = await flow.pick(
        "input",
        `Select the input to ${action} for ${label}`,
        async () =>
          inputs
            .filter(({ id }) => id && idCounts.get(id) === 1)
            .map((entry) => ({
              id: entry.id,
              label: workMessage(entry.message) ?? `Input ${entry.id}`,
              description: `Input ${entry.id} · ${label}`,
              value: entry
            })),
        "The selected input could not be identified. Go back and refresh the build."
      );
      return { build, input, label };
    }
  );
  if (!selected) return;
  const { build, input, label } = selected;
  const { environment, buildUrl } = build;
  await withActionErrorMessage("Unable to verify pending input", async () => {
    const current = () => palette.current(environment);
    if (!current()) throw new Error("The selected environment changed.");
    const beforeSubmit = async () => {
      if (!current()) return false;
      const summary = await palette.pending.refreshSummary(environment, buildUrl);
      const matching = summary.inputs?.filter((entry) => entry.id === input.id) ?? [];
      if (matching.length !== 1 || matching[0].signature !== input.signature || !current())
        return false;
      return true;
    };
    await handlePendingInputAction({
      dataService: palette.data,
      environment,
      buildUrl,
      label,
      action,
      inputId: input.id,
      run: build,
      isCurrent: current,
      refreshSelection: beforeSubmit,
      onRefresh: () => {
        refreshHost.fullEnvironmentRefresh({ environmentId: environment.environmentId });
      }
    });
  });
}

export async function pickFollow(palette: PaletteTargets, kind: "build" | "queue") {
  if (kind === "queue") {
    const selected = await palette.run("Follow Queue Item", (flow) =>
      pickQueue(palette, flow, "follow")
    );
    if (
      selected &&
      palette.current(selected.environment) &&
      !palette.tracker.isFollowingQueueItem(selected.environment, selected.queueId)
    ) {
      palette.tracker.followQueueItem(selected);
    }
    return;
  }
  const builds = await palette.run("Follow This Build", (flow) =>
    pickRunning(palette, flow, "follow")
  );
  const build = builds?.[0];
  if (!build || !palette.current(build.environment)) return;
  await withActionErrorMessage("Unable to follow build", async () => {
    const status = await palette.data.getBuildStopState(build.environment, build.buildUrl);
    if (!palette.current(build.environment) || !status.building || !matchesStopRun(build, status)) {
      void vscode.window.showInformationMessage(
        "The selected build changed or is no longer running."
      );
      return;
    }
    const verified = {
      ...build,
      queueId: isBuildQueueId(status.queueId) ? status.queueId : build.queueId
    };
    if (palette.tracker.getObservedBuildState(verified) === "available")
      palette.tracker.follow(verified, "configured");
  });
}
