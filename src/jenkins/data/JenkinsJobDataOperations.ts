import { IncompleteParameterDefinitions } from "../client/JenkinsParameters";
import type { JenkinsJob, JenkinsView } from "../JenkinsClient";
import type { JenkinsEnvironmentRef } from "../JenkinsEnvironmentRef";
import { comparisonJobIdentity, normalizeJenkinsUrlForComparison } from "../urls";
import { parameterReadError, toBuildActionError } from "./JenkinsDataErrors";
import type { JenkinsDataRuntimeContext } from "./JenkinsDataRuntimeContext";
import type {
  JenkinsJobCollectionRequest,
  JenkinsJobFetchOptions,
  JenkinsJobInfo,
  JenkinsViewInfo,
  JobParameter
} from "./JenkinsDataTypes";
import { mapJenkinsJob, mapJenkinsJobs } from "./JenkinsJobMapping";
import { mapJobParameter } from "./JenkinsParameterMapping";

export class JenkinsJobDataOperations {
  constructor(private readonly context: JenkinsDataRuntimeContext) {}

  async getJobsForEnvironment(environment: JenkinsEnvironmentRef): Promise<JenkinsJobInfo[]> {
    const cacheKey = await this.context.buildCacheKey(environment, "jobs");
    return this.context.getCache().getOrLoad(
      cacheKey,
      async () => {
        const client = await this.context.getClient(environment);
        const jobs = await client.getRootJobs();
        return mapJenkinsJobs(client, jobs);
      },
      this.context.getCacheTtlMs()
    );
  }

  async getJob(
    environment: JenkinsEnvironmentRef,
    jobUrl: string,
    signal?: AbortSignal
  ): Promise<JenkinsJob> {
    const client = await this.context.getClient(environment);
    signal?.throwIfAborted();
    return signal ? client.getJob(jobUrl, signal) : client.getJob(jobUrl);
  }

  /** Always asks Jenkins; a cached number would point at a build that already started. */
  async getNextBuildNumber(environment: JenkinsEnvironmentRef, jobUrl: string): Promise<number> {
    const client = await this.context.getClient(environment);
    return client.getNextBuildNumber(jobUrl);
  }

  async getJobInfo(
    environment: JenkinsEnvironmentRef,
    jobUrl: string,
    signal?: AbortSignal
  ): Promise<JenkinsJobInfo> {
    const cacheKey = await this.context.buildCacheKey(environment, "job", jobUrl);
    return this.context.getCache().getOrLoad(
      cacheKey,
      async (sharedSignal) => {
        const client = await this.context.getClient(environment);
        sharedSignal?.throwIfAborted();
        const job = await (sharedSignal
          ? client.getJob(jobUrl, sharedSignal)
          : client.getJob(jobUrl));
        return mapJenkinsJob(client, job);
      },
      this.context.getCacheTtlMs(),
      signal
    );
  }

  async getJobsForFolder(
    environment: JenkinsEnvironmentRef,
    folderUrl: string,
    options?: JenkinsJobFetchOptions
  ): Promise<JenkinsJobInfo[]> {
    const cacheKey = await this.context.buildCacheKey(environment, "folder", folderUrl);
    if (options?.mode === "refresh") {
      return this.context.getCache().withWriteGuard([cacheKey], async (cache) => {
        const mappedJobs = await this.loadFolderJobs(environment, folderUrl, options.signal);
        options.signal?.throwIfAborted();
        cache.set(cacheKey, mappedJobs, this.context.getCacheTtlMs());
        return mappedJobs;
      });
    }

    return this.context
      .getCache()
      .getOrLoad(
        cacheKey,
        (signal) => this.loadFolderJobs(environment, folderUrl, signal),
        this.context.getCacheTtlMs(),
        options?.signal
      );
  }

  private async loadFolderJobs(
    environment: JenkinsEnvironmentRef,
    folderUrl: string,
    signal?: AbortSignal
  ): Promise<JenkinsJobInfo[]> {
    const client = await this.context.getClient(environment);
    signal?.throwIfAborted();
    const jobs = await (signal
      ? client.getFolderJobs(folderUrl, signal)
      : client.getFolderJobs(folderUrl));
    return mapJenkinsJobs(client, jobs);
  }

  async getJobCollection(
    environment: JenkinsEnvironmentRef,
    request: JenkinsJobCollectionRequest
  ): Promise<JenkinsJobInfo[]> {
    if (request.folderUrl) {
      if (request.scope.kind === "view") {
        return await this.getJobsForFolderInView(
          environment,
          request.folderUrl,
          request.scope.viewUrl
        );
      }

      return await this.getJobsForFolder(environment, request.folderUrl);
    }

    if (request.scope.kind === "view") {
      return await this.getJobsForView(environment, request.scope.viewUrl);
    }

    return await this.getJobsForEnvironment(environment);
  }

  async getViewsForEnvironment(environment: JenkinsEnvironmentRef): Promise<JenkinsViewInfo[]> {
    const cacheKey = await this.context.buildCacheKey(environment, "views");
    return this.context.getCache().getOrLoad(
      cacheKey,
      async () => {
        const client = await this.context.getClient(environment);
        const views = await client.getViews();
        return this.mapViews(views);
      },
      this.context.getCacheTtlMs()
    );
  }

  async getJobsForView(
    environment: JenkinsEnvironmentRef,
    viewUrl: string
  ): Promise<JenkinsJobInfo[]> {
    const cacheKey = await this.context.buildCacheKey(environment, "view-jobs", viewUrl);
    return this.context.getCache().getOrLoad(
      cacheKey,
      async () => {
        const client = await this.context.getClient(environment);
        const jobs = await client.getViewJobs(viewUrl);
        return mapJenkinsJobs(client, jobs);
      },
      this.context.getCacheTtlMs()
    );
  }

  async getJobsForFolderInView(
    environment: JenkinsEnvironmentRef,
    folderUrl: string,
    viewUrl: string
  ): Promise<JenkinsJobInfo[]> {
    const cacheKey = await this.context.buildCacheKey(
      environment,
      "folder-in-view",
      `${viewUrl}::${folderUrl}`
    );
    return this.context.getCache().getOrLoad(
      cacheKey,
      async () => {
        const client = await this.context.getClient(environment);
        const jobs = await client.getFolderJobsInView(folderUrl, viewUrl);
        return mapJenkinsJobs(client, jobs);
      },
      this.context.getCacheTtlMs()
    );
  }

  async getJobConfigXml(environment: JenkinsEnvironmentRef, jobUrl: string): Promise<string> {
    const client = await this.context.getClient(environment);
    try {
      return await client.getJobConfigXml(jobUrl);
    } catch (error) {
      throw toBuildActionError(error);
    }
  }

  async updateJobConfigXml(
    environment: JenkinsEnvironmentRef,
    jobUrl: string,
    xml: string
  ): Promise<void> {
    const client = await this.context.getClient(environment);
    try {
      await client.updateJobConfigXml(jobUrl, xml);
      await this.clearJobConfigDependentCache(environment, jobUrl);
    } catch (error) {
      throw toBuildActionError(error);
    }
  }

  async getJobParameters(
    environment: JenkinsEnvironmentRef,
    jobUrl: string,
    inspection?: { signal: AbortSignal; bypassCache?: boolean }
  ): Promise<JobParameter[]> {
    if (inspection) {
      const key = await this.inspectionCacheKey(environment, jobUrl);
      const cache = this.context.getCache();
      inspection.signal.throwIfAborted();
      // A refresh must supersede even an in-flight read of an older configuration.
      if (inspection.bypassCache) cache.delete(key);
      return cache.getOrLoad(
        key,
        async (signal = inspection.signal) => {
          const client = await this.context.getClient(environment);
          signal.throwIfAborted();
          try {
            return (await client.getJobParameters(jobUrl, { signal })).map(mapJobParameter);
          } catch (error) {
            if (error instanceof IncompleteParameterDefinitions) throw error;
            throw parameterReadError(error, signal);
          }
        },
        this.context.getCacheTtlMs(),
        inspection.signal,
        { trackInvalidation: true }
      );
    }
    const cacheKey = await this.context.buildCacheKey(environment, "parameters", jobUrl);
    return this.context.getCache().getOrLoad(
      cacheKey,
      async () => {
        const client = await this.context.getClient(environment);
        try {
          const parameters = await client.getJobParameters(jobUrl);
          return parameters.map((parameter) => mapJobParameter(parameter));
        } catch (error) {
          throw toBuildActionError(error);
        }
      },
      this.context.getCacheTtlMs()
    );
  }

  private inspectionCacheKey(environment: JenkinsEnvironmentRef, jobUrl: string) {
    const url =
      comparisonJobIdentity(environment.url, jobUrl, "configured") ??
      normalizeJenkinsUrlForComparison(jobUrl, environment.url);
    return this.context.buildCacheKey(
      environment,
      "parameter-inspection",
      `${environment.scope}:${url}`
    );
  }

  private async clearJobConfigDependentCache(
    environment: JenkinsEnvironmentRef,
    jobUrl: string
  ): Promise<void> {
    this.context
      .getCache()
      .delete(await this.context.buildCacheKey(environment, "parameters", jobUrl));
    this.context.getCache().delete(await this.inspectionCacheKey(environment, jobUrl));
    this.context.getCache().delete(await this.context.buildCacheKey(environment, "job", jobUrl));
  }

  private mapViews(views: JenkinsView[]): JenkinsViewInfo[] {
    return views.map((view) => ({
      name: typeof view.name === "string" ? view.name : "",
      url: typeof view.url === "string" ? view.url : ""
    }));
  }
}
