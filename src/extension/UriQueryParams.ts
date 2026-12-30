/**
 * Parses a `vscode.Uri.query` string without decoding it again.
 *
 * `vscode.Uri.parse` already percent-decodes the query once; feeding it to
 * `URLSearchParams` would decode a second time (and turn "+" into a space),
 * corrupting values such as multibranch job URLs with %2F-encoded branch
 * names. Pairs are split on "&" and on the first "=" only, keeping the raw
 * key and value. When knownKeys is provided, unrecognized pairs belong to
 * the preceding value because their ampersand may have been encoded in the
 * original URI. Once the URL value has a nested query, all following pairs
 * belong to it: VS Code has already erased the distinction between encoded
 * ampersands and outer separators. Put outer node parameters before url when
 * linking to a URL with a query. The first occurrence of a key wins.
 */
export function parseUriQueryParams(
  query: string,
  knownKeys?: ReadonlySet<string>
): Map<string, string> {
  const params = new Map<string, string>();
  let currentKey: string | undefined;
  for (const pair of query.split("&")) {
    const nestedUrlQuery = currentKey === "url" && params.get("url")?.includes("?");
    if (pair.length === 0 && !nestedUrlQuery) {
      continue;
    }
    const separatorIndex = pair.indexOf("=");
    const key = separatorIndex === -1 ? pair : pair.slice(0, separatorIndex);
    const value = separatorIndex === -1 ? "" : pair.slice(separatorIndex + 1);
    if (currentKey !== undefined && (nestedUrlQuery || (knownKeys && !knownKeys.has(key)))) {
      params.set(currentKey, `${params.get(currentKey)}&${pair}`);
      continue;
    }
    currentKey = params.has(key) ? undefined : key;
    if (!params.has(key)) {
      params.set(key, value);
    }
  }
  return params;
}

const MAX_DEEP_LINK_PAYLOAD_LENGTH = 16_384;
export const DEEP_LINK_NODE_KEYS = ["nodeId", "nodeKind", "nodeName"] as const;

export interface DeepLinkPayloadFields {
  url: string;
  nodeId?: string;
  nodeKind?: string;
  nodeName?: string;
}

/**
 * Encodes the value of a payload= deep-link query (the inverse of parseDeepLinkPayload).
 * Returns undefined when the encoded value would exceed what the parser accepts.
 */
export function encodeDeepLinkPayload(fields: DeepLinkPayloadFields): string | undefined {
  if (fields.url.length === 0) {
    return undefined;
  }
  const value: Record<string, string> = { url: fields.url };
  for (const key of DEEP_LINK_NODE_KEYS) {
    const field = fields[key];
    if (field !== undefined) {
      value[key] = field;
    }
  }
  return encodePayloadRecord(value);
}

/** Callers explicitly select their fields. Both link formats share the same size budget. */
export function encodePayloadRecord(
  value: Record<string, string | number | boolean>
): string | undefined {
  const encoded = Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
  return encoded.length <= MAX_DEEP_LINK_PAYLOAD_LENGTH ? encoded : undefined;
}

/** Parses the unambiguous deep-link form: payload=base64url(JSON fields). */
export function parsePayloadRecord(query: string): Record<string, unknown> | undefined {
  if (!query.startsWith("payload=") || query.includes("&")) {
    return undefined;
  }
  const encoded = query.slice("payload=".length);
  if (
    encoded.length === 0 ||
    encoded.length > MAX_DEEP_LINK_PAYLOAD_LENGTH ||
    !/^[A-Za-z0-9_-]+$/.test(encoded)
  ) {
    return undefined;
  }
  try {
    const bytes = Buffer.from(encoded, "base64url");
    if (bytes.toString("base64url") !== encoded) return;
    const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return undefined;
    }
    return value as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

export function parseDeepLinkPayload(query: string): Map<string, string> | undefined {
  const fields = parsePayloadRecord(query);
  if (!fields) return;
  if (typeof fields.url !== "string" || fields.url.length === 0) {
    return undefined;
  }
  const result = new Map<string, string>([["url", fields.url]]);
  for (const key of DEEP_LINK_NODE_KEYS) {
    const field = fields[key];
    if (field !== undefined) {
      if (typeof field !== "string") {
        return undefined;
      }
      result.set(key, field);
    }
  }
  return result;
}
