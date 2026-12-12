import * as vscode from "vscode";
import {
  formatOptionalDurationMs,
  formatOptionalLocaleTimestamp
} from "../../formatters/DisplayFormatters";
import { type ComparisonMode, findComparisonBaselines } from "../../history/BuildComparisonHistory";
import { HISTORY_SEARCH_LIMIT, type HistoryService } from "../../history/HistoryService";
import type { JenkinsBuild } from "../../jenkins/JenkinsClient";
import type { JenkinsDataService } from "../../jenkins/JenkinsDataService";
import { buildActionUrl, parseBuildUrl, resolveBuildMutationTarget } from "../../jenkins/urls";
import type { BuildComparePanelLauncher } from "../../panels/BuildComparePanelLauncher";
import type { BuildActionGuard } from "../../shared/build/BuildCompletionEvidence";
import type { BuildTreeItem } from "../../tree/TreeItems";
import { formatActionError, requireSelection } from "../CommandUtils";
import { type BuildActionTarget, treeBuildActionTarget } from "./BuildCommandTargets";

interface CompareBuildQuickPickItem extends vscode.QuickPickItem {
  buildUrl?: string;
}

type BuildSource = Pick<JenkinsDataService, "getBuildsForJob">;
type Launcher = Pick<BuildComparePanelLauncher, "show">;
const MISSING_JOB = "The selected build URL could not be resolved to its Jenkins job.";

export async function compareWithBuild(
  dataService: BuildSource,
  launcher: Launcher,
  history: HistoryService,
  item?: BuildTreeItem
): Promise<void> {
  const selected = requireSelection(item, "Select a completed build to compare.");
  if (!selected) return;
  const target = treeBuildActionTarget(selected);
  if (!target) {
    void vscode.window.showInformationMessage(MISSING_JOB);
    return;
  }
  await compareBuildTarget(dataService, launcher, history, target, "pick", () => true);
}

function resolveComparisonTarget(target: BuildActionTarget) {
  const { environment, buildNumber } = target;
  if (target.isBuilding !== false) {
    void vscode.window.showInformationMessage(
      "Build comparison is only available for completed builds."
    );
    return;
  }

  // Validate the numbered request and normalize its comparison identity independently.
  // Tree endpoints can refer to Jenkins' private root. Panel endpoints are already pinned.
  const run = resolveBuildMutationTarget(
    environment.url,
    target.buildUrl,
    buildNumber,
    target.sourceUrlKind
  );
  const jobUrl = run && parseBuildUrl(run.url, environment.url)?.jobUrl;
  if (!run || !jobUrl) {
    void vscode.window.showInformationMessage(MISSING_JOB);
    return;
  }
  return { run, jobUrl };
}

export async function compareBuildTarget(
  dataService: BuildSource,
  launcher: Launcher,
  history: HistoryService,
  target: BuildActionTarget,
  mode: ComparisonMode,
  active: BuildActionGuard,
  signal?: AbortSignal,
  selectedBaseline?: BuildActionTarget
): Promise<void> {
  const { environment, buildNumber, label } = target;
  const request = history.guard({ environment, active: () => active() && !signal?.aborted });
  if (!request.active()) return;
  const resolved = resolveComparisonTarget(target);
  if (!resolved) return;
  const { run, jobUrl } = resolved;

  try {
    const { builds, incomplete, bounded, targetQueueId, targetResult } = selectedBaseline
      ? explicitBaseline(target, run.identity, selectedBaseline)
      : await findComparisonBaselines(dataService, history, {
          ...request,
          jobUrl,
          canonicalJobUrl: new URL("../", run.identity).href,
          targetNumber: buildNumber,
          targetQueueId: target.queueId,
          targetResult: target.result,
          observeTarget: active,
          mode,
          signal
        });
    if (!request.active()) return;
    if (!builds.length) {
      showMissingBaseline(mode, label, incomplete, bounded);
      return;
    }

    const baselineBuildUrl =
      mode === "pick" && !selectedBaseline
        ? (await promptForComparisonBuild(label, builds, signal))?.buildUrl
        : builds[0].url;
    const baseline = builds.find((build) => build.url === baselineBuildUrl);
    if (!baseline || !request.active()) return;
    await launcher.show({
      environment,
      baselineBuildUrl: baseline.url,
      targetBuildUrl: run.url,
      label,
      expectedRuns: new Map([
        [
          baseline.url,
          {
            buildNumber: baseline.number,
            queueId: baseline.queueId,
            completion: { result: baseline.result }
          }
        ],
        [
          run.url,
          {
            buildNumber,
            queueId: active.evidence?.queueId ?? targetQueueId,
            completion: { result: active.evidence?.result ?? targetResult }
          }
        ]
      ])
    });
  } catch (error) {
    if (request.active()) {
      void vscode.window.showErrorMessage(
        `Unable to open build comparison: ${formatActionError(error)}`
      );
    }
  }
}

/** Recheck a palette baseline before handing both numbered runs to the panel. */
function explicitBaseline(
  target: BuildActionTarget,
  targetIdentity: string,
  baseline: BuildActionTarget
) {
  const { environment, buildNumber, buildUrl, sourceUrlKind, isBuilding, result, queueId } =
    baseline;
  const run = resolveBuildMutationTarget(environment.url, buildUrl, buildNumber, sourceUrlKind);
  const expected = buildActionUrl(new URL("../", targetIdentity).href, `${buildNumber}/`);
  if (
    !run ||
    run.identity !== expected ||
    environment.scope !== target.environment.scope ||
    environment.environmentId !== target.environment.environmentId ||
    buildNumber >= target.buildNumber ||
    isBuilding !== false ||
    !result?.trim()
  ) {
    throw new Error("Choose an earlier completed build of the same job.");
  }
  return {
    builds: [{ url: run.url, number: buildNumber, queueId, result, building: false }],
    targetQueueId: target.queueId,
    targetResult: target.result,
    incomplete: false,
    bounded: false
  };
}

function showMissingBaseline(
  mode: ComparisonMode,
  label: string,
  incomplete: boolean,
  bounded: boolean
) {
  const kind = mode === "successful" ? "successful" : "completed";
  const message = incomplete
    ? `Jenkins returned incomplete history. An earlier ${kind} build for ${label} could not be verified.`
    : bounded
      ? `No earlier ${kind} build for ${label} was found within the latest ${HISTORY_SEARCH_LIMIT} builds. Older history was not searched.`
      : `No earlier ${kind} build was found for ${label}.`;
  void vscode.window.showInformationMessage(message);
}

async function promptForComparisonBuild(
  label: string,
  builds: JenkinsBuild[],
  signal?: AbortSignal
): Promise<CompareBuildQuickPickItem | undefined> {
  const quickPick = vscode.window.createQuickPick<CompareBuildQuickPickItem>();
  quickPick.ignoreFocusOut = true;
  quickPick.matchOnDescription = true;
  quickPick.matchOnDetail = true;
  quickPick.title = "Compare With Build";
  quickPick.placeholder = `Choose the baseline build for ${label}`;

  const [suggestedBuild, ...recentItems] = builds.map(createCompareBuildQuickPickItem);

  quickPick.items = [
    { label: "Suggested", kind: vscode.QuickPickItemKind.Separator },
    suggestedBuild,
    ...(recentItems.length
      ? [{ label: "Recent Builds", kind: vscode.QuickPickItemKind.Separator }, ...recentItems]
      : [])
  ];
  quickPick.activeItems = [suggestedBuild];
  quickPick.selectedItems = [suggestedBuild];

  return new Promise<CompareBuildQuickPickItem | undefined>((resolve) => {
    let settled = false;
    const finish = (value: CompareBuildQuickPickItem | undefined) => {
      if (settled) {
        return;
      }
      settled = true;
      accept.dispose();
      hide.dispose();
      signal?.removeEventListener("abort", cancel);
      quickPick.hide();
      quickPick.dispose();
      resolve(value);
    };

    const accept = quickPick.onDidAccept(() => {
      const item = quickPick.selectedItems[0];
      finish(item?.buildUrl ? item : undefined);
    });
    const cancel = () => finish(undefined);
    const hide = quickPick.onDidHide(cancel);
    signal?.addEventListener("abort", cancel, { once: true });

    quickPick.show();
  });
}

function createCompareBuildQuickPickItem(build: JenkinsBuild): CompareBuildQuickPickItem {
  return {
    label: `#${build.number}`,
    description: build.result ?? "Unknown",
    detail: [
      formatOptionalLocaleTimestamp(build.timestamp),
      formatOptionalDurationMs(build.duration)
    ]
      .filter((part) => part.length > 0)
      .join(" • "),
    buildUrl: build.url
  };
}
