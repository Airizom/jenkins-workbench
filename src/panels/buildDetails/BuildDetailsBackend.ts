import type { JenkinsDataService } from "../../jenkins/JenkinsDataService";
import type {
  JenkinsCoverageRuntimeSurface,
  JenkinsPendingInputApprovalRuntimeSurface,
  JenkinsPipelineRestartRuntimeSurface
} from "../../jenkins/JenkinsDataServiceRuntimeSurfaces";
import {
  BuildInspectionBackendAdapter,
  type BuildInspectionConsoleBackend,
  type BuildInspectionStatusBackend,
  type BuildInspectionTestsBackend
} from "../shared/backend/BuildInspectionBackend";

export type {
  BuildInspectionConsoleBackend as BuildDetailsConsoleBackend,
  BuildInspectionStatusBackend as BuildDetailsStatusBackend,
  BuildInspectionTestsBackend as BuildDetailsTestsBackend
} from "../shared/backend/BuildInspectionBackend";

export type BuildDetailsCoverageBackend = JenkinsCoverageRuntimeSurface;

export type BuildDetailsPendingInputsBackend = JenkinsPendingInputApprovalRuntimeSurface;

export type BuildDetailsRestartBackend = JenkinsPipelineRestartRuntimeSurface;

export interface BuildDetailsBackend {
  inspection?: JenkinsDataService;
  relationships?: Pick<JenkinsDataService, "getDownstreamBuilds">;
  status: BuildInspectionStatusBackend;
  tests: BuildInspectionTestsBackend;
  coverage: BuildDetailsCoverageBackend;
  console: BuildInspectionConsoleBackend;
  pendingInputs: BuildDetailsPendingInputsBackend;
  restart: BuildDetailsRestartBackend;
}

export type BuildDetailsPendingInputProvider = Pick<
  BuildDetailsPendingInputsBackend,
  "getPendingInputActions"
>;

export class BuildDetailsBackendAdapter implements BuildDetailsBackend {
  readonly relationships: Pick<JenkinsDataService, "getDownstreamBuilds">;
  readonly status: BuildInspectionStatusBackend;
  readonly tests: BuildInspectionTestsBackend;
  readonly coverage: BuildDetailsCoverageBackend;
  readonly console: BuildInspectionConsoleBackend;
  readonly pendingInputs: BuildDetailsPendingInputsBackend;
  readonly restart: BuildDetailsRestartBackend;

  constructor(readonly inspection: JenkinsDataService) {
    const dataService = this.inspection;
    this.relationships = dataService;
    const backend = new BuildInspectionBackendAdapter(dataService);
    this.status = {
      // Panel reads establish the current run at a permalink or a recycled numbered URL.
      getBuildDetails: (environment, url, options) =>
        backend.status.getBuildDetails(environment, url, { ...options, bypassCache: true }),
      getWorkflowRun: (...args) => backend.status.getWorkflowRun(...args)
    };
    this.tests = backend.tests;
    this.console = backend.console;
    this.coverage = dataService;
    this.pendingInputs = dataService;
    this.restart = dataService;
  }
}
