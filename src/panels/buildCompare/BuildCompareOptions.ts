import type { BuildRunExpectation } from "../../shared/build/BuildCompletionEvidence";

// Host-only, keyed by numbered request URL so swapping the pair preserves identity.
export type BuildCompareRunExpectations = Map<string, BuildRunExpectation>;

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
