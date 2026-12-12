import { withoutBrowserSignIn } from "../../jenkins/client/JenkinsAuthenticationScope";
import { displayEnvironment } from "../../jenkins/EnvironmentLabels";
import { resolveExactJobUrlForEnvironment } from "../../jenkins/urls";
import type { BuildActionGuard } from "../../shared/build/BuildCompletionEvidence";
import type { BuildTreeItem } from "../../tree/TreeItems";
import type { ArtifactActionHandler, ArtifactActionRequest } from "../../ui/ArtifactActionHandler";
import type { PickerFlow } from "../../ui/PickerFlow";

import { type BuildPickerOptions, pickBuild } from "./BuildPicker";
import { type PickedBuild, requireController } from "./BuildReferences";
import type { PaletteTargets } from "./PaletteTargets";

/** A supplied argument belongs exclusively to the original caller. Never substitute a different target for it. */
export function buildHandler(
  palette: PaletteTargets | undefined,
  title: string,
  options: BuildPickerOptions,
  tree: (item?: BuildTreeItem) => Promise<void>,
  execute: (target: PickedBuild, current: BuildActionGuard) => Promise<unknown>
) {
  return async (item?: BuildTreeItem) => {
    if (item !== undefined || !palette) return tree(item);
    const target = await palette.run(title, (flow) => pickBuild(palette, flow, options));
    if (!target) return;
    const current = () => palette.current(target.environment);
    if (current()) await execute(target, current);
  };
}

export function comparisonTargetPicker(palette: PaletteTargets) {
  const active = palette.activeBuild();
  const activeJob =
    active?.isBuilding === false &&
    active.jobUrl &&
    resolveExactJobUrlForEnvironment(
      active.environment.url,
      active.jobUrl,
      "comparison",
      "configured"
    );
  const activeChoice = active && activeJob ? { ...active, jobUrl: activeJob } : undefined;
  return async (flow: PickerFlow) => {
    const selected =
      activeJob && active
        ? await flow.pick("compare-source", "Choose the completed build to compare", async () => [
            {
              label: `Build Details · ${active.jobNameHint ?? active.label} #${active.buildNumber}`,
              description: displayEnvironment(active.environment),
              value: "active"
            },
            { label: "Select Another Job or Build…", value: "choose" }
          ])
        : undefined;
    return selected === "active" && activeChoice
      ? activeChoice
      : await withoutBrowserSignIn(() =>
          pickBuild(palette, flow, { running: false, comparison: true })
        );
  };
}

const artifactTitles = {
  preview: "Preview Artifact",
  download: "Download Artifact",
  downloadAll: "Download All Artifacts as ZIP"
};

export async function artifactFromPalette(
  palette: PaletteTargets,
  handler: ArtifactActionHandler,
  action: ArtifactActionRequest["action"]
) {
  const request = await palette.run<ArtifactActionRequest>(artifactTitles[action], async (flow) => {
    const target = await pickBuild(palette, flow);
    const { environment, buildUrl, buildNumber, jobNameHint } = target;
    const source = {
      environment,
      buildUrl,
      buildNumber,
      jobNameHint,
      assertCurrent: () => requireController(palette, environment)
    };
    if (action === "downloadAll") return { ...source, action };
    const artifact = await flow.pick(
      "artifact",
      `Select an artifact from ${target.label}`,
      async () => {
        requireController(palette, environment);
        const artifacts = await palette.data.getBuildArtifacts(environment, buildUrl);
        requireController(palette, environment);
        return artifacts.map((file) => ({
          label: file.fileName,
          description: file.relativePath,
          value: file
        }));
      },
      "No artifacts are available for this build."
    );
    return { ...source, action, fileName: artifact.fileName, relativePath: artifact.relativePath };
  });
  if (request && palette.current(request.environment)) await handler.handle(request);
}
