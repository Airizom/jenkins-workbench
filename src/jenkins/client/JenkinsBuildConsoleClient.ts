import { JenkinsRequestError } from "../errors";
import type {
  JenkinsConsoleText,
  JenkinsConsoleTextTail,
  JenkinsProgressiveConsoleHtml,
  JenkinsProgressiveConsoleText
} from "../types";
import { buildActionUrl } from "../urls";
import type { JenkinsClientContext } from "./JenkinsClientContext";
import {
  buildProgressiveConsoleHtmlResult,
  parseHeaderBoolean,
  parseHeaderInteger,
  readTextPrefixFromStream
} from "./JenkinsConsoleStream";

const UTF8_BOUNDARY_SLACK_BYTES = 3;
const MAX_UTF8_BYTES_PER_CHARACTER = 4;

function findTailStart(text: string, maxChars: number): number {
  let index = text.length;
  for (let remaining = maxChars; remaining > 0 && index > 0; remaining--) {
    const code = text.charCodeAt(--index);
    if (index > 0 && code >= 0xdc00 && code <= 0xdfff) index--;
  }
  return index;
}

export class JenkinsBuildConsoleClient {
  constructor(private readonly context: JenkinsClientContext) {}

  async getConsoleText(buildUrl: string, maxChars?: number): Promise<JenkinsConsoleText> {
    const tail = await this.getConsoleTextTail(buildUrl, maxChars ?? 0);
    return {
      text: tail.text,
      truncated: tail.truncated,
      bytesRead: tail.bytesRead
    };
  }

  async getConsoleTextHead(
    buildUrl: string,
    maxBytes: number,
    signal?: AbortSignal
  ): Promise<JenkinsConsoleText> {
    if (maxBytes <= 0) {
      return { text: "", truncated: false, bytesRead: 0 };
    }

    const url = buildActionUrl(buildUrl, "consoleText");
    const response = await this.context.requestStream(url, signal ? { signal } : undefined);
    const prefix = await readTextPrefixFromStream(response, maxBytes);
    return {
      text: prefix.text,
      truncated: prefix.truncated,
      bytesRead: prefix.bytesRead
    };
  }

  async getConsoleTextTail(buildUrl: string, maxChars: number): Promise<JenkinsConsoleTextTail> {
    if (maxChars <= 0) {
      const url = buildActionUrl(buildUrl, "consoleText");
      const text = await this.context.requestText(url);
      const textBytes = Buffer.byteLength(text, "utf8");
      return {
        text,
        truncated: false,
        nextStart: textBytes,
        progressiveSupported: false,
        bytesRead: textBytes
      };
    }

    if (!Number.isFinite(maxChars)) throw new RangeError("Invalid console tail size");
    const limit = Math.max(1, Math.floor(maxChars));
    const headUrl = this.buildProgressiveTextUrl(buildUrl, 0);
    try {
      const headers = await this.context.requestHeaders(headUrl);
      const textSize = parseHeaderInteger(headers["x-text-size"]);
      if (Number.isFinite(textSize) && textSize >= 0) {
        const start = Math.max(0, textSize - this.getTailFetchBytes(limit));
        const tailUrl = this.buildProgressiveTextUrl(buildUrl, start);
        return await this.readTail(tailUrl, limit, start);
      }
    } catch (error) {
      if (!this.isUnsupportedProgressiveHeadError(error)) {
        throw error;
      }
      // Fall through to consoleText for Jenkins instances that do not support HEAD.
    }

    const url = buildActionUrl(buildUrl, "consoleText");
    return this.readTail(url, limit);
  }

  private async readTail(
    url: string,
    maxChars: number,
    start?: number
  ): Promise<JenkinsConsoleTextTail> {
    const response = await this.context.requestStream(url);
    // Even progressive endpoints can ignore start. Retain only the suffix, including
    // enough slack to discard a partial UTF-8 character at the left boundary.
    const capacity = this.getTailFetchBytes(maxChars);
    let total = 0;
    // Grow only as needed for small logs, then overwrite the oldest bytes in place.
    let ring = Buffer.alloc(0);
    try {
      for await (const chunk of response.stream) {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        const needed = Math.min(capacity, total + bytes.length);
        if (needed > ring.length) {
          const next = Buffer.allocUnsafe(Math.min(capacity, Math.max(needed, 2 * ring.length)));
          ring.copy(next);
          ring = next;
        }
        total += bytes.length;
        const tail = bytes.subarray(-capacity);
        const offset = (total - tail.length) % capacity;
        const copied = tail.copy(ring, offset);
        if (copied < tail.length) tail.copy(ring, 0, copied);
      }
    } catch (error) {
      response.abort();
      throw error;
    }
    const end = total % capacity;
    const suffix =
      total <= capacity
        ? ring.toString("utf8", 0, total)
        : Buffer.concat([ring.subarray(end), ring.subarray(0, end)]).toString("utf8");
    const index = findTailStart(suffix, maxChars);
    const text = suffix.slice(index);
    const serverSize = parseHeaderInteger(response.headers["x-text-size"]);
    return {
      text,
      truncated: Boolean(start) || total > capacity || index > 0,
      nextStart: start !== undefined && serverSize >= 0 ? serverSize : (start ?? 0) + total,
      progressiveSupported: start !== undefined,
      bytesRead: Buffer.byteLength(text)
    };
  }

  async getConsoleTextProgressive(
    buildUrl: string,
    start: number,
    maxBytes?: number,
    signal?: AbortSignal
  ): Promise<JenkinsProgressiveConsoleText> {
    const safeStart = Math.max(0, Math.floor(start));
    const url = this.buildProgressiveTextUrl(buildUrl, safeStart);
    if (maxBytes !== undefined && maxBytes > 0) {
      const response = await this.context.requestStream(url, signal ? { signal } : undefined);
      // A smaller budget can end inside the first UTF-8 character and leave
      // the resume offset unchanged on every subsequent read.
      const prefix = await readTextPrefixFromStream(
        response,
        Math.max(maxBytes, MAX_UTF8_BYTES_PER_CHARACTER)
      );
      const textSize = parseHeaderInteger(response.headers["x-text-size"]);
      const moreData = parseHeaderBoolean(response.headers["x-more-data"]);
      const inferredMoreData = Number.isFinite(textSize)
        ? textSize > safeStart + prefix.bytesRead
        : prefix.bytesRead > 0;
      let nextTextSize = safeStart + prefix.resumeBytes;
      if (!prefix.truncated && Number.isFinite(textSize)) {
        nextTextSize = textSize;
      }
      return {
        text: prefix.text,
        textSize: nextTextSize,
        moreData: prefix.truncated || (moreData ?? inferredMoreData),
        bytesRead: prefix.bytesRead
      };
    }
    const response = await this.context.requestTextWithHeaders(url);
    const textSize = parseHeaderInteger(response.headers["x-text-size"]);
    const moreData = parseHeaderBoolean(response.headers["x-more-data"]);
    return {
      text: response.text,
      textSize: Number.isFinite(textSize)
        ? textSize
        : safeStart + Buffer.byteLength(response.text, "utf8"),
      moreData: typeof moreData === "boolean" ? moreData : response.text.length > 0,
      bytesRead: Buffer.byteLength(response.text, "utf8")
    };
  }

  async getConsoleHtmlProgressive(
    buildUrl: string,
    start: number,
    annotator?: string
  ): Promise<JenkinsProgressiveConsoleHtml> {
    const safeStart = Math.max(0, Math.floor(start));
    const url = this.buildProgressiveHtmlUrl(buildUrl, safeStart);
    const response = await this.context.requestTextWithHeaders(url, {
      headers: annotator ? { "X-ConsoleAnnotator": annotator } : undefined
    });
    return buildProgressiveConsoleHtmlResult(response, safeStart);
  }

  private buildProgressiveTextUrl(buildUrl: string, start: number): string {
    return this.buildProgressiveConsoleUrl(buildUrl, "logText/progressiveText", start);
  }

  private buildProgressiveHtmlUrl(buildUrl: string, start: number): string {
    return this.buildProgressiveConsoleUrl(buildUrl, "logText/progressiveHtml", start);
  }

  private buildProgressiveConsoleUrl(buildUrl: string, action: string, start: number): string {
    const url = new URL(buildActionUrl(buildUrl, action));
    url.searchParams.set("start", Math.max(0, Math.floor(start)).toString());
    return url.toString();
  }

  private getTailFetchBytes(maxChars: number): number {
    return maxChars * MAX_UTF8_BYTES_PER_CHARACTER + UTF8_BOUNDARY_SLACK_BYTES;
  }

  private isUnsupportedProgressiveHeadError(error: unknown): boolean {
    return (
      error instanceof JenkinsRequestError && (error.statusCode === 404 || error.statusCode === 405)
    );
  }
}
