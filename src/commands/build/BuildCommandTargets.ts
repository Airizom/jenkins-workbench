import type { JenkinsDataService } from "../../jenkins/JenkinsDataService";
import type { JenkinsEnvironmentRef } from "../../jenkins/JenkinsEnvironmentRef";
import {
  type JenkinsBuildUrlSource,
  normalizeJenkinsUrlForComparison,
  parseBuildUrl,
  resolveBuildMutationTarget
} from "../../jenkins/urls";
import {
  type BuildActionGuard,
  observeBuildSource
} from "../../shared/build/BuildCompletionEvidence";
import { resolveTreeItemLabel } from "../../tree/TreeItemLabels";
import type { BuildTreeItem } from "../../tree/TreeItems";

export interface JenkinsJobTarget {
  environment: JenkinsEnvironmentRef;
  jobUrl: string;
  /** Scoped storage keys only. Jenkins requests use jobUrl. */
  aliases?: readonly string[];
  label: string;
}

/** The source run is pinned even when the panel was opened through a moving permalink. */
export interface BuildActionTarget {
  readonly environment: JenkinsEnvironmentRef;
  readonly buildUrl: string;
  readonly sourceUrlKind?: JenkinsBuildUrlSource;
  readonly buildNumber: number;
  readonly jobUrl?: string;
  readonly label: string;
  readonly jobNameHint?: string;
  readonly isBuilding: boolean | undefined;
  readonly queueId?: number;
  readonly timestamp?: number;
  readonly result?: string;
  readonly pipeline?: boolean;
}

type BuildSource = Pick<BuildActionTarget, "environment" | "buildUrl" | "buildNumber" | "queueId"> &
  Partial<Pick<BuildActionTarget, "isBuilding" | "result">>;

/** Check the numbered endpoint after prompts/preparation. Cache hits cannot
 * distinguish a deleted run from a replacement with the same number. */
export async function verifyBuildSource<T extends BuildSource>(
  data: Pick<JenkinsDataService, "getBuildDetails">,
  target: T,
  active: BuildActionGuard
): Promise<T | undefined> {
  if (!active()) return;
  const observed = await data.getBuildDetails(target.environment, target.buildUrl, {
    statusOnly: true,
    bypassCache: true
  });
  if (!active(observed)) return;
  const evidence = observeBuildSource(target, observed);
  if (!evidence)
    throw new Error("Jenkins returned a different build. Reopen the source build and try again.");
  return { ...target, ...evidence };
}

/** Preserve optional Jenkins observations independently of the tree's idle presentation. */
function treeBuildingState(item: BuildTreeItem) {
  return "observedBuilding" in item ? item.observedBuilding : item.isBuilding;
}

export function treeBuildActionTarget(
  item: BuildTreeItem,
  mode: "reported" | "submission" = "reported"
): BuildActionTarget | undefined {
  const { environment, jobNameHint, queueId } = item;
  // Older replay command callers supply just the URL. Derive the number only
  // when it is absent and validate the resulting pair like any other selection.
  const buildNumber =
    item.buildNumber ?? parseBuildUrl(item.buildUrl, environment.url)?.buildNumber;
  if (buildNumber === undefined) return undefined;
  // Rebuild and replay submit to the advertised absolute endpoint. For those
  // commands the full configured mount is significant, even when named "job".
  // Relative links must be resolved first. Stop and compare always use Jenkins'
  // reported-URL guards before translating to the configured controller.
  const absolute = mode === "submission" && /^https?:\/\//i.test(item.buildUrl);
  const configured =
    absolute &&
    normalizeJenkinsUrlForComparison(item.buildUrl).startsWith(
      normalizeJenkinsUrlForComparison(environment.url)
    );
  const run = resolveBuildMutationTarget(
    environment.url,
    item.buildUrl,
    buildNumber,
    configured ? "configured" : "reported"
  );
  if (!run) return undefined;
  const buildUrl = absolute ? normalizeJenkinsUrlForComparison(item.buildUrl) : run.url;
  return {
    environment,
    buildUrl,
    sourceUrlKind: mode === "submission" ? undefined : "configured",
    buildNumber,
    jobNameHint,
    isBuilding: treeBuildingState(item),
    result: item.result,
    ...(item.timestamp && { timestamp: item.timestamp }),
    queueId,
    jobUrl: parseBuildUrl(buildUrl, environment.url)?.jobUrl,
    label: resolveTreeItemLabel(item) ?? `#${buildNumber}`
  };
}
