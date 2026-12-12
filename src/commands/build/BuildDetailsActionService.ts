import type { JenkinsWorkbenchDeepLinkJobHandler } from "../../extension/JenkinsWorkbenchDeepLinkJobHandler";
import type { ComparisonMode } from "../../history/BuildComparisonHistory";
import type { BuildComparePanelLauncher } from "../../panels/BuildComparePanelLauncher";
import type { BuildAction } from "../../panels/buildDetails/shared/BuildActionContracts";
import type { HistoryDependencies } from "../../panels/jobHistory/HistoryController";
import type { BuildManagementWorkflow } from "../../services/build/BuildManagementWorkflow";
import type { BuildFollowUpService } from "../../services/buildFollow/BuildFollowUpService";
import type { BuildActionGuard } from "../../shared/build/BuildCompletionEvidence";
import type { BulkActionService } from "../bulk/BulkActionService";
import type { BuildActionTarget } from "./BuildCommandTargets";
import type { BuildCommandRefreshHost } from "./BuildCommandTypes";
import { compareBuildTarget } from "./BuildComparisonHandlers";
import {
  quickReplayBuildForTarget,
  rebuildBuildForTarget,
  rebuildBuildWithChangesForTarget
} from "./BuildLifecycleHandlers";
import type { LocalJenkinsfileReplayWorkflow } from "./LocalJenkinsfileReplayWorkflow";
import type { ReplayBuildWorkflow } from "./ReplayBuildWorkflow";

interface Dependencies {
  management: Pick<BuildManagementWorkflow, "deleteBuild" | "editBuild" | "setKeepForever">;
  historyDependencies: Pick<HistoryDependencies, "data" | "history" | "openJob">;
  follow: BuildFollowUpService;
  refreshHost: BuildCommandRefreshHost;
  compare: BuildComparePanelLauncher;
  navigation: Pick<JenkinsWorkbenchDeepLinkJobHandler, "revealPanelJob" | "revealBuild">;
  bulk: Pick<BulkActionService, "runForBuild">;
  localReplay: Pick<LocalJenkinsfileReplayWorkflow, "runForTarget">;
  replay: Pick<ReplayBuildWorkflow, "openReplay">;
}

/** Adapts the panel to the same workflows as the tree. Returns true when the source build needs a status refresh. */
export class BuildDetailsActionService {
  readonly execute: (
    action: BuildAction,
    target: BuildActionTarget,
    active: BuildActionGuard,
    signal: AbortSignal,
    refresh?: () => Promise<void>
  ) => Promise<boolean>;

  constructor(deps: Dependencies) {
    this.execute = async (action, target, active, signal, refresh) => {
      const {
        historyDependencies: { data, history, openJob },
        management,
        follow,
        refreshHost,
        compare,
        navigation,
        bulk,
        localReplay,
        replay
      } = deps;
      const { environment, jobUrl, buildUrl, buildNumber, queueId } = target;
      if (!active()) return false;
      const compareRun = (mode: ComparisonMode) =>
        compareBuildTarget(data, compare, history, target, mode, active, signal);
      const stop = async (step: "stop" | "terminate" | "kill") =>
        (await bulk.runForBuild(step, target, active, refresh)) && !refresh;
      // Only mutations that change the displayed build request a status refresh.
      const handlers: Record<BuildAction, () => Promise<boolean> | Promise<void>> = {
        stop: () => stop("stop"),
        terminate: () => stop("terminate"),
        kill: () => stop("kill"),
        rebuild: () => rebuildBuildForTarget(data, follow, refreshHost, target, active),
        rebuildWithChanges: () =>
          rebuildBuildWithChangesForTarget(data, follow, refreshHost, target, active),
        replay: () => replay.openReplay(target, active),
        localReplay: () => localReplay.runForTarget(refreshHost, target, active),
        quickReplay: () => quickReplayBuildForTarget(data, follow, refreshHost, target, active),
        comparePrevious: () => compareRun("previous"),
        compareSuccessful: () => compareRun("successful"),
        compareWithBuild: () => compareRun("pick"),
        jobHistory: async () => {
          if (jobUrl) await openJob(environment, jobUrl);
        },
        revealJob: async () => {
          if (jobUrl) await navigation.revealPanelJob(environment, jobUrl, active);
        },
        revealBuild: async () => {
          if (jobUrl)
            await navigation.revealBuild(
              environment,
              jobUrl,
              buildUrl,
              buildNumber,
              active,
              queueId,
              target.isBuilding === false ? { result: target.result } : undefined
            );
        },
        deleteBuild: async () => {
          await management.deleteBuild(target, active);
        },
        editBuild: async () => (await management.editBuild(target, active)) === "changed",
        // Apply only the retention state offered by the menu.
        keepForever: async () =>
          (await management.setKeepForever(target, true, active)) === "changed",
        releaseKeep: async () =>
          (await management.setKeepForever(target, false, active)) === "changed"
      };
      return (await handlers[action]()) === true;
    };
  }
}
