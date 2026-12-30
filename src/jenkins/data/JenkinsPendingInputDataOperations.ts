import { JenkinsRequestError } from "../errors";
import type { JenkinsClient, JenkinsInputProceedOptions } from "../JenkinsClient";
import type { JenkinsEnvironmentRef } from "../JenkinsEnvironmentRef";
import type { JenkinsDataCache } from "./JenkinsDataCache";
import { toBuildActionError } from "./JenkinsDataErrors";
import type { JenkinsDataRuntimeContext } from "./JenkinsDataRuntimeContext";
import type {
  PendingInputAction,
  PendingInputSummary,
  PendingInputSummaryEntry
} from "./JenkinsDataTypes";
import { mapPendingInputActions } from "./JenkinsParameterMapping";

const PENDING_INPUT_ACTIONS_TTL_MS = 5000;
const PENDING_INPUT_SUMMARY_TTL_MS = 60_000;
const PENDING_INPUT_UNSUPPORTED_TTL_MS = 5 * 60 * 1000;

interface PendingInputCacheKeys {
  cacheKey: string;
  summaryKey: string;
  unsupportedKey: string;
}

interface PendingInputFetchResult {
  actions: PendingInputAction[];
  availability: "supported" | "unsupported";
}

export class JenkinsPendingInputDataOperations {
  constructor(private readonly context: JenkinsDataRuntimeContext) {}

  async getPendingInputActions(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    options?: { mode?: "cached" | "refresh" }
  ): Promise<PendingInputAction[]> {
    const keys = await this.buildPendingInputCacheKeys(environment, buildUrl);
    if (this.context.getCache().has(keys.unsupportedKey)) {
      return [];
    }
    const cached = this.context.getCache().get<PendingInputAction[]>(keys.cacheKey);
    if (options?.mode === "cached") {
      return cached ?? [];
    }
    if (cached && options?.mode !== "refresh") {
      return cached;
    }
    const { actions } = await this.refreshPendingInputs(environment, buildUrl, keys);
    return actions;
  }

  async getPendingInputSummary(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    options?: { mode?: "cached" | "refresh"; maxAgeMs?: number }
  ): Promise<PendingInputSummary> {
    const keys = await this.buildPendingInputCacheKeys(environment, buildUrl);
    const cached = this.context.getCache().get<PendingInputSummary>(keys.summaryKey);
    if (options?.mode === "cached") {
      return cached ?? this.buildPendingInputSummary([], 0);
    }
    if (cached && options?.mode !== "refresh") {
      const maxAgeMs = options?.maxAgeMs;
      if (!Number.isFinite(maxAgeMs) || typeof maxAgeMs !== "number") {
        return cached;
      }
      const ageMs = Date.now() - cached.fetchedAt;
      if (ageMs <= maxAgeMs) {
        return cached;
      }
    }
    return this.refreshPendingInputSummaryWithKeys(environment, buildUrl, keys);
  }

  async refreshPendingInputSummary(
    environment: JenkinsEnvironmentRef,
    buildUrl: string
  ): Promise<PendingInputSummary> {
    const keys = await this.buildPendingInputCacheKeys(environment, buildUrl);
    return this.refreshPendingInputSummaryWithKeys(environment, buildUrl, keys);
  }

  async approveInput(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    inputId: string,
    options?: JenkinsInputProceedOptions
  ): Promise<void> {
    await this.runInputAction(environment, buildUrl, (client) =>
      client.proceedInput(buildUrl, inputId, options)
    );
  }

  async rejectInput(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    inputId: string,
    abortUrl?: string,
    isCurrent?: () => boolean
  ): Promise<void> {
    await this.runInputAction(environment, buildUrl, (client) =>
      client.abortInput(buildUrl, inputId, abortUrl, ...(isCurrent ? [isCurrent] : []))
    );
  }

  private async runInputAction(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    action: (client: JenkinsClient) => Promise<void>
  ): Promise<void> {
    const client = await this.context.getClient(environment);
    try {
      await action(client);
    } catch (error) {
      throw toBuildActionError(error);
    } finally {
      await this.clearPendingInputCache(environment, buildUrl);
    }
  }

  private async clearPendingInputCache(
    environment: JenkinsEnvironmentRef,
    buildUrl: string
  ): Promise<void> {
    const keys = await this.buildPendingInputCacheKeys(environment, buildUrl);
    // Deleting these keys invalidates all outstanding guarded writes for this build.
    this.context.getCache().delete(keys.cacheKey);
    this.context.getCache().delete(keys.summaryKey);
    this.context.getCache().delete(keys.unsupportedKey);
  }

  private async fetchPendingInputActions(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    keys: PendingInputCacheKeys,
    cache: Pick<JenkinsDataCache, "set" | "delete">
  ): Promise<PendingInputFetchResult> {
    const client = await this.context.getClient(environment);
    try {
      const actions = await client.getPendingInputActions(buildUrl);
      const mapped = mapPendingInputActions(actions);
      return { actions: mapped, availability: "supported" };
    } catch (error) {
      if (error instanceof JenkinsRequestError && error.statusCode === 404) {
        cache.set(
          keys.unsupportedKey,
          true,
          this.context.getCacheTtlMs() ?? PENDING_INPUT_UNSUPPORTED_TTL_MS
        );
        return { actions: [], availability: "unsupported" };
      }
      throw toBuildActionError(error);
    }
  }

  private async refreshPendingInputSummaryWithKeys(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    keys: PendingInputCacheKeys
  ): Promise<PendingInputSummary> {
    if (this.context.getCache().has(keys.unsupportedKey)) {
      const cached = this.context.getCache().get<PendingInputSummary>(keys.summaryKey);
      return cached ?? this.cachePendingInputActions(keys, [], "unsupported");
    }
    const { summary } = await this.refreshPendingInputs(environment, buildUrl, keys);
    return summary;
  }

  private refreshPendingInputs(
    environment: JenkinsEnvironmentRef,
    buildUrl: string,
    keys: PendingInputCacheKeys
  ): Promise<{ actions: PendingInputAction[]; summary: PendingInputSummary }> {
    return this.context.getCache().withWriteGuard(Object.values(keys), async (cache) => {
      const { actions, availability } = await this.fetchPendingInputActions(
        environment,
        buildUrl,
        keys,
        cache
      );
      const summary = this.cachePendingInputActions(keys, actions, availability, cache);
      return { actions, summary };
    });
  }

  private async buildPendingInputCacheKeys(
    environment: JenkinsEnvironmentRef,
    buildUrl: string
  ): Promise<PendingInputCacheKeys> {
    const [cacheKey, summaryKey, unsupportedKey] = await Promise.all([
      this.context.buildCacheKey(environment, "pending-inputs", buildUrl),
      this.context.buildCacheKey(environment, "pending-input-summary", buildUrl),
      this.context.buildCacheKey(environment, "pending-inputs-unsupported", buildUrl)
    ]);
    return { cacheKey, summaryKey, unsupportedKey };
  }

  private cachePendingInputActions(
    keys: PendingInputCacheKeys,
    actions: PendingInputAction[],
    availability: "supported" | "unsupported",
    cache: Pick<JenkinsDataCache, "set" | "delete"> = this.context.getCache()
  ): PendingInputSummary {
    const summary = this.buildPendingInputSummary(actions, Date.now(), availability);
    cache.set(keys.cacheKey, actions, PENDING_INPUT_ACTIONS_TTL_MS);
    cache.set(keys.summaryKey, summary, PENDING_INPUT_SUMMARY_TTL_MS);
    return summary;
  }

  private buildPendingInputSummary(
    actions: PendingInputAction[],
    fetchedAt = Date.now(),
    availability?: "supported" | "unsupported"
  ): PendingInputSummary {
    const inputs = this.buildPendingInputEntries(actions);
    const signature =
      inputs.length > 0 ? inputs.map((input) => input.signature).join("|") : undefined;
    const message = actions[0]?.message;
    return {
      availability,
      awaitingInput: actions.length > 0,
      count: actions.length,
      signature,
      message,
      inputs,
      fetchedAt
    };
  }

  private buildPendingInputEntries(actions: PendingInputAction[]): PendingInputSummaryEntry[] {
    const normalizedActions = actions.map((action) => ({
      id: action.id.trim(),
      message: action.message,
      submitter: action.submitter ?? "",
      proceedText: action.proceedText ?? "",
      parameters: [...action.parameters]
        .map((param) => ({
          name: param.name,
          kind: param.kind,
          description: param.description ?? "",
          defaultValue: param.defaultValue ?? "",
          choices: Array.isArray(param.choices) ? [...param.choices].sort() : []
        }))
        .sort((a, b) => a.name.localeCompare(b.name) || a.kind.localeCompare(b.kind))
    }));

    normalizedActions.sort(
      (a, b) => a.id.localeCompare(b.id) || a.message.localeCompare(b.message)
    );

    return normalizedActions.map((action) => ({
      id: action.id,
      signature: JSON.stringify(action),
      message: action.message
    }));
  }
}
