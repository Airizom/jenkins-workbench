import type { IncomingHttpHeaders } from "node:http";
import type { JenkinsBufferResponse, JenkinsPostResponse, JenkinsStreamResponse } from "../request";

export interface JenkinsClientContext {
  baseUrl: string;
  requestJson<T>(
    url: string,
    options?: { beforeRequest?: () => void; signal?: AbortSignal }
  ): Promise<T>;
  requestHeaders(url: string): Promise<IncomingHttpHeaders>;
  requestText(url: string): Promise<string>;
  requestTextWithHeaders(
    url: string,
    options?: { headers?: Record<string, string> }
  ): Promise<{ text: string; headers: IncomingHttpHeaders }>;
  requestBufferWithHeaders(
    url: string,
    options?: { maxBytes?: number }
  ): Promise<JenkinsBufferResponse>;
  requestStream(
    url: string,
    options?: { maxBytes?: number; signal?: AbortSignal }
  ): Promise<JenkinsStreamResponse>;
  requestVoidWithCrumb(
    url: string,
    body?: string | Uint8Array,
    isCurrent?: () => boolean
  ): Promise<void>;
  requestPostWithCrumb(
    url: string,
    body?: string | Uint8Array,
    isCurrent?: () => boolean
  ): Promise<JenkinsPostResponse>;
  requestPostWithCrumbRaw(
    url: string,
    body: string | Uint8Array,
    headers?: Record<string, string>,
    isCurrent?: () => boolean
  ): Promise<JenkinsPostResponse>;
  requestPostTextWithCrumbRaw(
    url: string,
    body: string | Uint8Array,
    headers?: Record<string, string>,
    options?: { acceptErrorStatuses?: number[] }
  ): Promise<string>;
}
