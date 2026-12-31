import * as vscode from "vscode";
import { displayEnvironment } from "../../jenkins/EnvironmentLabels";
import {
  type JenkinsEnvironmentRef,
  toJenkinsEnvironmentRef
} from "../../jenkins/JenkinsEnvironmentRef";
import { decodeJenkinsJobName } from "../../jenkins/JenkinsJobNames";
import { parseJobUrl } from "../../jenkins/urls";
import type { WatchedJobEntry } from "../../storage/JenkinsWatchStore";
import {
  WATCH_CATEGORIES,
  type WatchCategory,
  type WatchPreferences
} from "../../storage/WatchPreferences";
import type { WorkbenchTreeElement } from "../../tree/TreeItems";
import { jobKey } from "../../ui/JenkinsJobPicker";
import type { PickerFlow } from "../../ui/PickerFlow";
import { WATCH_CATEGORY_LABELS as labels } from "../../watch/WatchCategoryLabels";
import type { BulkCommandDependencies } from "../BulkCommand";
import { resolveBulkActionTargets } from "../bulk/BulkActionTargets";
import { createEnvironmentLookup, type PaletteTargets } from "../palette/PaletteTargets";

interface Target {
  environment: JenkinsEnvironmentRef;
  entries: WatchedJobEntry[];
}

async function watchChoices(palette: PaletteTargets, selected?: Set<string>) {
  const [environments, watches] = await Promise.all([
    palette.store.listEnvironmentsWithScope(),
    palette.watches.listWatchedJobs()
  ]);
  const lookup = createEnvironmentLookup(environments.map(toJenkinsEnvironmentRef));
  const jobs = new Map<string, Target>();
  for (const entry of watches) {
    const environment = lookup(entry);
    if (!environment) continue;
    const id = jobKey(environment, entry.jobUrl);
    if (selected && !selected.has(id)) continue;
    const existing = jobs.get(id);
    if (existing) existing.entries.push(entry);
    else jobs.set(id, { environment, entries: [entry] });
  }
  return Array.from(jobs, ([id, value]) => {
    const {
      environment,
      entries: [entry]
    } = value;
    const name =
      parseJobUrl(entry.jobUrl, environment.url)?.fullPath.join(" / ") ??
      entry.jobName ??
      "Stored job";
    return {
      id,
      label: decodeJenkinsJobName(name),
      description: displayEnvironment(environment),
      value
    };
  });
}

const presets: Record<string, WatchCategory[]> = {
  failures: ["failure"],
  recoveries: ["failure", "recovery"],
  all: ["failure", "unstable", "recovery", "success", "other"]
};

type Change = (current: WatchPreferences) => WatchPreferences;
async function pickChange(flow: PickerFlow, targets: Target[]): Promise<Change> {
  const single = targets.length === 1 ? targets[0].entries[0] : undefined;
  const setting = await flow.pick(
    "watch-settings",
    single
      ? `Configure notifications for ${single.jobName ?? "this job"}`
      : `Configure notifications for ${targets.length} watched jobs`,
    async () => [
      {
        label: "Inherit global settings",
        description: "Reset categories and clear mutes",
        value: "reset"
      },
      { label: "Failures only", value: "failures" },
      { label: "Failures and recoveries", value: "recoveries" },
      { label: "All completions", value: "all" },
      { label: "Custom notification categories...", value: "custom" },
      { label: "Mute temporarily...", value: "mute" },
      { label: "Mute indefinitely", value: "indefinite" },
      { label: "Resume notifications", description: "Keep configured categories", value: "resume" }
    ]
  );
  if (setting === "reset") return () => ({});
  if (setting === "resume") return ({ categories }) => ({ categories });
  if (setting === "indefinite") return (current) => ({ ...current, mutedUntil: "indefinite" });
  if (setting === "mute") {
    const minutes = await flow.pick("watch-duration", "Mute notifications for", async () => [
      { label: "30 minutes", value: 30 },
      { label: "1 hour", value: 60 },
      { label: "4 hours", value: 240 },
      { label: "Until tomorrow", description: "Next local midnight", value: 0 }
    ]);
    const mutedUntil = minutes ? Date.now() + minutes * 60_000 : new Date().setHours(24, 0, 0, 0);
    return (current) => ({ ...current, mutedUntil });
  }
  const categories =
    setting === "custom"
      ? await flow.many<WatchCategory>(
          "watch-categories",
          "Select the categories to allow, replacing the current selection",
          async () =>
            WATCH_CATEGORIES.map((value) => ({
              value,
              label: labels[value],
              description: single?.notifications?.categories?.includes(value)
                ? "Currently enabled"
                : undefined
            }))
        )
      : presets[setting];
  return (current) => ({ ...current, categories });
}

function isTreeRow(row: unknown) {
  return !!row && typeof row === "object" && !("picked" in row);
}

function isTreeSelection(selection: unknown) {
  return selection === undefined || (Array.isArray(selection) && selection.every(isTreeRow));
}
async function savePreferences(
  palette: PaletteTargets,
  result: { targets: Target[]; change: Change }
) {
  let failed = false;
  let changed = false;
  for (const { environment, entries } of result.targets) {
    for (const entry of entries) {
      try {
        if (!palette.current(environment)) {
          failed = true;
          continue;
        }
        const updated = await palette.watches.updatePreferences(entry, (current) => {
          if (!palette.current(environment)) throw new Error("Jenkins environment changed.");
          return result.change(current);
        });
        changed ||= updated;
      } catch {
        failed = true;
      }
    }
  }
  return { changed, failed };
}

export function configureWatchNotifications(
  { palette, treeBulkSelection }: BulkCommandDependencies,
  refresh?: () => void
) {
  return async (item?: WorkbenchTreeElement, selection?: readonly WorkbenchTreeElement[]) => {
    if (!palette) return;
    if (item !== undefined && !isTreeRow(item)) return;
    if (!isTreeSelection(selection)) return;
    const result = await palette.run("Configure Watch Notifications", async (flow) => {
      let targets: Target[];
      if (item !== undefined) {
        const selected = new Set<string>();
        for (const target of resolveBulkActionTargets(
          "unwatch",
          treeBulkSelection.resolve(item, selection)
        ).targets) {
          if (target.kind === "job" && palette.current(target.item.environment))
            selected.add(jobKey(target.item.environment, target.url));
        }
        targets = (await watchChoices(palette, selected)).map((row) => row.value);
        if (!targets.length) throw new Error("Select a watched job to configure notifications.");
      } else {
        targets = await flow.many(
          "watched-jobs",
          "Select watched jobs to configure",
          () => watchChoices(palette),
          "No watched jobs. Use Watch Job to add one."
        );
      }
      return { targets, change: await pickChange(flow, targets) };
    });
    if (!result) return;
    const { changed, failed } = await savePreferences(palette, result);
    if (changed) refresh?.();
    if (failed)
      void vscode.window.showWarningMessage(
        "Some watch notification settings could not be saved. Check the selected environments and try again."
      );
  };
}
