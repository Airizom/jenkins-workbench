import { isJobColorDisabled } from "../../formatters/JobColorFormatters";
import { displayEnvironment } from "../../jenkins/EnvironmentLabels";
import { JenkinsRequestError } from "../../jenkins/errors";
import type { JobSearchEntry } from "../../jenkins/JenkinsDataService";
import { classifyJenkinsJob } from "../../jenkins/JenkinsJobKind";
import { decodeJenkinsJobName } from "../../jenkins/JenkinsJobNames";
import { parseJobUrl, resolveExactJobUrlForEnvironment } from "../../jenkins/urls";
import type { MultibranchScanTarget } from "../../services/multibranchScan/MultibranchScanState";
import type { JenkinsJobSelection } from "../../ui/JenkinsJobPicker";
import type { PickerFlow } from "../../ui/PickerFlow";
import type { JenkinsJobTarget } from "../build/BuildCommandTargets";
import type { PaletteTargets } from "./PaletteTargets";

export type JobStateFilter = "disabled" | "enabled" | "buildable";

export interface SelectedJob extends JenkinsJobTarget {
  name: string;
  verify: () => Promise<void>;
  current: () => boolean;
}

export function matchesState(
  { color, buildable }: Pick<JobSearchEntry, "color" | "buildable">,
  state?: JobStateFilter
) {
  if (state === "buildable") return buildable !== false && !isJobColorDisabled(color);

  return !state || (!!color && isJobColorDisabled(color) === (state === "disabled"));
}

function labelForJob({ environment, entry }: JenkinsJobSelection) {
  const path = parseJobUrl(entry.url, environment.url, "configured")?.fullPath;
  return path?.map(decodeJenkinsJobName).join(" / ") || entry.fullName;
}

/** Fetch only the chosen job after the last prompt, including a draft submitted later. */
export async function verifyJob(
  palette: PaletteTargets,
  selected: JenkinsJobSelection,
  state?: JobStateFilter
) {
  const { environment, entry } = selected;
  if (!palette.current(environment))
    throw new Error("The selected Jenkins environment changed. Select a job again.");
  const job = await palette.data.getJob(environment, entry.url);
  const url = resolveExactJobUrlForEnvironment(environment.url, job.url, "comparison");
  if (
    !palette.current(environment) ||
    !url ||
    url !== entry.url ||
    job.name !== entry.name ||
    classifyJenkinsJob(job) !== entry.kind ||
    !matchesState(job, state)
  ) {
    throw new Error(
      "The selected Jenkins job changed or is no longer eligible. Refresh and select it again."
    );
  }
}

export async function pickJobForAction(
  palette: PaletteTargets,
  flow: PickerFlow,
  state?: JobStateFilter
): Promise<SelectedJob> {
  const selected = await palette.job(flow, {
    filter: (entry) =>
      (entry.kind === "job" || entry.kind === "pipeline") && matchesState(entry, state),
    noResultsMessage: state
      ? `No ${state} jobs were found.`
      : "No eligible jobs or pipelines were found."
  });
  const { environment, entry } = selected;
  const label = `${labelForJob(selected)} (${displayEnvironment(environment)})`;
  return {
    environment,
    jobUrl: entry.url,
    aliases: selected.aliases,
    name: entry.name,
    current: () => palette.current(environment),
    label,
    verify: () => verifyJob(palette, selected, state)
  };
}

export async function pickMultibranch(
  palette: PaletteTargets,
  flow: PickerFlow,
  purpose: "scan" | "filter" | "browse" = "browse"
): Promise<MultibranchScanTarget> {
  const selected = await palette.job(flow, {
    multibranch: true,
    placeholder: "Select a multibranch folder",
    filter: (entry) => entry.kind === "multibranch",
    noResultsMessage: "No multibranch folders were found."
  });
  if (purpose === "scan") await verifyJob(palette, selected);
  // Local branch filters must use the same reported URL as the tree, even
  // when Jenkins advertises an internal host behind a reverse proxy.
  const reported = selected.entry.path.at(-1)?.url;
  return {
    environment: selected.environment,
    folderUrl: purpose === "filter" && reported ? reported : selected.entry.url,
    label: labelForJob(selected)
  };
}

export async function pickWorkspaceFile(palette: PaletteTargets, flow: PickerFlow) {
  const job = await palette.job(flow, {
    filter: (entry) => entry.kind === "job",
    placeholder: "Select a classic Jenkins job to browse its workspace",
    noResultsMessage:
      "No classic Jenkins jobs were found. Workspace browsing requires a classic job."
  });
  const {
    environment,
    entry: { url: jobUrl }
  } = job;
  let directory: string | undefined;
  for (;;) {
    const current = directory;
    const entry = await flow.pick(
      `workspace:${current ?? ""}`,
      `${displayEnvironment(environment)} · ${labelForJob(job)} / ${current ?? "Workspace"}`,
      async () => {
        if (!palette.current(environment))
          throw new Error("The selected Jenkins environment changed.");
        const entries = await palette.data
          .getWorkspaceEntries(environment, jobUrl, current)
          .catch((error: unknown) => {
            if (error instanceof JenkinsRequestError && error.statusCode === 404) {
              throw new Error(
                current
                  ? "This workspace directory no longer exists."
                  : "Jenkins did not expose a current workspace for this job."
              );
            }
            throw error;
          });
        return entries.map((item) => ({
          label: `${item.isDirectory ? "$(folder)" : "$(file)"} ${item.name}`,
          description: item.relativePath,
          value: item
        }));
      },
      current ? "This folder is empty." : "This job workspace is empty."
    );
    if (!palette.current(environment)) throw new Error("The selected Jenkins environment changed.");
    if (entry.isDirectory) directory = entry.relativePath;
    else return { environment, jobUrl, relativePath: entry.relativePath, fileName: entry.name };
  }
}
