import { safeParameterType } from "../../shared/build/BuildParameterTypes";
import { isPlainRecord } from "../../shared/runtimeGuards";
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

function inspectionDefinition(name: string, definition: RawDefinition): JenkinsParameterDefinition {
  const flagged = [definition.sensitive, definition.isSensitive].some(
    (flag) => flag !== undefined && flag !== false
  );
  const malformed = [definition.type, definition._class].some(
    (value) => value !== undefined && (typeof value !== "string" || !value.trim())
  );
  if (flagged || malformed) return { name, type: "Sensitive" };
  const { type, _class } = definition;
  // Jenkins can mirror a class with and without its simple type name.
  if (_class && (type === _class || safeParameterType("definition", type, _class))) {
    return { name, type: _class };
  }
  return {
    name,
    type: definition.type ?? definition._class,
    ...(definition.type && definition._class && { _class: definition._class })
  };
}

// Only projected name/type evidence may survive an incomplete inspection.
// Keep it out of serialized errors and out of successful cache entries.
export class IncompleteParameterDefinitions extends Error {
  readonly #entries: JenkinsParameterDefinition[];
  constructor(entries: JenkinsParameterDefinition[]) {
    super("Incomplete Jenkins parameter definitions.");
    this.#entries = entries;
  }
  get entries() {
    return this.#entries;
  }
}

function* containerDefinitions(containers: JenkinsParameterContainer[], invalid?: () => void) {
  for (const container of containers) {
    if (container === null) continue;
    if (invalid && !isPlainRecord(container)) invalid();
    const definitions = container?.parameterDefinitions;
    if (Array.isArray(definitions)) yield* definitions;
    else if (definitions !== undefined) invalid?.();
  }
}

function* rawDefinitions(response: JenkinsJobParametersResponse, invalid?: () => void) {
  if (invalid && !PARAMETER_CONTAINER_FIELDS.some((field) => Array.isArray(response?.[field]))) {
    invalid();
    return;
  }
  for (const field of PARAMETER_CONTAINER_FIELDS) {
    const containers = response[field];
    if (!Array.isArray(containers)) {
      if (invalid && containers !== undefined) invalid();
      continue;
    }
    yield* containerDefinitions(containers, invalid);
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

  let incomplete = false;
  const invalid = inspection
    ? () => {
        incomplete = true;
      }
    : undefined;
  for (const definition of rawDefinitions(response, invalid)) {
    if (
      typeof definition?.name !== "string" ||
      !definition.name ||
      (inspection && !definition.name.trim())
    ) {
      invalid?.();
      continue;
    }
    if (inspection) {
      // Identical definitions can be mirrored between actions and property.
      // Retain conflicting records so neither type can hide the other.
      const entry = inspectionDefinition(definition.name, definition);
      const key = JSON.stringify([
        entry.name,
        safeParameterType("definition", entry.type, entry._class) ?? entry
      ]);
      if (!seen.has(key)) definitions.push(entry);
      seen.add(key);
      continue;
    }
    if (seen.has(definition.name)) {
      continue;
    }

    definitions.push(editorDefinition(definition.name, definition));
    seen.add(definition.name);
  }

  if (incomplete) throw new IncompleteParameterDefinitions(definitions);
  return definitions;
}
