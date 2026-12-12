import { JenkinsRequestError } from "../errors";
import type {
  JenkinsInputParameterSubmission,
  JenkinsInputProceedOptions,
  JenkinsPendingInputAction
} from "../types";
import { buildActionUrl } from "../urls";
import type { JenkinsClientContext } from "./JenkinsClientContext";
import { resolveTrustedJenkinsUrl } from "./JenkinsTrustedUrl";

export class JenkinsPendingInputClient {
  constructor(private readonly context: JenkinsClientContext) {}

  async getPendingInputActions(buildUrl: string): Promise<JenkinsPendingInputAction[]> {
    const url = buildActionUrl(buildUrl, "wfapi/pendingInputActions");
    const response = await this.context.requestJson<unknown>(url);
    if (Array.isArray(response)) {
      return response as JenkinsPendingInputAction[];
    }
    if (response && typeof response === "object") {
      const candidate = response as {
        pendingInputActions?: unknown;
        actions?: unknown;
        inputs?: unknown;
      };
      const actions =
        candidate.pendingInputActions ?? candidate.actions ?? candidate.inputs ?? undefined;
      if (Array.isArray(actions)) {
        return actions as JenkinsPendingInputAction[];
      }
    }
    return [];
  }

  async proceedInput(
    buildUrl: string,
    inputId: string,
    options?: JenkinsInputProceedOptions
  ): Promise<void> {
    const params = options?.params;
    if (params && params.length > 0) {
      const url = new URL(buildActionUrl(buildUrl, "wfapi/inputSubmit"));
      url.searchParams.set("inputId", inputId);
      const body = this.buildInputSubmitBody(inputId, params, options?.proceedText);
      await this.context.requestVoidWithCrumb(url.toString(), body, options?.isCurrent);
      return;
    }
    const proceedUrl = this.resolveInputUrl(buildUrl, options?.proceedUrl, inputId, "proceedEmpty");
    try {
      await this.context.requestVoidWithCrumb(
        proceedUrl,
        this.buildInputSubmitBody(inputId, [], options?.proceedText),
        options?.isCurrent
      );
    } catch (error) {
      if (error instanceof JenkinsRequestError && error.statusCode === 404) {
        const fallbackUrl = this.resolveInputUrl(buildUrl, undefined, inputId, "proceed");
        await this.context.requestVoidWithCrumb(fallbackUrl, undefined, options?.isCurrent);
        return;
      }
      throw error;
    }
  }

  async abortInput(
    buildUrl: string,
    inputId: string,
    abortUrl?: string,
    isCurrent?: () => boolean
  ): Promise<void> {
    const resolvedUrl = this.resolveInputUrl(buildUrl, abortUrl, inputId, "abort");
    await this.context.requestVoidWithCrumb(resolvedUrl, undefined, isCurrent);
  }

  private resolveInputUrl(
    buildUrl: string,
    actionUrl: string | undefined,
    inputId: string,
    fallbackAction: "proceedEmpty" | "proceed" | "abort"
  ): string {
    if (actionUrl) {
      return resolveTrustedJenkinsUrl(this.context.baseUrl, actionUrl, buildUrl);
    }
    return buildActionUrl(buildUrl, `input/${encodeURIComponent(inputId)}/${fallbackAction}`);
  }

  private buildInputSubmitBody(
    inputId: string,
    params: readonly JenkinsInputParameterSubmission[],
    proceedText?: string
  ): string {
    const payload = {
      parameter: params.map(({ name, value, runId }) =>
        runId === undefined ? { name, value } : { name, value, runId }
      )
    };
    const body = new URLSearchParams();
    for (const { name, value } of params) {
      if (Array.isArray(value)) {
        for (const entry of value) {
          body.append(name, entry);
        }
      } else {
        body.set(name, value);
      }
    }
    body.set("inputId", inputId);
    body.set("proceed", proceedText?.trim() || "Proceed");
    body.set("json", JSON.stringify(payload));
    return body.toString();
  }
}
