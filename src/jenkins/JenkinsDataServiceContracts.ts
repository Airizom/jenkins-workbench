import type { BuildParameterRequestPreparer } from "./BuildParameterRequests";

import type { JenkinsEnvironmentRef } from "./JenkinsEnvironmentRef";
export interface JenkinsDataServiceOptions {
  isCurrentController?: (environment: JenkinsEnvironmentRef) => boolean;
  buildParameterRequestPreparer: BuildParameterRequestPreparer;
  cacheTtlMs?: number;
  maxCacheEntries?: number;
}

export interface BuildListFetchOptions {
  beforeRequest?: () => void;
  offset?: number;
  /** Reject a missing history collection rather than treating it as an exhausted page. */
  requireHistoryPage?: boolean;
  /** Reuse completed summary pages while retaining ownership of cancellable reads. */
  cacheHistoryPage?: boolean;
  signal?: AbortSignal;
  detailLevel?: "summary" | "details" | "revisions" | "commitSearch";
  includeParameters?: boolean;
  includeDescription?: boolean;
  bypassCache?: boolean;
}
