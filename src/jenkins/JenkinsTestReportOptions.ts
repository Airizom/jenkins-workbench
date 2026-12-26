export interface JenkinsTestReportOptions {
  signal?: AbortSignal;
  includeCaseLogs?: boolean;
  projection?: "history";
}
