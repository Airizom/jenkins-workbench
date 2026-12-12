import type { BuildRunExpectation } from "../../shared/build/BuildCompletionEvidence";

// Host-only, keyed by numbered request URL so swapping the pair preserves identity.
// Restored result strings constrain fresh details. They never prove completion or timing.
export type BuildCompareRunExpectations = Map<
  string,
  BuildRunExpectation & { savedResult?: string }
>;

export interface BuildParameterRedactionOptions {
  allowList: string[];
  denyList: string[];
  maskPatterns: string[];
  maskValue: string;
}

export interface BuildCompareConsoleOptions {
  maxBytes: number;
  maxLines: number;
}

export interface BuildCompareOptions {
  console: BuildCompareConsoleOptions;
  parameterRedaction: BuildParameterRedactionOptions;
}
