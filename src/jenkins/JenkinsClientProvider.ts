import type { BrowserSsoAuthenticator } from "../services/BrowserSsoAuthenticationService";
import {
  hasEnvironmentCredentials,
  type JenkinsEnvironmentStore
} from "../storage/JenkinsEnvironmentStore";
import { buildAuthSignature } from "./auth";
import { formatEnvironmentDisplayName } from "./EnvironmentLabels";
import { EnvironmentSignInRequiredError } from "./errors";
import { JenkinsClient } from "./JenkinsClient";
import type { JenkinsEnvironmentRef } from "./JenkinsEnvironmentRef";
import type { JenkinsAuthConfig } from "./types";

export interface JenkinsClientProviderOptions {
  isCurrentController?: (environment: JenkinsEnvironmentRef) => boolean;
  requestTimeoutMs?: number;
  browserSsoAuthenticator?: BrowserSsoAuthenticator;
}

interface JenkinsAuthMaterial {
  authConfig: JenkinsAuthConfig | undefined;
  authSignature: string;
  token: string | undefined;
}

interface JenkinsClientCacheEntry {
  client?: JenkinsClient;
  authMaterial: JenkinsAuthMaterial;
  authConfigRevision: number;
  url: string;
  username?: string;
  allowInsecureTls: boolean;
}

interface PendingAuthMaterial {
  authConfigRevision: number;
  promise: Promise<JenkinsAuthMaterial>;
}

interface JenkinsClientCacheResolution {
  cacheKey: string;
  entry: JenkinsClientCacheEntry;
}

interface ResolveClientCacheOptions {
  /**
   * Resolve auth material even when credentials the environment asks for are missing; the
   * result is not cached. Server confirmation is still required.
   */
  allowMissingCredentials?: boolean;
}

export class JenkinsClientProvider {
  private readonly clientCache = new Map<string, JenkinsClientCacheEntry>();
  private readonly pendingAuthMaterial = new Map<string, PendingAuthMaterial>();
  private requestTimeoutMs?: number;
  private readonly isCurrentController?: JenkinsClientProviderOptions["isCurrentController"];
  private readonly browserSsoAuthenticator?: BrowserSsoAuthenticator;

  constructor(
    private readonly store: JenkinsEnvironmentStore,
    options?: JenkinsClientProviderOptions
  ) {
    this.isCurrentController = options?.isCurrentController;
    this.requestTimeoutMs = options?.requestTimeoutMs;
    this.browserSsoAuthenticator = options?.browserSsoAuthenticator;
  }

  async getAuthSignature(environment: JenkinsEnvironmentRef): Promise<string> {
    const { entry } = await this.resolveClientCache(environment);
    return entry.authMaterial.authSignature;
  }

  async getClient(environment: JenkinsEnvironmentRef): Promise<JenkinsClient> {
    for (;;) {
      const { cacheKey, entry } = await this.resolveClientCache(environment);
      // The policy may change between resolving the entry and resuming this caller.
      if (entry.allowInsecureTls !== this.getAllowInsecureTls(environment)) {
        continue;
      }
      if (entry.client) {
        return entry.client;
      }

      const { authConfig, token } = entry.authMaterial;
      const client = new JenkinsClient({
        isCurrentController: () => this.isCurrentController?.(environment) !== false,
        baseUrl: environment.url,
        username: environment.username,
        token,
        authConfig,
        allowInsecureTls: entry.allowInsecureTls,
        refreshAuthConfig: (currentAuthConfig) =>
          this.refreshBrowserSsoAuthConfig(environment, currentAuthConfig),
        requestTimeoutMs: this.requestTimeoutMs
      });

      // Only publish onto the entry this client was built from; a newer resolution or an
      // invalidation must not be replaced by a client carrying older settings.
      if (this.clientCache.get(cacheKey) === entry) {
        entry.client = client;
      }
      return client;
    }
  }

  updateRequestTimeoutMs(timeoutMs: number): void {
    this.requestTimeoutMs = timeoutMs;
    for (const entry of this.clientCache.values()) {
      entry.client = undefined;
    }
  }

  /**
   * A fresh, uncached client that reports SSO expiry without opening a browser. Missing
   * credentials do not block diagnostics; an unconfirmed shared server does.
   */
  async createEnvironmentDiagnosticsClient(
    environment: JenkinsEnvironmentRef
  ): Promise<JenkinsClient> {
    const { entry } = await this.resolveClientCache(environment, {
      allowMissingCredentials: true
    });
    return new JenkinsClient({
      baseUrl: environment.url,
      username: environment.username,
      token: entry.authMaterial.token,
      authConfig: entry.authMaterial.authConfig,
      allowInsecureTls: this.getAllowInsecureTls(environment),
      requestTimeoutMs: this.requestTimeoutMs
    });
  }

  private getAllowInsecureTls(environment: JenkinsEnvironmentRef): boolean {
    // Never trust a reference retained by a task, panel, or poller as TLS authority.
    return this.store.getAllowInsecureTls(
      environment.scope,
      environment.environmentId,
      environment.url
    );
  }

  invalidateClient(scope: JenkinsEnvironmentRef["scope"], environmentId: string): void {
    const cacheKey = `${scope}:${environmentId}`;
    this.clientCache.delete(cacheKey);
    for (const pendingKey of this.pendingAuthMaterial.keys()) {
      if (pendingKey.startsWith(`${cacheKey}:`)) {
        this.pendingAuthMaterial.delete(pendingKey);
      }
    }
  }

  private async refreshBrowserSsoAuthConfig(
    environment: JenkinsEnvironmentRef,
    currentAuthConfig: JenkinsAuthConfig
  ): Promise<JenkinsAuthConfig | undefined> {
    if (currentAuthConfig?.type !== "sso" || !this.browserSsoAuthenticator) {
      return undefined;
    }

    const authConfigRevision = this.store.getAuthConfigRevision(
      environment.scope,
      environment.environmentId
    );
    const storedAuthConfig = await this.store.getAuthConfig(
      environment.scope,
      environment.environmentId
    );
    // Existing clients retain their refresh callbacks after cache invalidation. Only
    // reauthenticate material that still matches a revision-consistent store read.
    if (
      this.store.getAuthConfigRevision(environment.scope, environment.environmentId) !==
        authConfigRevision ||
      buildAuthSignature(storedAuthConfig) !== buildAuthSignature(currentAuthConfig)
    ) {
      return undefined;
    }

    const refreshed = await this.browserSsoAuthenticator.authenticate({
      environmentUrl: environment.url,
      loginUrl: currentAuthConfig.loginUrl,
      currentAuthConfig,
      reason: "reauth"
    });
    if (!refreshed) {
      return undefined;
    }

    // The auth config may have been edited while the browser flow was pending; never
    // overwrite that newer configuration with credentials from this older attempt.
    const saved = await this.store.setAuthConfigIfRevision(
      environment.scope,
      environment.environmentId,
      refreshed,
      authConfigRevision
    );
    return saved ? refreshed : undefined;
  }

  private async resolveAuthMaterial(
    environment: JenkinsEnvironmentRef
  ): Promise<JenkinsAuthMaterial> {
    const authConfig = await this.store.getAuthConfig(environment.scope, environment.environmentId);
    const token = authConfig
      ? undefined
      : await this.store.getToken(environment.scope, environment.environmentId);
    const authSignature = buildAuthSignature(authConfig, {
      username: environment.username,
      token
    });
    return { authConfig, authSignature, token };
  }

  /**
   * Shares one secret-storage read per environment and auth revision, so callers racing on a
   * cold cache (pollers, tree, panels at startup) do not each hit the OS keychain.
   */
  private loadAuthMaterial(
    cacheKey: string,
    environment: JenkinsEnvironmentRef,
    authConfigRevision: number
  ): Promise<JenkinsAuthMaterial> {
    const pendingKey = `${cacheKey}:${environment.url}:${environment.username ?? ""}`;
    const pending = this.pendingAuthMaterial.get(pendingKey);
    if (pending?.authConfigRevision === authConfigRevision) {
      return pending.promise;
    }

    const promise = this.resolveAuthMaterial(environment).finally(() => {
      if (this.pendingAuthMaterial.get(pendingKey)?.promise === promise) {
        this.pendingAuthMaterial.delete(pendingKey);
      }
    });
    this.pendingAuthMaterial.set(pendingKey, { authConfigRevision, promise });
    return promise;
  }

  /**
   * Cached entries exist only for environments that needed no sign-in when they were built.
   * Everything that can bring sign-in back (credential edits, URL or origin changes, hiding)
   * advances the auth revision, changes the URL, or invalidates the client.
   */
  private async resolveClientCache(
    environment: JenkinsEnvironmentRef,
    options: ResolveClientCacheOptions = {}
  ): Promise<JenkinsClientCacheResolution> {
    const cacheKey = `${environment.scope}:${environment.environmentId}`;
    for (;;) {
      const allowInsecureTls = this.getAllowInsecureTls(environment);
      const authConfigRevision = this.store.getAuthConfigRevision(
        environment.scope,
        environment.environmentId
      );
      const cached = this.getCurrentCacheEntry(
        cacheKey,
        environment,
        authConfigRevision,
        allowInsecureTls
      );
      if (cached) {
        return { cacheKey, entry: cached };
      }

      const authMaterial = await this.loadAuthMaterial(cacheKey, environment, authConfigRevision);
      const requirement = await this.store.getSignInRequirement(
        environment.scope,
        environment.environmentId,
        { hasCredentials: hasEnvironmentCredentials(authMaterial) }
      );
      // Credentials changed while this read was pending; resolve again rather than
      // publishing material for a revision that is already stale.
      if (
        this.store.getAuthConfigRevision(environment.scope, environment.environmentId) !==
          authConfigRevision ||
        this.getAllowInsecureTls(environment) !== allowInsecureTls
      ) {
        continue;
      }
      if (requirement !== "none") {
        if (requirement === "credentials" && options.allowMissingCredentials) {
          return {
            cacheKey,
            entry: { authMaterial, authConfigRevision, url: environment.url, allowInsecureTls }
          };
        }
        throw new EnvironmentSignInRequiredError(
          environment.scope,
          environment.environmentId,
          requirement,
          formatEnvironmentDisplayName(environment)
        );
      }
      const current = this.getCurrentCacheEntry(
        cacheKey,
        environment,
        authConfigRevision,
        allowInsecureTls
      );
      if (current) {
        return { cacheKey, entry: current };
      }

      const previous = this.clientCache.get(cacheKey);
      const client = getReusableClient(previous, environment, allowInsecureTls, authMaterial);
      const entry: JenkinsClientCacheEntry = {
        client,
        authMaterial,
        authConfigRevision,
        url: environment.url,
        username: environment.username,
        allowInsecureTls
      };
      this.clientCache.set(cacheKey, entry);
      return { cacheKey, entry };
    }
  }

  private getCurrentCacheEntry(
    cacheKey: string,
    environment: JenkinsEnvironmentRef,
    authConfigRevision: number,
    allowInsecureTls: boolean
  ): JenkinsClientCacheEntry | undefined {
    const cached = this.clientCache.get(cacheKey);
    return cached?.url === environment.url &&
      cached.username === environment.username &&
      cached.authConfigRevision === authConfigRevision &&
      cached.allowInsecureTls === allowInsecureTls
      ? cached
      : undefined;
  }
}

function getReusableClient(
  previous: JenkinsClientCacheEntry | undefined,
  environment: JenkinsEnvironmentRef,
  allowInsecureTls: boolean,
  authMaterial: JenkinsAuthMaterial
): JenkinsClient | undefined {
  const client =
    previous?.url === environment.url &&
    previous.username === environment.username &&
    previous.allowInsecureTls === allowInsecureTls &&
    previous.client &&
    previous.authMaterial.authSignature === authMaterial.authSignature &&
    previous.authMaterial.token === authMaterial.token
      ? previous.client
      : undefined;
  return client;
}
