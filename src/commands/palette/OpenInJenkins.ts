import { formatEnvironmentDisplayName } from "../../jenkins/EnvironmentLabels";
import type { JenkinsEnvironmentRef } from "../../jenkins/JenkinsEnvironmentRef";
import { decodeJenkinsJobName } from "../../jenkins/JenkinsJobNames";
import { ensureTrailingSlash, resolveExactJobUrlForEnvironment } from "../../jenkins/urls";
import { openExternalHttpUrlWithWarning } from "../../ui/OpenExternalUrl";
import type { PickerFlow } from "../../ui/PickerFlow";
import { pickQueue } from "./ActiveWork";
import { pickBuild } from "./BuildPicker";
import { requireController } from "./BuildReferences";
import { pickNode } from "./NodePicker";
import type { PaletteTargets } from "./PaletteTargets";

const kinds = [
  "Job or Pipeline",
  "Build",
  "Folder",
  "Multibranch Pipeline",
  "View",
  "Node",
  "Queue Item",
  "Environment"
] as const;

async function browseFolders(
  palette: PaletteTargets,
  flow: PickerFlow,
  environment: JenkinsEnvironmentRef
) {
  let parent: string | undefined;
  let label = formatEnvironmentDisplayName(environment);
  for (;;) {
    const folderUrl = parent;
    const chosen: { url: string; label: string; open: boolean } = await flow.pick(
      "folder",
      `Browse folders in ${label}`,
      async () => {
        requireController(palette, environment);
        const jobs = await palette.data.getJobCollection(environment, {
          scope: { kind: "root" },
          folderUrl
        });
        requireController(palette, environment);
        return [
          ...(folderUrl
            ? [
                {
                  label: "$(link-external) Open this folder",
                  detail: label,
                  value: { url: folderUrl, label, open: true }
                }
              ]
            : []),
          ...jobs.flatMap((job) => {
            if (job.kind !== "folder" && job.kind !== "multibranch") return [];
            const url = resolveExactJobUrlForEnvironment(environment.url, job.url, "comparison");
            const name = decodeJenkinsJobName(job.name);
            return url
              ? [
                  {
                    label: name,
                    description: job.kind,
                    value: { url, label: name, open: job.kind === "multibranch" }
                  }
                ]
              : [];
          })
        ];
      },
      "No Jenkins folders were found."
    );
    if (chosen.open) return chosen.url;
    parent = chosen.url;
    label += ` / ${chosen.label}`;
  }
}

async function selectUrl(palette: PaletteTargets, flow: PickerFlow) {
  const active = palette.activeBuild();
  if (active) return { environment: active.environment, url: active.buildUrl };
  const node = palette.activeNode();
  if (node) return { environment: node.environment, url: node.nodeUrl };
  const kind = await flow.pick("kind", "Choose what to open in Jenkins", async () =>
    kinds.map((value) => ({ label: value, value }))
  );
  switch (kind) {
    case "Build": {
      const target = await pickBuild(palette, flow, { allowUrl: true });
      return { environment: target.environment, url: target.buildUrl };
    }
    case "Job or Pipeline":
    case "Multibranch Pipeline": {
      const { entry, environment } = await palette.job(flow, {
        multibranch: kind === "Multibranch Pipeline"
      });
      return { environment, url: entry.url };
    }
    case "Node": {
      const target = await pickNode(palette, flow);
      return { environment: target.environment, url: target.nodeUrl };
    }
    case "Queue Item": {
      const { environment, taskUrl } = await pickQueue(palette, flow);
      return {
        environment,
        url:
          taskUrl &&
          (resolveExactJobUrlForEnvironment(environment.url, taskUrl, "comparison") ?? taskUrl)
      };
    }
    case "Folder": {
      const environment = await palette.environment(flow);
      return { environment, url: await browseFolders(palette, flow, environment) };
    }
    case "View": {
      const environment = await palette.environment(flow);
      const url = await flow.pick(
        "view",
        "Select a Jenkins view",
        async () => {
          requireController(palette, environment);
          const views = await palette.data.getViewsForEnvironment(environment);
          requireController(palette, environment);
          return views
            .filter((view) => view.url)
            .map((view) => ({
              label: view.name,
              description: formatEnvironmentDisplayName(environment),
              value: view.url
            }));
        },
        "No Jenkins views were found."
      );
      return { environment, url };
    }
    case "Environment": {
      const environment = await palette.environment(flow);
      return { environment, url: environment.url };
    }
  }
}

export async function openInJenkinsFromPalette(palette: PaletteTargets) {
  const url = await palette.run("Open in Jenkins", async (flow) => {
    const { environment, url } = await selectUrl(palette, flow);
    if (!url || !palette.current(environment))
      throw new Error("The selected Jenkins target is no longer available.");
    const base = ensureTrailingSlash(new URL(environment.url).href);
    const parsed = new URL(url, base);
    if (parsed.username || parsed.password || !ensureTrailingSlash(parsed.href).startsWith(base))
      throw new Error("This link does not belong to the configured Jenkins controller.");
    return parsed.href;
  });
  if (url) await openExternalHttpUrlWithWarning(url, { targetLabel: "Jenkins URL" });
}
