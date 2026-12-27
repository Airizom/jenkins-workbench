import type { JenkinsEnvironmentRef } from "../JenkinsEnvironmentRef";

interface CacheEntry<T> {
  value: T;
  expiresAt?: number;
}

interface PendingLoad {
  isValid: boolean;
  promise?: Promise<unknown>;
  shared?: { controller: AbortController; consumers: number };
}

const DEFAULT_MAX_ENTRIES = 1000;

// Keep validity separate from the returned data and its serialized form.
const invalidations = new WeakMap<object, AbortSignal>();
export function cacheInvalidation(value: object | undefined) {
  return value && invalidations.get(value);
}

export class JenkinsDataCache {
  private readonly cache = new Map<string, CacheEntry<unknown>>();
  private readonly pendingLoads = new Map<string, PendingLoad>();
  private readonly tracked = new Map<string, AbortController>();
  private earliestExpiry = Infinity;
  private readonly maxEntries: number;

  constructor(
    private readonly defaultTtlMs?: number,
    maxEntries = DEFAULT_MAX_ENTRIES
  ) {
    this.maxEntries = Math.max(1, maxEntries);
  }

  clear(): void {
    this.invalidatePendingLoads();
    for (const key of this.tracked.keys()) this.invalidateTracked(key);
    this.cache.clear();
    this.earliestExpiry = Infinity;
  }

  clearForEnvironment(environmentId: string): void {
    this.clearByPrefix(`${environmentId}:`);
  }

  clearByPrefix(prefix: string): void {
    this.clearMatching((key) => key.startsWith(prefix));
  }

  clearMatching(matches: (key: string) => boolean): void {
    for (const key of this.tracked.keys()) {
      if (matches(key)) this.invalidateTracked(key);
    }
    for (const key of this.pendingLoads.keys()) {
      if (matches(key)) this.invalidatePendingLoad(key);
    }
    for (const key of this.cache.keys()) {
      if (matches(key)) this.cache.delete(key);
    }
  }

  // Keep the original expiry while superseding an in-flight refresh of the index.
  updateCached<T>(key: string, update: (value: T) => T | undefined): void {
    this.invalidatePendingLoad(key);
    const entry = this.getEntry<T>(key);
    if (!entry) return;
    const value = update(entry.value);
    if (value === undefined) this.cache.delete(key);
    else entry.value = value;
  }

  keys(): string[] {
    return Array.from(this.cache.keys()).filter((key) => this.has(key));
  }

  /** Inspect live entries without promoting every match in the LRU. */
  values<T>(prefix = ""): T[] {
    const values: T[] = [];
    for (const key of this.cache.keys()) {
      if (!key.startsWith(prefix)) continue;
      const entry = this.getEntry<T>(key);
      if (entry) values.push(entry.value);
    }
    return values;
  }

  get<T>(key: string): T | undefined {
    const entry = this.getEntry<T>(key);
    if (entry) {
      this.promote(key, entry);
    }
    return entry?.value;
  }

  set<T>(key: string, value: T, ttlMs?: number): void {
    this.invalidatePendingLoad(key);
    this.setEntry(key, value, ttlMs);
  }

  private setEntry<T>(key: string, value: T, ttlMs?: number): void {
    const resolvedTtl = this.resolveTtlMs(ttlMs);
    if (resolvedTtl === 0) {
      this.cache.delete(key);
      return;
    }
    const now = Date.now();
    const expiresAt = resolvedTtl !== undefined ? now + resolvedTtl : undefined;
    if (expiresAt !== undefined) this.earliestExpiry = Math.min(this.earliestExpiry, expiresAt);
    this.promote(key, { value, expiresAt });
    this.evictIfNeeded();
  }

  delete(key: string): void {
    this.invalidatePendingLoad(key);
    this.cache.delete(key);
  }

  has(key: string): boolean {
    return Boolean(this.getEntry(key));
  }

  getOrLoad<T>(
    key: string,
    loader: (signal?: AbortSignal) => Promise<T>,
    ttlMs?: number,
    signal?: AbortSignal,
    options?: { trackInvalidation?: boolean }
  ): Promise<T> {
    signal?.throwIfAborted();
    const entry = this.getEntry<T>(key);
    if (entry) {
      this.promote(key, entry);
      return Promise.resolve(entry.value);
    }

    const existing = this.pendingLoads.get(key);
    if (existing?.isValid && existing.promise) {
      return this.subscribe(key, existing, existing.promise as Promise<T>, signal);
    }

    const controller = signal ? new AbortController() : undefined;
    const pendingLoad: PendingLoad = {
      isValid: true,
      shared: controller && { controller, consumers: 0 }
    };
    const promise = this.runWithWriteGuard(
      [key],
      async (cache) => {
        const result = await (controller ? loader(controller.signal) : loader());
        controller?.signal.throwIfAborted();
        // Security-sensitive reads cannot use an invalidated result even for
        // the original subscribers. Other cache consumers keep their contract.
        if (options?.trackInvalidation) {
          if (!pendingLoad.isValid)
            throw new Error("Jenkins metadata was invalidated during the request.");
          if (result && typeof result === "object") this.trackResult(key, result);
        }
        cache.set(key, result, ttlMs);
        return result;
      },
      pendingLoad
    );
    pendingLoad.promise = promise;
    return this.subscribe(key, pendingLoad, promise, signal);
  }

  // A tree read without a signal owns the request to completion. History
  // consumers may leave independently, releasing their scheduler slots.
  private subscribe<T>(
    key: string,
    pending: PendingLoad,
    promise: Promise<T>,
    signal?: AbortSignal
  ): Promise<T> {
    const { shared } = pending;
    if (shared) shared.consumers++;
    if (!signal) return promise;
    return new Promise<T>((resolve, reject) => {
      const cancel = () => {
        if (shared && --shared.consumers === 0) {
          this.unregisterPendingLoad(key, pending);
          pending.isValid = false;
          shared.controller.abort();
        }
        reject(signal.reason);
      };
      signal.addEventListener("abort", cancel, { once: true });
      if (signal.aborted) cancel();
      promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", cancel));
    });
  }

  // Keep asynchronous writes scoped to the load that started them, including refreshes
  // and loads that write several related entries.
  withWriteGuard<T>(
    keys: string[],
    operation: (cache: Pick<JenkinsDataCache, "set" | "delete">) => Promise<T>
  ): Promise<T> {
    return this.runWithWriteGuard(keys, operation);
  }

  private runWithWriteGuard<T>(
    keys: string[],
    operation: (cache: Pick<JenkinsDataCache, "set" | "delete">) => Promise<T>,
    pendingLoad: PendingLoad = { isValid: true }
  ): Promise<T> {
    for (const key of keys) {
      this.invalidatePendingLoad(key);
      this.pendingLoads.set(key, pendingLoad);
    }
    const canWrite = (key: string): boolean =>
      pendingLoad.isValid && this.pendingLoads.get(key) === pendingLoad;
    return (async () => {
      try {
        return await operation({
          set: (key, value, ttlMs) => {
            if (canWrite(key)) {
              this.setEntry(key, value, ttlMs);
            }
          },
          delete: (key) => {
            if (canWrite(key)) {
              this.cache.delete(key);
            }
          }
        });
      } finally {
        for (const key of keys) {
          this.unregisterPendingLoad(key, pendingLoad);
        }
      }
    })();
  }

  buildKey(
    environment: JenkinsEnvironmentRef,
    kind: string,
    path?: string,
    authSignature?: string
  ): string {
    return `${this.environmentPrefix(environment, authSignature)}${kind}:${path ?? ""}`;
  }

  environmentPrefix(environment: JenkinsEnvironmentRef, authSignature?: string): string {
    return `${environment.environmentId}:${environment.url}:${authSignature ?? ""}:`;
  }

  private getEntry<T>(key: string): CacheEntry<T> | undefined {
    const entry = this.cache.get(key) as CacheEntry<T> | undefined;
    if (!entry) {
      return undefined;
    }
    if (entry.expiresAt !== undefined && entry.expiresAt <= Date.now()) {
      this.cache.delete(key);
      return undefined;
    }
    return entry;
  }

  private resolveTtlMs(ttlMs?: number): number | undefined {
    const resolvedTtl = ttlMs ?? this.defaultTtlMs;
    if (resolvedTtl === undefined) {
      return undefined;
    }
    if (!Number.isFinite(resolvedTtl) || resolvedTtl <= 0) {
      return 0;
    }
    return resolvedTtl;
  }

  private unregisterPendingLoad(key: string, pendingLoad: PendingLoad): void {
    if (this.pendingLoads.get(key) === pendingLoad) {
      this.pendingLoads.delete(key);
    }
  }

  // Snapshots may outlive a TTL (including zero). Revoke them on a new
  // read or explicit invalidation, and bound tracking independently of TTL.
  private trackResult(key: string, result: object) {
    if (this.tracked.size >= this.maxEntries) {
      const oldest = this.tracked.keys().next();
      if (!oldest.done) this.delete(oldest.value);
    }
    const controller = new AbortController();
    this.tracked.set(key, controller);
    invalidations.set(result, controller.signal);
  }

  private invalidateTracked(key: string) {
    const controller = this.tracked.get(key);
    this.tracked.delete(key);
    controller?.abort();
  }

  private invalidatePendingLoad(key: string): void {
    this.invalidateTracked(key);
    const pendingLoad = this.pendingLoads.get(key);
    if (!pendingLoad) {
      return;
    }
    pendingLoad.isValid = false;
    this.pendingLoads.delete(key);
  }

  private invalidatePendingLoads(): void {
    for (const pendingLoad of this.pendingLoads.values()) pendingLoad.isValid = false;
    this.pendingLoads.clear();
  }

  // Map iteration order tracks recency, including reads within the same millisecond.
  private promote(key: string, entry: CacheEntry<unknown>): void {
    this.cache.delete(key);
    this.cache.set(key, entry);
  }

  private evictIfNeeded(): void {
    if (this.cache.size <= this.maxEntries) return;
    const now = Date.now();
    // Deletes may leave a conservative lower bound. Recompute only when due.
    if (now >= this.earliestExpiry) {
      this.earliestExpiry = Infinity;
      for (const [key, entry] of this.cache) {
        if (entry.expiresAt === undefined) continue;
        if (entry.expiresAt <= now) this.cache.delete(key);
        else this.earliestExpiry = Math.min(this.earliestExpiry, entry.expiresAt);
      }
    }
    while (this.cache.size > this.maxEntries) {
      const oldest = this.cache.keys().next();
      if (oldest.done) break;
      this.cache.delete(oldest.value);
    }
  }
}
