import type {
  JenkinsCoverageOverview,
  JenkinsModifiedCoverageFile
} from "../coverage/JenkinsCoverageTypes";
import type { JenkinsClient } from "../JenkinsClient";
import type { JenkinsEnvironmentRef } from "../JenkinsEnvironmentRef";
import type { JenkinsBuildDetails } from "../types";
import { toBuildActionError } from "./JenkinsDataErrors";
import type { JenkinsDataRuntimeContext } from "./JenkinsDataRuntimeContext";

const DEFAULT_COVERAGE_ACTION_PATH = "coverage";

export interface JenkinsCoverageRequestOptions {
  buildCompleted?: boolean;
  actionPath?: string;
  run?: Pick<JenkinsBuildDetails, "queueId" | "result">;
}

export class JenkinsCoverageDataOperations {
  constructor(private readonly runtimeContext: JenkinsDataRuntimeContext) {}

  async getCoverageOverview(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    options?: JenkinsCoverageRequestOptions
  ): Promise<JenkinsCoverageOverview | undefined> {
    const actionPath = normalizeCoverageActionPath(options?.actionPath);
    return this.loadCoverageData(
      environment,
      "coverage-overview",
      buildUrl,
      actionPath,
      options,
      (client) => client.getCoverageOverview(buildUrl, actionPath)
    );
  }

  async getModifiedCoverageFiles(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    options?: JenkinsCoverageRequestOptions
  ): Promise<JenkinsModifiedCoverageFile[] | undefined> {
    const actionPath = normalizeCoverageActionPath(options?.actionPath);
    return this.loadCoverageData(
      environment,
      "coverage-modified",
      buildUrl,
      actionPath,
      options,
      (client) => client.getModifiedCoverageFiles(buildUrl, actionPath)
    );
  }

  async discoverCoverageActionPath(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    options?: JenkinsCoverageRequestOptions
  ): Promise<string | undefined> {
    return this.loadCoverageData(
      environment,
      "coverage-action-path",
      buildUrl,
      "",
      options,
      (client) => client.discoverCoverageActionPath(buildUrl)
    );
  }

  private async loadCoverageData<T>(
    environment: JenkinsEnvironmentRef,
    cacheKind: string,
    buildUrl: string,
    actionPath: string,
    options: JenkinsCoverageRequestOptions | undefined,
    operation: (client: JenkinsClient) => Promise<T | undefined>
  ): Promise<T | undefined> {
    const completed = Boolean(options?.buildCompleted);
    const cacheKey = await this.runtimeContext.buildRunCacheKey(
      environment,
      cacheKind,
      `${buildUrl}::${actionPath}`,
      options?.run
    );
    const load = async () => {
      const client = await this.runtimeContext.getClient(environment);
      try {
        return await operation(client);
      } catch (error) {
        throw toBuildActionError(error);
      }
    };
    if (!cacheKey) return load();
    const cache = this.runtimeContext.getCache();
    if (!completed) {
      cache.delete(cacheKey);
      return load();
    }

    const cached = cache.get<T>(cacheKey);
    if (cached !== undefined) {
      return cached;
    }

    return cache.withWriteGuard([cacheKey], async (writer) => {
      const value = await load();
      if (value !== undefined) {
        writer.set(cacheKey, value, this.runtimeContext.getCacheTtlMs());
      } else {
        writer.delete(cacheKey);
      }
      return value;
    });
  }
}

function normalizeCoverageActionPath(actionPath?: string): string {
  const normalized = actionPath?.trim().replace(/^\/+|\/+$/g, "");
  return normalized || DEFAULT_COVERAGE_ACTION_PATH;
}
