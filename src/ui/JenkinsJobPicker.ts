import * as vscode from "vscode";
import { getExtensionConfiguration, getJobSearchTuningOptions } from "../extension/ExtensionConfig";
import { displayEnvironment, formatEnvironmentDisplayName } from "../jenkins/EnvironmentLabels";
import {
  CancellationError,
  type JenkinsDataService,
  type JobSearchEntry
} from "../jenkins/JenkinsDataService";
import {
  type JenkinsEnvironmentRef,
  toJenkinsEnvironmentRef
} from "../jenkins/JenkinsEnvironmentRef";
import { decodeJenkinsJobName } from "../jenkins/JenkinsJobNames";
import {
  normalizeJenkinsUrlForComparison,
  resolveExactJobUrlForEnvironment
} from "../jenkins/urls";
import { forwardAbort } from "../shared/forwardAbort";
import type { JenkinsEnvironmentStore } from "../storage/JenkinsEnvironmentStore";
import { formatJobColor } from "../tree/formatters";
import { type Choice, PickerFlow, selectionError } from "./PickerFlow";

export interface JenkinsJobSelection {
  environment: JenkinsEnvironmentRef;
  entry: JobSearchEntry;
  aliases?: string[];
}

export interface JenkinsJobPickerOptions {
  filter?: (entry: JobSearchEntry, environment: JenkinsEnvironmentRef) => boolean;
  suggestion?: Promise<JenkinsJobSelection | undefined>;
  title?: string;
  placeholder?: string;
  noResultsMessage?: string;
  cancellationToken?: vscode.CancellationToken;
  multibranch?: boolean;
  discoveryBudget?: { reserveRequest: () => boolean; timeoutSeconds: number };
}

export interface JobHints {
  suggested: Map<string, string>;
  pinned: Set<string>;
  watched: Set<string>;
  aliases?: Map<string, string[]>;
}
export const JOB_PAGE_SIZE = 2000;
export type JobOption = JenkinsJobSelection | "more" | "retry";
const BATCH_SIZE = 50;

export function jobKey(environment: JenkinsEnvironmentRef, url: string): string {
  return JSON.stringify([
    environment.scope,
    environment.environmentId,
    resolveExactJobUrlForEnvironment(environment.url, url, "comparison") ??
      normalizeJenkinsUrlForComparison(url)
  ]);
}

export function jobLabel(entry: JobSearchEntry) {
  return entry.path.length
    ? entry.path.map((segment) => decodeJenkinsJobName(segment.name)).join(" / ")
    : decodeJenkinsJobName(entry.fullName);
}

type JobChoice = Choice<JenkinsJobSelection> &
  JenkinsJobSelection & { rank: number; priority: number; id: string };
type Search = {
  data: JenkinsDataService;
  environments: JenkinsEnvironmentRef[];
  options: JenkinsJobPickerOptions;
  hints?: JobHints;
  refresh: boolean;
  onError?: (message: string) => void;
  limit: number;
  publish: (items: Choice<JenkinsJobSelection>[]) => void;
  signal: AbortSignal;
};

/** The legacy Go to Job and editor replay callers share this streaming index with palette flows. */
export async function searchJobs({
  data,
  environments,
  options,
  hints,
  refresh: forceRefresh,
  onError,
  limit,
  publish,
  signal
}: Search) {
  const jobs = new Map<string, JobChoice>();
  const errors: string[] = [];
  const token = new vscode.CancellationTokenSource();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let published = false;
  let limited = false;
  const stop = () => {
    clearTimeout(timer);
    token.cancel();
    token.dispose();
  };
  signal.addEventListener("abort", stop, { once: true });
  const suggested = hints?.suggested ?? new Map<string, string>();
  const rows = () => {
    const sorted = [...jobs.values()].sort(
      (a, b) =>
        a.rank - b.rank ||
        a.priority - b.priority ||
        a.label.localeCompare(b.label) ||
        a.id.localeCompare(b.id)
    );
    const items: Choice<JenkinsJobSelection>[] = [];
    let rank = -1;
    for (const item of sorted) {
      if (hints && rank !== item.rank) {
        rank = item.rank;
        const label = [
          "Suggested",
          "Pinned",
          options.multibranch ? "Multibranch Pipelines" : "Jobs"
        ][rank];
        items.push({ label, kind: vscode.QuickPickItemKind.Separator });
      }
      items.push(item);
    }
    return items;
  };
  const refresh = () => {
    clearTimeout(timer);
    timer = undefined;
    published = true;
    if (!signal.aborted) publish(rows());
  };
  function jobChoice(
    environment: JenkinsEnvironmentRef,
    source: JobSearchEntry,
    id: string
  ): JobChoice {
    const reason = suggested.get(id);
    const pinned = hints?.pinned.has(id);
    const watched = hints?.watched.has(id);
    const status = formatJobColor(source.color) ?? "Unknown";
    const detail = [jobLabel(source), displayEnvironment(environment, " • ")].join(" • ");
    const value = { environment, entry: source, aliases: hints?.aliases?.get(id) };
    return {
      ...value,
      value,
      id,
      priority: reason === "Build Details" ? 0 : reason === "Current branch" ? 2 : 1,
      rank: reason ? 0 : pinned ? 1 : 2,
      label: decodeJenkinsJobName(source.name),
      description: [
        reason,
        pinned && "Pinned",
        watched && "Watched",
        !options.multibranch && status
      ]
        .filter(Boolean)
        .join(" • "),
      detail
    };
  }

  function updateJob(
    environment: JenkinsEnvironmentRef,
    entry: JobSearchEntry,
    suggestion: boolean
  ) {
    const id = jobKey(environment, entry.url);
    const old = jobs.get(id);
    if (old && !suggestion && old.entry === entry) return false;
    if (suggestion && !suggested.has(id)) suggested.set(id, hints ? "Current branch" : "Suggested");
    if (options.filter && !options.filter(entry, environment)) return false;
    const source = suggestion && old ? old.entry : entry;
    jobs.set(id, jobChoice(environment, source, id));
    return true;
  }

  function append(
    environment: JenkinsEnvironmentRef,
    entries: JobSearchEntry[],
    suggestion = false
  ) {
    if (signal.aborted) return;
    let changed = false;
    for (const entry of entries) {
      if (updateJob(environment, entry, suggestion)) changed = true;
    }
    if (!changed) return;
    if (!published || suggestion) refresh();
    else timer ??= setTimeout(refresh, 75);
  }
  const tuning = getJobSearchTuningOptions(getExtensionConfiguration());
  const suggest = options.suggestion
    ?.then((value) => {
      if (!value) return;
      const env = environments.find(
        (env) =>
          env.environmentId === value.environment.environmentId &&
          env.scope === value.environment.scope &&
          env.url === value.environment.url
      );
      if (env) append(env, [value.entry], true);
    })
    .catch(() => undefined);
  const budget = options.discoveryBudget;
  const deadline = budget && new AbortController();
  const detach = deadline && forwardAbort(signal, deadline);
  const timeout =
    deadline && budget && setTimeout(() => deadline.abort(), budget.timeoutSeconds * 1000);
  let exhausted = false;
  const search = async (environment: JenkinsEnvironmentRef) => {
    let count = 0;
    try {
      const args = {
        ...tuning,
        ...(budget &&
          deadline && {
            signal: deadline.signal,
            reserveRequest: () => {
              if (budget.reserveRequest()) return true;
              exhausted = true;
              return false;
            }
          }),
        ...(forceRefresh && { mode: "refresh" as const }),
        cancellation: token.token,
        maxResults: limit,
        batchSize: BATCH_SIZE
      };
      const stream = options.multibranch
        ? data.iterateMultibranchJobsForEnvironment(environment, args)
        : data.iterateJobsForEnvironment(environment, args);
      for await (const batch of stream) {
        if (signal.aborted) return;
        append(environment, batch);
        count += batch.length;
        if (count >= limit) limited = true;
      }
    } catch (error) {
      if (
        signal.aborted ||
        error instanceof CancellationError ||
        error instanceof vscode.CancellationError
      )
        return;
      errors.push(`${formatEnvironmentDisplayName(environment)} • ${selectionError(error)}`);
    }
  };
  try {
    await Promise.all([...environments.map(search), suggest]);
  } finally {
    clearTimeout(timeout);
    detach?.();
  }
  clearTimeout(timer);
  if (!signal.aborted && onError) errors.forEach(onError);
  const items = rows();
  const optionsRows: Choice<JobOption>[] = [...items];
  if (exhausted || deadline?.signal.aborted) {
    optionsRows.push({
      label: "$(warning) Incomplete job list — discovery limit reached.",
      alwaysShow: true
    });
    return optionsRows;
  }
  if (limited)
    optionsRows.push({
      label: "$(list-unordered) Load More Jobs…",
      description: `Search limited to ${limit} per environment`,
      value: "more",
      alwaysShow: true
    });
  if (errors.length)
    optionsRows.push({
      label: "$(refresh) Retry incomplete search",
      detail: errors.join(" • "),
      value: "retry",
      alwaysShow: true
    });
  return optionsRows;
}

export async function pickJenkinsJob(
  data: JenkinsDataService,
  store: JenkinsEnvironmentStore,
  options: JenkinsJobPickerOptions = {}
): Promise<JenkinsJobSelection | undefined> {
  const suggestion = options.suggestion?.catch(() => undefined);
  const environments = (await store.listEnvironmentsWithScope()).map(toJenkinsEnvironmentRef);
  if (options.cancellationToken?.isCancellationRequested) return;
  if (!environments.length) {
    void vscode.window.showInformationMessage("No Jenkins environments configured.");
    return;
  }
  const flow = new PickerFlow(options.title ?? "Jenkins: Go to Job");
  const listener = options.cancellationToken?.onCancellationRequested(() => flow.dispose());
  try {
    return await flow.run(async (flow) => {
      let limit = JOB_PAGE_SIZE;
      for (;;) {
        const selected = await flow.pick<JobOption>(
          `jobs:${limit}`,
          options.placeholder ?? "Search jobs across all Jenkins environments",
          async (signal, publish, refresh) => {
            const results = await searchJobs({
              data,
              environments,
              options: { ...options, suggestion },
              signal,
              publish,
              refresh,
              onError: (message) => void vscode.window.showWarningMessage(message),
              limit
            });
            if (!signal.aborted && !results.length)
              void vscode.window.showInformationMessage(
                options.noResultsMessage ?? "No jobs found with current search settings."
              );
            return results;
          },
          options.noResultsMessage
        );
        if (selected === "more") limit += JOB_PAGE_SIZE;
        else if (selected !== "retry") return selected;
      }
    });
  } finally {
    listener?.dispose();
    flow.dispose();
  }
}
