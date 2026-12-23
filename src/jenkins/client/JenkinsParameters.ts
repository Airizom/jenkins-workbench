import { formatParameterDefaultValue } from "../parameterDefaultValueFormat";
import type { JenkinsParameterDefinition } from "../types";

type RawDefinition = {
  name?: string;
  type?: string;
  _class?: string;
  sensitive?: boolean;
  isSensitive?: boolean;
  defaultParameterValue?: { value?: unknown };
  defaultValue?: unknown;
  choices?: unknown;
  description?: string;
  projectName?: unknown;
  multiSelectDelimiter?: unknown;
};
type JenkinsParameterContainer = { parameterDefinitions?: RawDefinition[] } | null;

export interface JenkinsJobParametersResponse {
  actions?: JenkinsParameterContainer[];
  property?: JenkinsParameterContainer[];
}

const PARAMETER_CONTAINER_FIELDS = ["actions", "property"] as const;

function inspectionType(definition: RawDefinition) {
  // The editor deduplicates by name. For inspection a later, conflicting
  // definition must still veto disclosure, even across actions/property.
  const flagged = [definition.sensitive, definition.isSensitive].some(
    (flag) => flag !== undefined && flag !== false
  );
  const malformed = [definition.type, definition._class].some(
    (value) => value !== undefined && (typeof value !== "string" || !value.trim())
  );
  const type =
    flagged || malformed
      ? "Sensitive"
      : ([definition.type, definition._class].find(
          (value) =>
            typeof value === "string" && /password|credential|secret|sensitive/i.test(value)
        ) ??
        definition._class ??
        definition.type);
  return type;
}

function* rawDefinitions(response: JenkinsJobParametersResponse) {
  for (const field of PARAMETER_CONTAINER_FIELDS) {
    const containers = response[field];
    if (!Array.isArray(containers)) continue;
    for (const container of containers) {
      if (!container || !Array.isArray(container.parameterDefinitions)) {
        continue;
      }

      yield* container.parameterDefinitions;
    }
  }
}

function editorDefinition(name: string, definition: RawDefinition): JenkinsParameterDefinition {
  const choices = Array.isArray(definition.choices)
    ? definition.choices.map((choice) => String(choice))
    : undefined;
  const rawDefault = definition.defaultParameterValue?.value ?? definition.defaultValue;
  const defaultValue = formatParameterDefaultValue(rawDefault);

  return {
    name,
    type: definition.type,
    defaultValue,
    choices,
    description: definition.description,
    projectName: typeof definition.projectName === "string" ? definition.projectName : undefined,
    multiSelectDelimiter:
      typeof definition.multiSelectDelimiter === "string"
        ? definition.multiSelectDelimiter
        : undefined
  };
}

export function extractParameterDefinitions(
  response: JenkinsJobParametersResponse,
  inspection = false
): JenkinsParameterDefinition[] {
  const definitions: JenkinsParameterDefinition[] = [];
  const seen = new Set<string>();

  for (const definition of rawDefinitions(response)) {
    if (typeof definition?.name !== "string" || !definition.name) continue;
    if (inspection) {
      const type = inspectionType(definition);
      const key = JSON.stringify([definition.name, type]);
      if (!seen.has(key)) definitions.push({ name: definition.name, type });
      seen.add(key);
      continue;
    }
    if (seen.has(definition.name)) {
      continue;
    }

    definitions.push(editorDefinition(definition.name, definition));
    seen.add(definition.name);
  }

  return definitions;
}
