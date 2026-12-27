import { normalizeWhitespace } from "../stringValues";

export interface BuildParameterFilterOptions {
  allowList: readonly string[];
  denyList: readonly string[];
  maskPatterns: readonly string[];
}

export function normalizeBuildParameterName(name: unknown): string | undefined {
  if (typeof name !== "string") {
    return undefined;
  }
  const normalized = normalizeWhitespace(name);
  return normalized.length > 0 ? normalized : undefined;
}
