import * as vscode from "vscode";
import type { EnvironmentScopedRefreshHost } from "../../extension/ExtensionRefreshHost";
import { displayEnvironment } from "../../jenkins/EnvironmentLabels";
import type { JenkinsDataService } from "../../jenkins/JenkinsDataService";
import type { JenkinsEnvironmentRef } from "../../jenkins/JenkinsEnvironmentRef";
import { parseJobUrl, resolveExactJobUrlForEnvironment } from "../../jenkins/urls";
import { isNotFoundError } from "../../services/polling/Polling";
import { runWithConcurrency } from "../../shared/concurrency";
import type { JenkinsPinStore } from "../../storage/JenkinsPinStore";
import type { PinnedJobsFolderTreeItem } from "../../tree/TreeItems";
import { withActionErrorMessage } from "../CommandUtils";
import type { PaletteTargets } from "../palette/PaletteTargets";

async function pickPinnedEnvironment(palette: PaletteTargets) {
  return palette.run("Remove Missing Pins", async (flow) => {
    const entries = await palette.pins.listPinnedJobs();
    if (!entries.length) {
      void vscode.window.showInformationMessage("No pinned jobs were found.");
      return;
    }
    return palette.environment(flow, (env) =>
      entries.some(
        (entry) => entry.scope === env.scope && entry.environmentId === env.environmentId
      )
    );
  });
}

// A limited or permission-filtered index cannot establish that a pin is missing.
async function missingPins(
  data: JenkinsDataService,
  store: JenkinsPinStore,
  environment: JenkinsEnvironmentRef,
  current: () => boolean
) {
  const entries = await store.listPinnedJobsForEnvironment(
    environment.scope,
    environment.environmentId
  );
  return vscode.window.withProgress(
    {
      title: `Checking pins on ${displayEnvironment(environment)}`,
      location: vscode.ProgressLocation.Notification,
      cancellable: true
    },
    async (_, token) => {
      const missing = await runWithConcurrency(entries, 3, async (entry) => {
        if (token.isCancellationRequested || !current()) return;
        const url = resolveExactJobUrlForEnvironment(environment.url, entry.jobUrl, "comparison");
        if (!url) return;
        try {
          await data.getJob(environment, url);
          return undefined;
        } catch (error) {
          if (isNotFoundError(error)) return entry;
          throw error;
        }
      });
      return token.isCancellationRequested || !current()
        ? undefined
        : missing.filter((entry) => entry !== undefined);
    }
  );
}

export async function removeMissingPins(
  dataService: JenkinsDataService,
  pinStore: JenkinsPinStore,
  refreshHost: EnvironmentScopedRefreshHost,
  item?: PinnedJobsFolderTreeItem,
  palette?: PaletteTargets
): Promise<void> {
  const environment =
    item !== undefined ? item.environment : palette && (await pickPinnedEnvironment(palette));
  if (!environment || (palette && !palette.current(environment))) return;
  await withActionErrorMessage("Failed to remove missing pins", async () => {
    const current = () => !palette || palette.current(environment);
    const missing = await missingPins(dataService, pinStore, environment, current);
    if (!missing) return;
    if (!missing.length) {
      void vscode.window.showInformationMessage("No missing pinned items found.");
      return;
    }
    const label = "Remove Pins";
    const detail = missing
      .map(
        (entry) =>
          parseJobUrl(
            resolveExactJobUrlForEnvironment(environment.url, entry.jobUrl, "comparison") ??
              entry.jobUrl,
            environment.url,
            "configured"
          )?.fullPath.join(" / ") ??
          entry.jobName ??
          "Stored job"
      )
      .join("\n");
    const choice = await vscode.window.showWarningMessage(
      `Remove ${missing.length} missing pin(s) from ${displayEnvironment(environment)}? Jenkins may hide jobs you cannot access.`,
      { modal: true, detail },
      label
    );
    if (choice !== label || (palette && !palette.current(environment))) return;
    const assertCurrent = () => {
      if (!current()) throw new Error("The selected Jenkins environment changed. Select it again.");
    };
    let removed = 0;
    for (const entry of missing) {
      if (!current()) return;
      if (
        await pinStore.removePin(
          environment.scope,
          environment.environmentId,
          entry.jobUrl,
          assertCurrent
        )
      )
        removed++;
    }
    void vscode.window.showInformationMessage(`Removed ${removed} missing pinned item(s).`);
    refreshHost.fullEnvironmentRefresh({ environmentId: environment.environmentId });
  });
}
