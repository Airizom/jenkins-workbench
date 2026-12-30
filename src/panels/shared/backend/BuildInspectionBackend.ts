import type { JenkinsDataService } from "../../../jenkins/JenkinsDataService";
import type { JenkinsBuildInspectionRuntimeSurface } from "../../../jenkins/JenkinsDataServiceRuntimeSurfaces";

export type BuildInspectionStatusBackend = Pick<
  JenkinsBuildInspectionRuntimeSurface,
  "getBuildDetails" | "getWorkflowRun"
>;

export type BuildInspectionTestsBackend = Pick<
  JenkinsBuildInspectionRuntimeSurface,
  "getTestReport"
>;

export type BuildInspectionConsoleBackend = Pick<
  JenkinsBuildInspectionRuntimeSurface,
  | "getConsoleText"
  | "getConsoleTextHead"
  | "getConsoleTextTail"
  | "getConsoleTextProgressive"
  | "getConsoleHtmlProgressive"
  | "getFlowNodeLog"
  | "getFlowNodeDetails"
  | "getFlowNodeLogHtmlProgressive"
>;

export interface BuildInspectionBackend {
  inspection: Pick<JenkinsDataService, "getJobParameters">;
  status: BuildInspectionStatusBackend;
  tests: BuildInspectionTestsBackend;
  console: BuildInspectionConsoleBackend;
}

export function createBuildInspectionBackend(
  dataService: JenkinsDataService
): BuildInspectionBackend {
  return {
    inspection: dataService,
    status: dataService,
    tests: dataService,
    console: dataService
  };
}
