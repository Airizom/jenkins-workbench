import type {
  JenkinsReplayDefinition,
  JenkinsReplayResult,
  JenkinsReplaySubmissionPayload
} from "../types";
import { buildActionUrl, normalizeJenkinsUrlForComparison } from "../urls";
import type { JenkinsClientContext } from "./JenkinsClientContext";
import { resolveTrustedJenkinsUrl } from "./JenkinsTrustedUrl";
import { parseReplayDefinitionPage } from "./ReplayPageParser";

export class JenkinsReplayClient {
  constructor(private readonly context: JenkinsClientContext) {}

  async getReplayDefinition(buildUrl: string): Promise<JenkinsReplayDefinition> {
    const url = buildActionUrl(buildUrl, "replay/");
    const html = await this.context.requestText(url);
    return parseReplayDefinitionPage(html);
  }

  async runReplay(
    buildUrl: string,
    payload: JenkinsReplaySubmissionPayload,
    isCurrent?: () => boolean
  ): Promise<JenkinsReplayResult> {
    const url = buildActionUrl(buildUrl, "replay/run");
    const response = await this.context.requestPostWithCrumb(
      url,
      this.buildReplayRunBody(payload),
      isCurrent
    );
    const resolvedLocation = resolveActionLocation(this.context.baseUrl, url, response.location);
    let queueLocation: string | undefined;
    let buildLocation: string | undefined;
    if (resolvedLocation) {
      const pathname = new URL(resolvedLocation).pathname;
      if (/\/queue\/item\/\d+\/?$/.test(pathname)) {
        queueLocation = resolvedLocation;
      } else if (
        /\/job\/.+\/\d+\/?$/.test(pathname) &&
        !areEquivalentLocations(buildUrl, resolvedLocation)
      ) {
        buildLocation = resolvedLocation;
      }
    }
    const location = queueLocation ?? buildLocation;
    return {
      location,
      queueLocation,
      buildLocation
    };
  }

  private buildReplayRunBody(payload: JenkinsReplaySubmissionPayload): string {
    const formPayload: Record<string, string> = {
      mainScript: payload.mainScript
    };
    for (const entry of payload.loadedScripts) {
      formPayload[entry.postField] = entry.script;
    }

    const body = new URLSearchParams();
    body.set("json", JSON.stringify(formPayload));
    for (const [name, value] of Object.entries(formPayload)) {
      body.set(name, value);
    }
    return body.toString();
  }
}

function resolveActionLocation(
  trustedBaseUrl: string,
  requestUrl: string,
  location: string | undefined
): string | undefined {
  if (!location) {
    return undefined;
  }
  return resolveTrustedJenkinsUrl(trustedBaseUrl, location, requestUrl);
}

function areEquivalentLocations(left: string, right: string): boolean {
  return normalizeJenkinsUrlForComparison(left) === normalizeJenkinsUrlForComparison(right);
}
