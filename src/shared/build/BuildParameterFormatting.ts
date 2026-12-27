import { normalizeWhitespace } from "../stringValues";
import type { ProtectedBuildParameter } from "./BuildParameterProtection";

type VisibleValue = Extract<ProtectedBuildParameter, { status: "visible" }>["value"];

export function formatBuildParameterValue(value: VisibleValue): string {
  return Array.isArray(value) ? JSON.stringify(value) : String(value);
}

export function formatBuildParameterValueForTooltip(value: VisibleValue): string {
  return normalizeWhitespace(formatBuildParameterValue(value));
}
