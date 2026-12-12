import { displayEnvironment } from "../../jenkins/EnvironmentLabels";
import { toJenkinsEnvironmentRef } from "../../jenkins/JenkinsEnvironmentRef";
import { decodeJenkinsJobName } from "../../jenkins/JenkinsJobNames";
import { parseJobUrl, resolveExactJobUrlForEnvironment } from "../../jenkins/urls";
import type { PickerFlow } from "../../ui/PickerFlow";
import type { BulkAction, BulkSelection } from "../bulk/BulkActionTargets";
import { pickQueueForCancellation, pickRunning } from "./ActiveWork";
import type { PaletteTargets } from "./PaletteTargets";

const titles: Record<BulkAction, string> = {
  stop: "Abort/Stop Build",
  terminate: "Terminate Build (Pipeline)",
  kill: "Kill Build (Pipeline)",
  cancel: "Cancel Queue Item",
  watch: "Watch Job",
  unwatch: "Unwatch Job",
  pin: "Pin Job",
  unpin: "Unpin Job"
};

/** Read stored rows directly, even when the server is offline or needs authentication.
 * Skip environments hidden in this workspace and retain every alias for local removal. */
async function storedJobs(palette: PaletteTargets, flow: PickerFlow, action: "unwatch" | "unpin") {
  const kind = action === "unwatch" ? "watched" : "pinned";
  return flow.many<BulkSelection>(
    action,
    `Select ${kind} jobs to ${action}`,
    async () => {
      const [environments, entries] = await Promise.all([
        palette.store.listEnvironmentsWithScope(),
        action === "unwatch" ? palette.watches.listWatchedJobs() : palette.pins.listPinnedJobs()
      ]);
      const jobs = new Map<string, Extract<BulkSelection, { picked: "job" }>["item"]>();
      for (const entry of entries) {
        const current = environments.find(
          (env) => env.scope === entry.scope && env.id === entry.environmentId
        );
        if (!current) continue;
        const environment = toJenkinsEnvironmentRef(current);
        const canonical =
          resolveExactJobUrlForEnvironment(environment.url, entry.jobUrl, "comparison") ??
          entry.jobUrl;
        const key = JSON.stringify([entry.scope, entry.environmentId, canonical]);
        const job = jobs.get(key);
        if (job) {
          job.aliases?.push(entry.jobUrl);
          continue;
        }
        const name =
          parseJobUrl(canonical, environment.url)?.fullPath.join(" / ") ??
          entry.jobName ??
          "Stored job";
        jobs.set(key, {
          environment,
          jobUrl: entry.jobUrl,
          jobKind: entry.jobKind,
          label: decodeJenkinsJobName(name),
          aliases: []
        });
      }
      return Array.from(jobs, ([id, item]) => ({
        id,
        label: item.label,
        description: displayEnvironment(item.environment),
        value: { picked: "job" as const, item }
      }));
    },
    `No ${kind} jobs were found.`
  );
}

export async function pickBulk(palette: PaletteTargets, action: BulkAction) {
  return palette.run<BulkSelection[]>(titles[action], async (flow) => {
    switch (action) {
      case "stop":
      case "terminate":
      case "kill":
        return (await pickRunning(palette, flow, action)).map((item) => ({
          picked: "build",
          item
        }));
      case "cancel":
        return (await pickQueueForCancellation(palette, flow)).map((item) => ({
          picked: "queue",
          item
        }));
      case "unwatch":
      case "unpin":
        return storedJobs(palette, flow, action);
      case "watch":
      case "pin": {
        const selected = await palette.jobs(flow, {
          filter: (entry) => entry.kind === "job" || entry.kind === "pipeline",
          placeholder: `Select jobs to ${action}`
        });
        return selected.map(({ entry, environment, aliases }) => ({
          picked: "job",
          item: {
            environment,
            jobUrl: entry.url,
            aliases,
            label: entry.name,
            jobKind: entry.kind === "pipeline" ? "pipeline" : "job"
          }
        }));
      }
    }
  });
}
