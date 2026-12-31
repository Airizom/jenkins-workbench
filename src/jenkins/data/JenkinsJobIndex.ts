import { withoutBrowserSignIn } from "../client/JenkinsAuthenticationScope";
import { CancellationError } from "../errors";
import type { JenkinsClientProvider } from "../JenkinsClientProvider";
import type { JenkinsEnvironmentRef } from "../JenkinsEnvironmentRef";
import type { JenkinsJob } from "../types";
import { AsyncQueue } from "./AsyncQueue";
import type { JenkinsDataCache } from "./JenkinsDataCache";
import type {
  CancellationInput,
  JenkinsJobInfo,
  JobPathSegment,
  JobSearchEntry,
  JobSearchOptions
} from "./JenkinsDataTypes";
import { mapJenkinsJobs } from "./JenkinsJobMapping";
import {
  AdaptiveBackoff,
  DEFAULT_BACKOFF_ERROR_MULTIPLIER,
  DEFAULT_BACKOFF_JITTER_RATIO,
  DEFAULT_BACKOFF_SUCCESS_DECAY,
  isRetryableError
} from "./JobSearchBackoff";
import { isCancellationRequested } from "./JobSearchCancellation";
import { normalizeJobSearchOptions } from "./JobSearchConfig";
import type { WatchedJobChanges } from "./WatchedJobChanges";

interface JobIndexCacheEntry {
  entries: JobSearchEntry[];
  complete: boolean;
  validatedCollections?: boolean;
}

interface JobSearchTraversalStrategy {
  cacheSegment: string;
  shouldInclude(job: JenkinsJobInfo): boolean;
  shouldTraverse(job: JenkinsJobInfo): boolean;
}

const JOB_INDEX_TTL_MS = 5 * 60 * 1000;

const FULL_JOB_SEARCH_STRATEGY: JobSearchTraversalStrategy = {
  cacheSegment: "job-index",
  shouldInclude: (job) => job.kind !== "folder" && job.kind !== "multibranch",
  shouldTraverse: (job) => job.kind === "folder" || job.kind === "multibranch"
};

const MULTIBRANCH_JOB_SEARCH_STRATEGY: JobSearchTraversalStrategy = {
  cacheSegment: "multibranch-index",
  shouldInclude: (job) => job.kind === "multibranch",
  shouldTraverse: (job) => job.kind === "folder"
};

interface JobQueueItem {
  job: JenkinsJobInfo;
  path: JobPathSegment[];
}

export class JenkinsJobIndex {
  constructor(
    private readonly cache: JenkinsDataCache,
    private readonly clientProvider: JenkinsClientProvider,
    private readonly getCacheTtlMs: () => number | undefined = () => JOB_INDEX_TTL_MS
  ) {}

  updateWatchedJobs(key: string, changes: WatchedJobChanges): void {
    this.cache.updateCached<JobIndexCacheEntry>(key, (index) => {
      let entries: JobSearchEntry[] | undefined;
      for (const [i, entry] of index.entries.entries()) {
        const change = changes.get(entry.url);
        if (!change) continue;
        if (change.name !== entry.name) {
          // A deletion or rename also affects membership, paths and ordering.
          return undefined;
        }
        // A watch reports color, but cannot confirm a previously indexed buildability.
        if (change.color === entry.color && entry.buildable === undefined) continue;
        entries ??= index.entries.slice();
        const { buildable: _previous, ...metadata } = entry;
        entries[i] = { ...metadata, color: change.color };
      }
      return entries ? { ...index, entries } : index;
    });
  }

  async getAllJobsForEnvironment(
    environment: JenkinsEnvironmentRef,
    options?: JobSearchOptions
  ): Promise<JobSearchEntry[]> {
    return this.getCachedOrCollectEntries(environment, options, FULL_JOB_SEARCH_STRATEGY);
  }

  async getMultibranchJobsForEnvironment(
    environment: JenkinsEnvironmentRef,
    options?: JobSearchOptions
  ): Promise<JobSearchEntry[]> {
    return this.getCachedOrCollectEntries(environment, options, MULTIBRANCH_JOB_SEARCH_STRATEGY);
  }

  iterateMultibranchJobsForEnvironment(
    environment: JenkinsEnvironmentRef,
    options?: JobSearchOptions
  ): AsyncIterable<JobSearchEntry[]> {
    return this.iterateSearchEntriesForEnvironment(
      environment,
      options,
      MULTIBRANCH_JOB_SEARCH_STRATEGY
    );
  }

  iterateJobsForEnvironment(
    environment: JenkinsEnvironmentRef,
    options?: JobSearchOptions
  ): AsyncIterable<JobSearchEntry[]> {
    return this.iterateSearchEntriesForEnvironment(environment, options, FULL_JOB_SEARCH_STRATEGY);
  }

  private async getCachedOrCollectEntries(
    environment: JenkinsEnvironmentRef,
    options: JobSearchOptions | undefined,
    strategy: JobSearchTraversalStrategy
  ): Promise<JobSearchEntry[]> {
    const entries: JobSearchEntry[] = [];
    for await (const batch of this.iterateSearchEntriesForEnvironment(
      environment,
      options,
      strategy
    )) {
      entries.push(...batch);
    }
    return entries;
  }

  private cachedSearchEntries(
    cacheKey: string,
    options: JobSearchOptions | undefined,
    cancellation?: CancellationInput
  ) {
    const cached = this.cache.get<JobIndexCacheEntry>(cacheKey);
    if (cached && (!options?.reserveRequest || cached.validatedCollections)) {
      this.throwIfCancelled(cancellation);
      const maxResults = options?.maxResults;
      if (cached.complete) {
        const entries = maxResults ? cached.entries.slice(0, maxResults) : cached.entries;
        if (entries.length < cached.entries.length) options?.onLimitReached?.();
        return entries;
      }
      if (maxResults && cached.entries.length >= maxResults) {
        options?.onLimitReached?.();
        return cached.entries.slice(0, maxResults);
      }
    }
    return undefined;
  }

  private async *iterateSearchEntriesForEnvironment(
    environment: JenkinsEnvironmentRef,
    options: JobSearchOptions | undefined,
    strategy: JobSearchTraversalStrategy
  ): AsyncIterable<JobSearchEntry[]> {
    const signal = options?.signal;
    const cancellation = signal
      ? () => signal.aborted || isCancellationRequested(options?.cancellation)
      : options?.cancellation;
    this.throwIfCancelled(cancellation);
    const cacheTtlMs = this.getCacheTtlMs() ?? JOB_INDEX_TTL_MS;
    const authSignature = await this.clientProvider.getAuthSignature(environment);
    const cacheKey = this.cache.buildKey(
      environment,
      strategy.cacheSegment,
      undefined,
      authSignature
    );
    if (options?.mode !== "refresh" && cacheTtlMs > 0) {
      const cached = this.cachedSearchEntries(cacheKey, options, cancellation);
      if (cached) {
        if (cached.length) yield cached;
        return;
      }
    }

    const { maxResults, batchSize, concurrency, backoffBaseMs, backoffMaxMs, maxRetries } =
      normalizeJobSearchOptions(options);

    const output = new AsyncQueue<JobSearchEntry[]>();
    let disposed = false;
    let workQueue: AsyncQueue<JobQueueItem> | undefined;

    const traversal = this.cache.withWriteGuard([cacheKey], async (cache) => {
      const client = await this.clientProvider.getClient(environment);
      const throwIfStopped = (): void => {
        if (disposed) {
          throw new CancellationError();
        }
        this.throwIfCancelled(cancellation);
      };

      throwIfStopped();
      const backoff = new AdaptiveBackoff({
        baseDelayMs: backoffBaseMs,
        minDelayMs: 0,
        maxDelayMs: Math.max(backoffBaseMs, backoffMaxMs),
        successDecay: DEFAULT_BACKOFF_SUCCESS_DECAY,
        errorMultiplier: DEFAULT_BACKOFF_ERROR_MULTIPLIER,
        jitterRatio: DEFAULT_BACKOFF_JITTER_RATIO
      });

      const fetchWithRetry = async <T>(operation: () => Promise<T>): Promise<T> => {
        let attempt = 0;
        for (;;) {
          throwIfStopped();
          await backoff.wait(cancellation);
          throwIfStopped();
          try {
            const result = await operation();
            throwIfStopped();
            backoff.onSuccess();
            return result;
          } catch (error) {
            if (!isRetryableError(error) || attempt >= maxRetries) {
              throw error;
            }
            attempt += 1;
            backoff.onError();
          }
        }
      };

      let requestLimitReached = false;
      let folderFailed = false;
      const budgeted = async (read: (beforeRequest: () => void) => Promise<JenkinsJob[]>) => {
        if (requestLimitReached) return [];
        const exhausted = new Error("Job discovery request limit reached.");
        try {
          return await withoutBrowserSignIn(() =>
            read(() => {
              throwIfStopped();
              if (requestLimitReached || options?.reserveRequest?.() === false) {
                requestLimitReached = true;
                throw exhausted;
              }
            })
          );
        } catch (error) {
          if (error === exhausted) return [];
          throw error;
        }
      };
      const rootJobs = await fetchWithRetry(async () => {
        if (options?.reserveRequest)
          return budgeted((before) => client.getRootJobs(signal, before));
        return signal ? client.getRootJobs(signal) : client.getRootJobs();
      });
      const rootInfos = mapJenkinsJobs(client, rootJobs);
      const queue = new AsyncQueue<JobQueueItem>();
      workQueue = queue;
      let pendingJobs = 0;
      let limitReached = false;
      let folderLimitReached = false;
      const bounded = Number.isFinite(options?.maxFolderRequests) || !!options?.reserveRequest;
      let remainingFolders = Number.isFinite(options?.maxFolderRequests)
        ? Math.max(0, Math.floor(options?.maxFolderRequests ?? 0))
        : Infinity;
      const readFolder = async (url: string) => {
        if (limitReached) return [];
        if (remainingFolders <= 0) {
          folderLimitReached = true;
          return [];
        }
        remainingFolders--;
        if (options?.reserveRequest)
          return budgeted((before) => client.getFolderJobs(url, signal, before));
        return signal ? client.getFolderJobs(url, signal) : client.getFolderJobs(url);
      };

      const results: JobSearchEntry[] = [];
      let batch: JobSearchEntry[] = [];

      const flushBatch = async (): Promise<void> => {
        throwIfStopped();
        if (batch.length > 0) {
          output.push(batch);
          batch = [];
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
          throwIfStopped();
        }
      };

      const markLimitReached = (): void => {
        if (limitReached) {
          return;
        }
        limitReached = true;
        const removed = queue.clear();
        pendingJobs -= removed;
        queue.close();
      };

      const enqueue = (job: JenkinsJobInfo, path: JobPathSegment[]): void => {
        if (limitReached || disposed) {
          return;
        }
        pendingJobs += 1;
        queue.push({ job, path });
      };

      const addEntry = async (job: JenkinsJobInfo, path: JobPathSegment[]): Promise<boolean> => {
        throwIfStopped();
        if (limitReached) {
          return true;
        }
        if (results.length >= maxResults) {
          markLimitReached();
          return true;
        }

        const entry = this.toSearchEntry(job, path);
        results.push(entry);
        batch.push(entry);
        if (batch.length >= batchSize) {
          await flushBatch();
        }
        if (results.length >= maxResults) {
          markLimitReached();
        }
        return limitReached;
      };

      // For bounded Activity scans, consume available leaves before asking
      // Jenkins for more folders. Other searches keep their original ordering.
      const visit = async (jobs: JenkinsJobInfo[], parent: JobPathSegment[]) => {
        for (const job of jobs) {
          if (limitReached || disposed) break;
          const traverse = strategy.shouldTraverse(job);
          if (!traverse && !strategy.shouldInclude(job)) continue;
          if (
            bounded &&
            traverse &&
            !strategy.shouldInclude(job) &&
            pendingJobs >= remainingFolders + concurrency
          ) {
            folderLimitReached = true;
            continue;
          }
          const path = [...parent, this.toPathSegment(job)];
          if (bounded && !traverse) {
            if (await addEntry(job, path)) break;
          } else {
            enqueue(job, path);
          }
        }
      };
      await visit(rootInfos, []);

      if (maxResults <= 0) {
        markLimitReached();
      }

      if (pendingJobs === 0) {
        queue.close();
      }

      const worker = async (): Promise<void> => {
        for (;;) {
          throwIfStopped();
          const item = await queue.shift();
          if (!item) {
            return;
          }
          throwIfStopped();

          const { job, path } = item;

          try {
            if (limitReached) {
              continue;
            }

            if (strategy.shouldInclude(job) && (await addEntry(job, path))) {
              continue;
            }

            if (!strategy.shouldTraverse(job)) {
              continue;
            }

            if (remainingFolders <= 0) {
              folderLimitReached = true;
              continue;
            }
            const children = await fetchWithRetry(() => readFolder(job.url)).catch(
              (error: unknown) => {
                throwIfStopped();
                if (!options?.onFolderError || error instanceof CancellationError) throw error;
                folderFailed = true;
                options.onFolderError(error);
                return [];
              }
            );
            await visit(mapJenkinsJobs(client, children), path);
          } finally {
            pendingJobs -= 1;
            if (pendingJobs <= 0) {
              queue.close();
            }
          }
        }
      };

      let firstError: unknown;
      const workers = Array.from({ length: concurrency }, async () => {
        try {
          await worker();
        } catch (error) {
          firstError ??= error;
          queue.close();
        }
      });

      await Promise.all(workers);

      if (firstError) {
        if (firstError instanceof Error) {
          throw firstError;
        }
        throw new Error("Unexpected error.");
      }

      await flushBatch();
      throwIfStopped();
      if (limitReached || folderLimitReached || requestLimitReached) options?.onLimitReached?.();
      // A budget-limited traversal must not replace the shared search index.
      if (folderFailed || requestLimitReached || folderLimitReached || (bounded && limitReached)) {
        output.close();
        return;
      }
      cache.set(
        cacheKey,
        {
          entries: results,
          ...(options?.reserveRequest && { validatedCollections: true }),
          complete: !limitReached
        },
        cacheTtlMs
      );
      output.close();
    });
    void traversal.catch((error) => {
      output.fail(error);
    });

    try {
      for await (const batch of output) {
        yield batch;
      }
    } finally {
      disposed = true;
      output.clear();
      output.close();
      workQueue?.clear();
      workQueue?.close();
    }
  }

  private toPathSegment(job: JenkinsJobInfo): JobPathSegment {
    return {
      name: job.name,
      url: job.url,
      kind: job.kind
    };
  }

  private toSearchEntry(job: JenkinsJobInfo, path: JobPathSegment[]): JobSearchEntry {
    return {
      ...job,
      fullName: path.map((segment) => segment.name).join(" / "),
      path
    };
  }

  private throwIfCancelled(cancellation?: CancellationInput): void {
    if (isCancellationRequested(cancellation)) {
      throw new CancellationError();
    }
  }
}
