import type { JenkinsEnvironmentRef } from "../JenkinsEnvironmentRef";
import {
  canonicalizeJobUrlForEnvironment,
  normalizeJenkinsUrlForComparison,
  parseJobUrl
} from "../urls";

export interface WatchedJobChange {
  jobUrl: string;
  /** Absent when Jenkins reported that the job no longer exists. */
  name?: string;
  color?: string;
}

/** Match both data and tree cache keys after removing their scoped environment prefix. */
export class WatchedJobChanges {
  private readonly jobs = new Map<string, WatchedJobChange>();
  private readonly folders = new Set<string>();

  constructor(
    private readonly environment: JenkinsEnvironmentRef,
    changes: readonly WatchedJobChange[]
  ) {
    for (const change of changes) {
      const url = this.canonical(change.jobUrl);
      this.jobs.set(url, change);
      const parent = parseJobUrl(url, environment.url)?.parentUrl;
      if (parent) this.folders.add(parent);
    }
  }

  private canonical(url: string): string {
    return (
      canonicalizeJobUrlForEnvironment(this.environment.url, url) ??
      normalizeJenkinsUrlForComparison(url, this.environment.url)
    );
  }

  get(url: string): WatchedJobChange | undefined {
    // Indexed jobs normally use the configured root. Avoid parsing every URL
    // of a large index to apply a single color change.
    if (url.startsWith(this.environment.url) && !url.includes("/view/") && !/[?#% ]/.test(url)) {
      return this.jobs.get(url.endsWith("/") ? url : `${url}/`);
    }
    return this.jobs.get(this.canonical(url));
  }

  // A view scope can itself include colons, including an IPv6 address.
  private scopedUrl(path: string): string {
    const separator = path.search(/::https?:\/\//i);
    return separator < 0 ? path : path.slice(separator + 2);
  }

  matches(key: string): boolean {
    const separator = key.indexOf(":");
    const kind = key.slice(0, separator);
    const path = key.slice(separator + 1);
    // Jenkins views may include jobs from any folder, including newly matching jobs.
    if (
      kind === "jobs" ||
      kind === "view-jobs" ||
      kind === "pinned-root" ||
      kind === "watched-root"
    )
      return true;
    if (kind === "folder" || kind === "folder-in-view") {
      return this.folders.has(this.canonical(kind === "folder" ? path : this.scopedUrl(path)));
    }
    if (kind === "builds") return Boolean(this.get(this.scopedUrl(path)));
    if (kind === "job" || kind.startsWith("builds-")) return Boolean(this.get(path));
    if (kind.startsWith("build-") || kind.startsWith("pending-input")) {
      const url = normalizeJenkinsUrlForComparison(path, this.environment.url);
      return Boolean(this.get(url.slice(0, url.lastIndexOf("/", url.length - 2) + 1)));
    }
    return false;
  }
}
