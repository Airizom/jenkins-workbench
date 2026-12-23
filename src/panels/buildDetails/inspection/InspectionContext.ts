import type { BuildRelationship } from "../../../jenkins/BuildRelationships";
import type { JenkinsDataService } from "../../../jenkins/JenkinsDataService";
import type { JenkinsEnvironmentRef } from "../../../jenkins/JenkinsEnvironmentRef";
import type { PipelineRun } from "../../../jenkins/pipeline/PipelineTypes";
import type { JenkinsBuildDetails } from "../../../jenkins/types";
import type { ArtifactActionHandler } from "../../../ui/ArtifactActionHandler";

export class InconsistentBuildResponse extends Error {}

export interface InspectionContext {
  environment: JenkinsEnvironmentRef;
  buildUrl: string;
  jobUrl?: string;
  data: JenkinsDataService;
  details: JenkinsBuildDetails;
  selectedQueueId?: number;
  selectedTimestamp?: number;
  onArtifactsChanged?(): void;
  pipeline?: PipelineRun;
  read(
    section: "parameters" | "changes" | "artifacts",
    signal: AbortSignal
  ): Promise<JenkinsBuildDetails>;
  artifacts: ArtifactActionHandler;
  navigate(target: BuildRelationship): Promise<void>;
  assertCurrent(): void;
  assertTransferCurrent?(): void;
}
