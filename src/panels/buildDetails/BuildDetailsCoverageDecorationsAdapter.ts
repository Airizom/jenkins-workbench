import type { JenkinsModifiedCoverageFile } from "../../jenkins/coverage/JenkinsCoverageTypes";
import type { JenkinsEnvironmentRef } from "../../jenkins/JenkinsEnvironmentRef";
import type { CoverageDecorationService } from "../../services/CoverageDecorationService";

interface ApplyCoverageDecorationsOptions {
  environment: JenkinsEnvironmentRef;
  buildUrl: string;
  modifiedCoverageFiles: JenkinsModifiedCoverageFile[] | undefined;
  decorationsEnabled: boolean;
}

export class BuildDetailsCoverageDecorationsAdapter {
  private readonly ownerId = `build-details:${Math.random().toString(36).slice(2)}`;

  constructor(private readonly coverageDecorationService: CoverageDecorationService) {}

  dispose(): void {
    this.coverageDecorationService.deactivateOwner(this.ownerId);
    this.coverageDecorationService.clearCoverageContext(this.ownerId);
  }

  activate(): void {
    this.coverageDecorationService.activateOwner(this.ownerId);
  }

  deactivate(): void {
    this.coverageDecorationService.deactivateOwner(this.ownerId);
  }

  apply({
    environment,
    buildUrl,
    modifiedCoverageFiles,
    decorationsEnabled
  }: ApplyCoverageDecorationsOptions): void {
    if (!decorationsEnabled || !modifiedCoverageFiles || modifiedCoverageFiles.length === 0) {
      this.clear();
      return;
    }

    this.coverageDecorationService.setCoverageContext(this.ownerId, {
      environment,
      buildUrl,
      modifiedFiles: modifiedCoverageFiles
    });
  }

  clear(): void {
    this.coverageDecorationService.clearCoverageContext(this.ownerId);
  }
}
