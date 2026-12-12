import {
  openLastFailedBuildForTarget,
  type TriggerBuildForTargetOptions,
  triggerBuildForTarget
} from "../commands/build/BuildCommandHandlers";
import type { BuildCommandRefreshHost } from "../commands/build/BuildCommandTypes";
import { withActionErrorMessage } from "../commands/CommandUtils";
import type { JenkinsDataService } from "../jenkins/JenkinsDataService";
import { reportedBuildDetailsUrl } from "../jenkins/ReportedBuildUrl";
import type { BuildDetailsPanelLauncher } from "../panels/BuildDetailsPanelLauncher";
import type { BuildFollowUpService } from "../services/buildFollow/BuildFollowUpService";
import type { JenkinsParameterPresetStore } from "../storage/JenkinsParameterPresetStore";
import type {
  CurrentBranchBuildDetailsTarget,
  CurrentBranchJobActionTarget
} from "./CurrentBranchCommandMapper";

export class CurrentBranchActionExecutor {
  constructor(
    private readonly dataService: JenkinsDataService,
    private readonly presetStore: JenkinsParameterPresetStore,
    private readonly buildFollowUp: BuildFollowUpService,
    private readonly buildDetailsPanelLauncher: BuildDetailsPanelLauncher,
    private readonly refreshHost: BuildCommandRefreshHost
  ) {}

  triggerBuild(
    target: CurrentBranchJobActionTarget,
    options?: TriggerBuildForTargetOptions
  ): Promise<void> {
    return triggerBuildForTarget(
      this.dataService,
      this.presetStore,
      this.buildFollowUp,
      this.refreshHost,
      target,
      options
    );
  }

  async openLatestBuild(target: CurrentBranchBuildDetailsTarget): Promise<void> {
    await withActionErrorMessage("Unable to open the latest build details", async () => {
      await this.buildDetailsPanelLauncher.show({
        environment: target.environment,
        buildUrl: reportedBuildDetailsUrl(target.environment.url, target.buildUrl),
        label: target.label,
        ...(target.selectedRun && { selectedRun: target.selectedRun })
      });
    });
  }

  openLastFailedBuild(target: CurrentBranchJobActionTarget): Promise<void> {
    return openLastFailedBuildForTarget(this.dataService, this.buildDetailsPanelLauncher, target);
  }
}
