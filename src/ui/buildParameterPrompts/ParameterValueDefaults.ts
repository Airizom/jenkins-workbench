import type { JobParameter } from "../../jenkins/JenkinsDataService";
import type { ParameterValue } from "./BuildParameterPromptTypes";

export function resolveSingleDefaultValue(
  presetValue: ParameterValue | undefined,
  parameterDefault: JobParameter["defaultValue"]
): string | undefined {
  const value = presetValue ?? parameterDefault;
  if (Array.isArray(value)) {
    return value[0];
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return typeof value === "string" ? value : undefined;
}

export function resolveMultiDefaultValue(
  presetValue: ParameterValue | undefined,
  parameterDefault: JobParameter["defaultValue"],
  delimiter?: string
): string[] {
  const value = presetValue ?? parameterDefault;
  if (Array.isArray(value)) {
    return value;
  }
  return typeof value === "string" ? splitMultiValue(value, delimiter) : [];
}

/**
 * How a multi-select value is submitted: joined with the parameter's delimiter when it has one,
 * otherwise one value per selection. An empty selection is submitted as an empty value.
 */
export function resolveMultiSelectSubmission(
  parameter: Pick<JobParameter, "multiSelectDelimiter">,
  values: readonly string[]
): string | string[] {
  if (values.length === 0) {
    return "";
  }
  const delimiter = parameter.multiSelectDelimiter;
  return delimiter ? values.join(delimiter) : [...values];
}

function splitMultiValue(value: string, delimiter?: string): string[] {
  const separator = delimiter || ",";
  return value
    .split(separator)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}
